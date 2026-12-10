// The herdr-pending inbox as a source of cards. Pure functions, no Herdr import, so they can be
// tested with plain Node. The engine reads each machine's store and calls `syncPending`.
//
// An item is something an agent wrote down with `pending add "..."`. The store is a JSON file
// (`~/.local/state/herdr-pending/pending.json`) on the machine where the agent runs. The Rust CLI
// owns it: this module only reads it and never writes to it.

// Relative to the machine's home.
export const STORE = ".local/state/herdr-pending/pending.json";
export const SOURCE = "pending";
export const askId = (machine, id) => `pending:${machine ?? "local"}:${id}`;

const one = (s) => (s ?? "").replace(/\s+/g, " ").trim();

// The open items of a store file, in the order the file keeps them. null when the text is not a
// store (missing file, a half-written read): the caller must then leave its cards alone.
export function parseStore(text, now = Date.now()) {
  if (!text || !text.trim()) return null;
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || !Array.isArray(d.items)) return null;
  return d.items.filter((it) => it && it.status === "open" && !(it.snoozeUntil && Date.parse(it.snoozeUntil) > now));
}

// Terminals of one machine: a remote address is `machine/t7`, a local one is `t7`.
const onMachine = (t, machine) => (machine ? t.address.startsWith(`${machine}/`) : !t.address.includes("/"));

// The agent that wrote the item. The store records the folder it ran in, and its program name
// ("claude", "jcode"); several terminals can share a folder, so a guess that is not unique is
// no guess: an answer must never go to the wrong agent.
export function pickTerminal(item, terminals, machine) {
  const cwd = item.from?.cwd;
  if (!cwd) return null;
  let found = terminals.filter((t) => t.state === "live" && onMachine(t, machine) && t.cwd === cwd);
  if (found.length > 1 && item.from?.agent) {
    const want = String(item.from.agent).toLowerCase();
    const same = found.filter((t) => [t.agent, t.program?.key, t.status?.app].some((x) => x && String(x).toLowerCase().includes(want)));
    if (same.length) found = same;
  }
  return found.length === 1 ? found[0] : null;
}

const tags = (item) => [item.priority === "urgent" ? "urgent" : null, item.blocking ? "waiting on you" : null].filter(Boolean).join(" · ");

// The last thing said on the item, when it was the agent: that is what the person is answering.
function lastAgentNote(item) {
  const th = Array.isArray(item.thread) ? item.thread : [];
  const last = th[th.length - 1];
  return last && last.by === "agent" ? one(last.text) : "";
}

// `info` = { agent, program, app, space, space_name } from the terminal, when one was found.
export function toAsk(item, machine, terminal, info, now) {
  const note = lastAgentNote(item);
  const t = tags(item);
  return {
    id: askId(machine, item.id), source: SOURCE, pending: { machine: machine ?? null, id: item.id },
    address: terminal?.address ?? null, pane: info?.pane ?? null, space: info?.space ?? null, space_name: info?.space_name ?? item.from?.workspaceLabel ?? "",
    agent: info?.agent ?? item.from?.agent ?? "agent", program: info?.program ?? null, app: info?.app ?? null,
    cwd: item.from?.cwd ?? null, turn: 0, msg: "",
    detected_at: Date.parse(item.createdAt) || now, state: "pending", delivery: "send",
    kind: item.kind === "review" ? "REVIEW" : "PENDING", question: one(item.text), options: [], recommended: null,
    context: [t, note ? `update: ${note}` : ""].filter(Boolean).join(" · "), raw: "", source_detail: "store", confidence: 1, enriched: true,
    answer: null, answered_at: null, error: null, note: null,
  };
}

// Brings state `s` in line with one machine's open items. Returns the cards created.
//   - a new open item becomes a card; a card whose item is gone becomes stale ("Resolved");
//   - a card already answered, dismissed or stale is never reopened by the sync, so an answer
//     that the agent has not closed yet does not come back as a new card;
//   - a pending card follows its item (text, context) and keeps finding its terminal.
export function syncPending(s, machine, items, terminals, describe, now = Date.now()) {
  const created = [];
  const open = new Map(items.map((it) => [askId(machine, it.id), it]));
  for (const a of s.asks) {
    if (a.source !== SOURCE || (a.pending?.machine ?? null) !== (machine ?? null)) continue;
    const it = open.get(a.id);
    if (!it) {
      if (a.state === "pending" || a.state === "failed") { a.state = "stale"; a.note = "Resolved"; a.ended_at = now; }
      continue;
    }
    // Closed by the agent or the person, then opened again (`pending reopen`).
    if (a.state === "stale" && a.note === "Resolved") { a.state = "pending"; a.note = null; delete a.ended_at; }
    if (a.state !== "pending" && a.state !== "failed") continue;
    const term = pickTerminal(it, terminals, machine);
    const fresh = toAsk(it, machine, term, term ? describe(term) : null, now);
    for (const k of ["question", "context", "address", "pane", "space", "space_name", "agent", "program", "app"]) a[k] = fresh[k];
    open.delete(a.id);
  }
  for (const [id, it] of open) {
    if (s.asks.some((a) => a.id === id)) continue;
    const term = pickTerminal(it, terminals, machine);
    const ask = toAsk(it, machine, term, term ? describe(term) : null, now);
    s.asks.unshift(ask);
    created.push(ask);
  }
  return created;
}

// What the panel says to the agent. The herdr-pending convention: the agent answers with
// `pending reply N "..."`, so the message names the item.
export const replyMessage = (ask, text) => `About your pending item #${ask.pending.id}: ${one(text)}`;
