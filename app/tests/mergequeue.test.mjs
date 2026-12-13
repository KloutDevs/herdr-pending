// The merge queue as the panel shows it: reading `mergequeue json`, the words for each state, and
// the timer that keeps it fresh. The documents here are made up; none comes from a real repo.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { parseQueue, explainFailure, colorOf, duration, ago, sinceRead, progress, whatsHappening, jobUrl, badgeOf, summaryOf } from "../mods/tabs-pending/mergequeue-source.js";
import { MergeQueue, readQueue } from "../mods/tabs-pending/mergequeue.js";
import { resetHerdr } from "./herdr-stub.mjs";

const H = globalThis.__herdr;
const pr = (o = {}) => ({ number: 1, title: "Add a thing", url: "https://github.com/acme/app/pull/1", head: "feat/thing", base: "main", base_allowed: true, draft: false, auto_merge: false,
  merge_state: "CLEAN", review: "", state: { kind: "ready", label: "LISTO", icon: "✓", is_problem: false }, owner: { session: "oc-one", live: true, source: "branch" },
  ci: { checks: [], failed: null, running: null }, elapsed_seconds: 0, typical_seconds: 1200, detail: "", ...o });
const doc = (o = {}) => ({ version: 1, repo: "acme/app", age_seconds: 3, typical_ci_seconds: 1200, counts: { open: 2, ci: 1, ready: 1, queued: 0, merging: 0, problems: 0, blocked: 0 },
  prs: [pr(), pr({ number: 2, state: { kind: "ci", label: "EN CI", icon: "●", is_problem: false }, elapsed_seconds: 300, ci: { checks: [], failed: null, running: { name: "Quality", elapsed_seconds: 300 } } })],
  merged: [{ number: 9, title: "Old", url: "https://github.com/acme/app/pull/9", branch: "x", age_seconds: 60, merged_at: "2026-12-10T10:00:00Z" }], sessions: ["oc-one"], error: null, ...o });

test("parseQueue: a document of the version it knows", () => {
  const d = parseQueue(JSON.stringify(doc()));
  assert.equal(d.prs.length, 2); assert.equal(d.merged[0].number, 9);
});

test("parseQueue: anything else is not a document", () => {
  for (const t of [null, "", "  ", "{", "[]", JSON.stringify({ version: 2, prs: [] }), JSON.stringify({ version: 1 }), "mergequeue not found"]) assert.equal(parseQueue(t), null);
});

test("parseQueue: missing lists become empty, and an error stays on the document", () => {
  const d = parseQueue(JSON.stringify({ version: 1, prs: [], error: "gh failed" }));
  assert.deepEqual(d.merged, []); assert.deepEqual(d.sessions, []); assert.equal(d.error, "gh failed");
});

test("explainFailure names the cause in plain words", () => {
  assert.equal(explainFailure("mergequeue not found", 127).kind, "missing");
  assert.equal(explainFailure("", 127).kind, "missing");
  assert.equal(explainFailure("gh: To get started with GitHub CLI, please run: gh auth login", 1).kind, "auth");
  assert.equal(explainFailure("HTTP 401: Bad credentials", 1).kind, "auth");
  const e = explainFailure("\nrate limit hit\nmore", 1); assert.equal(e.kind, "error"); assert.equal(e.text, "rate limit hit");
  assert.match(explainFailure("", 3).text, /código 3/);
});

test("colorOf: ready is green, running is working, every problem is blocked", () => {
  assert.equal(colorOf("ready"), "done"); assert.equal(colorOf("ci"), "working");
  for (const k of ["conflict", "failed", "behind", "blocked"]) assert.equal(colorOf(k), "blocked");
  assert.equal(colorOf("something-new"), "dim");
});

test("duration and ago", () => {
  assert.deepEqual([45, 59.6, 60, 319, 3599, 3725, -4, undefined].map(duration), ["45s", "1m", "1m", "5m", "59m", "1h02", "0s", "0s"]);
  assert.deepEqual([5, 59, 60, 300, 7300, 200000].map(ago), ["hace 5 s", "hace 59 s", "hace 1 min", "hace 5 min", "hace 2 h", "hace 2 d"]);
  assert.equal(sinceRead(1000, 13400), 12); assert.equal(sinceRead(5000, 1000), 0);
});

test("progress: counts on from the read, and stays full past the typical time", () => {
  const p = pr({ elapsed_seconds: 300, typical_seconds: 1200 });
  assert.deepEqual(progress(p, 0), { elapsed: 300, typical: 1200, percent: 25, over: false, text: "5m/20m" });
  assert.equal(progress(p, 300).percent, 50);
  const late = progress(p, 1500); assert.equal(late.percent, 100); assert.equal(late.over, true);
  assert.equal(progress(pr({ elapsed_seconds: 90, typical_seconds: 0 })).text, "1m");
});

test("whatsHappening: a line for each state", () => {
  const ci = pr({ state: { kind: "ci" }, elapsed_seconds: 300, ci: { running: { name: "Quality" } } });
  assert.equal(whatsHappening(ci), "Quality · 5m/20m");
  assert.equal(whatsHappening(ci, 60), "Quality · 6m/20m");
  assert.equal(whatsHappening(pr({ state: { kind: "failed" }, ci: { failed: { name: "Unit tests", duration_seconds: 185 } } })), "Unit tests falló tras 3m");
  assert.equal(whatsHappening(pr({ state: { kind: "failed" }, ci: {} })), "El CI falló");
  assert.match(whatsHappening(pr({ state: { kind: "conflict" }, base: "main" })), /Choca con main/);
  assert.match(whatsHappening(pr({ state: { kind: "behind" }, base: "main" })), /main avanzó/);
  assert.equal(whatsHappening(pr({ state: { kind: "merging" } })), "Fusión automática armada");
  assert.equal(whatsHappening(pr({ state: { kind: "ready" } })), "Todo verde, se puede fusionar");
  assert.equal(whatsHappening(pr({ state: { kind: "ready" }, auto_merge: true })), "Todo verde · fusión automática");
  assert.equal(whatsHappening(pr({ state: { kind: "queued" }, detail: "██░░ esperando runner" })), "esperando runner");
});

test("jobUrl: the failed job, else the running one, else the PR", () => {
  assert.equal(jobUrl(pr({ ci: { failed: { url: "https://x/job/1" } } })), "https://x/job/1");
  assert.equal(jobUrl(pr({ ci: { failed: null, checks: [{ status: "IN_PROGRESS", url: "https://x/job/2" }] } })), "https://x/job/2");
  assert.equal(jobUrl(pr({ ci: { checks: [] } })), "https://github.com/acme/app/pull/1");
  assert.equal(jobUrl({}), null);
});

test("badgeOf and summaryOf", () => {
  assert.equal(badgeOf(null), null);
  assert.deepEqual(badgeOf(doc()), { n: 2, problem: false });
  assert.deepEqual(badgeOf(doc({ counts: { open: 3, problems: 1 } })), { n: 1, problem: true });
  assert.equal(badgeOf(doc({ counts: { open: 0, problems: 0 } })), null);
  assert.equal(summaryOf(doc()), "2 abiertos · 1 en CI · 1 listos");
  assert.equal(summaryOf(doc({ counts: { open: 4, ci: 1, queued: 1, ready: 1, merging: 1, problems: 2 } })), "4 abiertos · 1 en CI · 1 en cola · 1 listos · 1 fusionándose · 2 con problemas");
  assert.equal(summaryOf(null), "0 abiertos");
});

// -- the reader --------------------------------------------------------------------------------
const cx = { notify() {} };
beforeEach(() => { resetHerdr(); });
const reader = (config = {}) => { const m = new MergeQueue(); m.config = { mergequeue: true, mergequeue_bin: "", mergequeue_refresh: 45, ...config }; return m; };

test("tick: reads once, keeps the document and clears the loading mark", async () => {
  const calls = []; H.exec = async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { code: 0, stdout: JSON.stringify(doc()), stderr: "" }; };
  const m = reader({ mergequeue_bin: "~/x/mergequeue" });
  await m.tick(cx);
  const s = readQueue();
  assert.equal(s.data.prs.length, 2); assert.equal(s.error, null); assert.equal(s.loading, false); assert.ok(s.fetched_ms > 0);
  assert.equal(calls.length, 1); assert.equal(calls[0].cmd, "sh"); assert.equal(calls[0].args.at(-1), "~/x/mergequeue"); assert.ok(calls[0].opts.timeout >= 60000);
});

test("tick: does not read again before the interval, and force does", async () => {
  let n = 0; H.exec = async () => { n++; return { code: 0, stdout: JSON.stringify(doc()), stderr: "" }; };
  const m = reader();
  await m.tick(cx); await m.tick(cx); await m.tick(cx);
  assert.equal(n, 1);
  await m.refresh(cx);
  assert.equal(n, 2);
});

test("tick: never two reads at once", async () => {
  let n = 0, release; H.exec = () => { n++; return new Promise((res) => { release = () => res({ code: 0, stdout: JSON.stringify(doc()), stderr: "" }); }); };
  const m = reader();
  const first = m.tick(cx); await m.tick(cx, true); await m.tick(cx, true);
  assert.equal(n, 1);
  release(); await first;
  assert.equal(readQueue().loading, false);
});

test("tick: a failed read keeps the last document and says why", async () => {
  H.exec = async () => ({ code: 0, stdout: JSON.stringify(doc()), stderr: "" });
  const m = reader(); await m.tick(cx);
  H.exec = async () => ({ code: 1, stdout: "", stderr: "gh: Bad credentials (HTTP 401)" });
  await m.refresh(cx);
  const s = readQueue();
  assert.equal(s.data.prs.length, 2, "the last copy stays"); assert.equal(s.error.kind, "auth"); assert.equal(s.loading, false);
  H.exec = async () => ({ code: 0, stdout: JSON.stringify(doc({ prs: [] })), stderr: "" });
  await m.refresh(cx);
  assert.equal(readQueue().error, null, "a good read clears the error"); assert.equal(readQueue().data.prs.length, 0);
});

test("tick: the plugin's own error (it fell back to its last copy) is shown with the data", async () => {
  H.exec = async () => ({ code: 1, stdout: JSON.stringify(doc({ error: "rate limit exceeded" })), stderr: "" });
  await reader().tick(cx);
  const s = readQueue(); assert.equal(s.data.prs.length, 2); assert.equal(s.error.text, "rate limit exceeded");
});

test("tick: no plugin, no data, and a message that says what to do", async () => {
  H.exec = async () => ({ code: 127, stdout: "", stderr: "mergequeue not found" });
  await reader().tick(cx);
  const s = readQueue(); assert.equal(s.data, null); assert.equal(s.error.kind, "missing"); assert.match(s.error.text, /mergequeue_bin/);
});

test("tick: a read that cannot even start is an error, not a crash", async () => {
  H.exec = async () => { throw new Error("spawn sh ENOENT"); };
  await reader().tick(cx);
  assert.match(readQueue().error.text, /ENOENT/);
});

test("tick: switched off, or not configured yet, reads nothing", async () => {
  let n = 0; H.exec = async () => { n++; return { code: 0, stdout: JSON.stringify(doc()), stderr: "" }; };
  await reader({ mergequeue: false }).tick(cx, true);
  const m = new MergeQueue(); await m.tick(cx, true);
  assert.equal(n, 0);
});

test("tick: the interval comes from the configuration, never under 10 s", async () => {
  let n = 0; H.exec = async () => { n++; return { code: 0, stdout: JSON.stringify(doc()), stderr: "" }; };
  const m = reader({ mergequeue_refresh: 1 });
  await m.tick(cx); m.at -= 5000; await m.tick(cx);
  assert.equal(n, 1, "5 s later is still under the 10 s floor");
  m.at -= 6000; await m.tick(cx);
  assert.equal(n, 2);
});
