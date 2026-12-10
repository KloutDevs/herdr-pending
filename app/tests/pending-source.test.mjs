// The herdr-pending inbox as cards: reading a store, finding the agent's terminal, keeping the
// cards in line with the store, and the panel's answer / Done / Snooze paths. No app, no agent.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { parseStore, pickTerminal, toAsk, syncPending, replyMessage, askId } from "../mods/tabs-pending/pending-source.js";
import Pending from "../mods/pending-panel/main.js";
import { Engine } from "../mods/tabs-pending/engine.js";
import { readState } from "../mods/pending-panel/state.js";
import { resetHerdr } from "./herdr-stub.mjs";

const H = globalThis.__herdr;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const item = (o = {}) => ({ id: 7, status: "open", text: "Decide the logo", createdAt: "2026-12-10T10:00:00Z", from: { cwd: "/w/app", agent: "claude" }, ...o });
const term = (address, cwd, agent = "claude-code") => ({ address, state: "live", cwd, agent, status: { app: agent, state: "idle" }, turn: 1, labels: {} });
const describe = (t) => ({ agent: `agent ${t.address}`, space: "sp1", space_name: "Work", program: null, app: null, pane: null });

test("parseStore keeps only open items that are not snoozed", () => {
  const text = JSON.stringify({ version: 2, items: [item({ id: 1 }), item({ id: 2, status: "done" }), item({ id: 3, snoozeUntil: "2026-12-11T00:00:00Z" }), item({ id: 4, snoozeUntil: "2026-12-09T00:00:00Z" })] });
  assert.deepEqual(parseStore(text, NOW).map((i) => i.id), [1, 4]);
});

test("parseStore: a missing, empty or broken file is not an empty store", () => {
  for (const t of [null, "", "  ", "{", "[]", '{"items":3}']) assert.equal(parseStore(t, NOW), null);
});

test("pickTerminal: one terminal in the folder is the agent; none or several are no guess", () => {
  const a = term("devhome2/t4", "/w/app"), b = term("devhome2/t5", "/w/app", "jcode"), c = term("devhome2/t6", "/w/other");
  assert.equal(pickTerminal(item(), [c], "devhome2"), null);
  assert.equal(pickTerminal(item(), [a, c], "devhome2").address, "devhome2/t4");
  assert.equal(pickTerminal(item(), [a, b], "devhome2").address, "devhome2/t4", "the agent name tells claude from jcode");
  assert.equal(pickTerminal(item({ from: { cwd: "/w/app" } }), [a, b], "devhome2"), null, "same folder, no agent name: ambiguous");
  assert.equal(pickTerminal(item(), [{ ...a, state: "finished" }], "devhome2"), null);
});

test("pickTerminal only looks at the machine that holds the store", () => {
  const remote = term("devhome2/t4", "/w/app"), local = term("t1", "/w/app");
  assert.equal(pickTerminal(item(), [remote], null), null);
  assert.equal(pickTerminal(item(), [local], "devhome2"), null);
  assert.equal(pickTerminal(item(), [local], null).address, "t1");
});

test("toAsk: kind, tags and the agent's last note", () => {
  const a = toAsk(item({ kind: "review", priority: "urgent", blocking: true, thread: [{ by: "user", text: "ok" }, { by: "agent", text: "Updated   the page" }] }), "devhome2", null, null, NOW);
  assert.equal(a.id, askId("devhome2", 7));
  assert.equal(a.kind, "REVIEW");
  assert.equal(a.address, null);
  assert.equal(a.context, "urgent · waiting on you · update: Updated the page");
  assert.equal(a.detected_at, Date.parse("2026-12-10T10:00:00Z"));
  assert.equal(toAsk(item(), null, null, null, NOW).kind, "PENDING");
});

test("syncPending: creates cards, follows the store, closes what left it, never reopens an answered card", () => {
  const s = { asks: [] };
  const t4 = term("devhome2/t4", "/w/app");
  let made = syncPending(s, "devhome2", [item({ id: 1 }), item({ id: 2, from: { cwd: "/w/none" } })], [t4], describe, NOW);
  assert.equal(made.length, 2);
  const c1 = s.asks.find((a) => a.id === askId("devhome2", 1)), c2 = s.asks.find((a) => a.id === askId("devhome2", 2));
  assert.equal(c1.address, "devhome2/t4"); assert.equal(c1.space, "sp1"); assert.equal(c2.address, null);

  // The text changes and a terminal appears for item 2.
  syncPending(s, "devhome2", [item({ id: 1, text: "New text" }), item({ id: 2, from: { cwd: "/w/app" } })], [t4], describe, NOW);
  assert.equal(c1.question, "New text"); assert.equal(c2.address, "devhome2/t4");

  // Answered: the store still lists it, the card stays a receipt.
  c1.state = "delivered";
  syncPending(s, "devhome2", [item({ id: 1 })], [t4], describe, NOW);
  assert.equal(s.asks.filter((a) => a.id === c1.id).length, 1); assert.equal(c1.state, "delivered");
  assert.equal(c2.state, "stale"); assert.equal(c2.note, "Resolved");

  // Opened again with `pending reopen`.
  syncPending(s, "devhome2", [item({ id: 1 }), item({ id: 2 })], [t4], describe, NOW);
  assert.equal(c2.state, "pending");
});

test("syncPending leaves other machines' cards alone", () => {
  const s = { asks: [] };
  syncPending(s, null, [item({ id: 1 })], [], describe, NOW);
  syncPending(s, "devhome2", [], [], describe, NOW);
  assert.equal(s.asks[0].state, "pending");
});

test("replyMessage names the item, so the agent answers with pending reply", () => {
  assert.equal(replyMessage({ pending: { id: 7 } }, "  Use\nthe blue one "), "About your pending item #7: Use the blue one");
});

// -- the engine reads the stores of every machine --------------------------------------------
beforeEach(() => { resetHerdr(); });
const cx = { notify() {}, spawn: (fn) => (cx.last = fn(cx)), timer: { after: (ms, cb) => queueMicrotask(cb), every() {} } };

test("engine: reads each machine's store, and an unreachable machine keeps its cards", async () => {
  H.machines = [{ name: null }, { name: "devhome2" }];
  H.terminals = [term("devhome2/t4", "/w/app")];
  let down = false;
  H.exec = async (cmd, args, opts) => {
    if (opts?.on === "devhome2") { if (down) throw new Error("unreachable"); return { code: 0, stdout: JSON.stringify({ version: 2, items: [item({ id: 9 })] }), stderr: "" }; }
    return { code: 0, stdout: "", stderr: "" };   // this computer has no store
  };
  const e = new Engine();
  await e.syncPendingStores(cx);
  const c = readState().asks.find((a) => a.id === askId("devhome2", 9));
  assert.ok(c); assert.equal(c.address, "devhome2/t4"); assert.equal(c.state, "pending");
  down = true; e.pendingAt = 0;
  await e.syncPendingStores(cx);
  assert.equal(readState().asks.find((a) => a.id === c.id).state, "pending", "no read, no change");
});

test("engine: the generic staleness pass never touches a pending card", () => {
  H.terminals = [term("devhome2/t4", "/w/app")];
  const s = { asks: [] };
  syncPending(s, "devhome2", [item()], H.terminals, describe, NOW);
  H.__seed = s;
  // seed the shared store the way update() does, then run a tick
  globalThis.__herdr.store.set("pending.state", { schema: 1, asks: s.asks });
  new Engine().tick(cx);
  assert.equal(readState().asks[0].state, "pending");
});

// -- the panel ---------------------------------------------------------------------------------
const panel = () => Object.assign(Object.create(Pending.prototype), { config: { log: "" }, input: { set_value() {}, focus() {} }, other: null, otherText: "", drafts: {}, boxes: {} });
const seed = (ask) => { H.store.set("pending.state", { schema: 1, asks: [ask] }); return ask; };
const pcard = (o = {}) => seed({ ...toAsk(item(), "devhome2", term("devhome2/t4", "/w/app"), describe(term("devhome2/t4", "/w/app")), NOW), ...o });

test("panel: a reply is a message that names the item, and the card becomes a receipt", async () => {
  H.terminals = [term("devhome2/t4", "/w/app")];
  const calls = []; H.hc = async (args) => { calls.push(args); return { code: 0, stdout: "{}", stderr: "" }; };
  const ask = pcard();
  panel().sendText(ask, "Use blue", cx); await cx.last;
  assert.deepEqual(calls, [["send", "--json", "devhome2/t4", "About your pending item #7: Use blue"]]);
  const c = readState().asks[0]; assert.equal(c.state, "delivered"); assert.equal(c.answer, "Use blue");
});

test("panel: a reply is never forced into a dialog", async () => {
  H.terminals = [term("devhome2/t4", "/w/app")];
  H.hc = async (args) => ({ code: 1, stdout: "", stderr: "terminal is blocked; use --force" });
  const ask = pcard();
  panel().sendText(ask, "Use blue", cx); await cx.last;
  const c = readState().asks[0]; assert.equal(c.state, "failed"); assert.match(c.error, /blocked/);
});

test("panel: no terminal, no send", async () => {
  H.terminals = [];
  let sent = false; H.hc = async () => { sent = true; return { code: 0, stdout: "{}", stderr: "" }; };
  const ask = pcard();
  panel().sendText(ask, "x", cx);
  assert.equal(sent, false); assert.equal(readState().asks[0].state, "failed");
});

test("panel: Done and Snooze run pending on the machine that holds the store", async () => {
  H.terminals = [term("devhome2/t4", "/w/app")];
  const runs = []; H.exec = async (cmd, args, opts) => { runs.push({ args, on: opts?.on }); return { code: 0, stdout: "", stderr: "" }; };
  const ask = pcard();
  panel().closeItem(ask, "done", cx); await cx.last;
  assert.deepEqual(runs[0].args.slice(-2), ["done", "7"]); assert.equal(runs[0].on, "devhome2");
  const c = readState().asks[0]; assert.equal(c.state, "stale"); assert.equal(c.note, "Marked done");
});
