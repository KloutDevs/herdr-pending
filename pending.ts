#!/usr/bin/env bun
// Shared pending inbox: agents add/done/rm items with the CLI, the human reads and edits them in a side panel.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const STATE_DIR = process.env.HERDR_PENDING_DIR ?? join(process.env.XDG_STATE_HOME ?? join(process.env.HOME!, ".local/state"), "herdr-pending");
const DATA = join(STATE_DIR, "pending.json");
const LOCK = join(STATE_DIR, "lock");
const PANEL_FILE = join(STATE_DIR, "panel-pane"); // legacy single-panel file
// One panel per Herdr workspace. State is kept per Herdr session (pane ids differ between sessions).
const SESSION_KEY = createHash("sha1").update(process.env.HERDR_SOCKET_PATH ?? "default").digest("hex").slice(0, 8);
const PANELS = join(STATE_DIR, `panels-${SESSION_KEY}.json`);
const HERDR = process.env.HERDR_BIN_PATH ?? "herdr";
const PLUGIN_ID = "klout.pending";
const TZ = process.env.PENDING_TZ ?? "America/Managua";
const STALE_DAYS = 2;

type Origin = { pane?: string; workspace?: string; workspaceLabel?: string; agent?: string; cwd?: string };
type Item = {
  id: number; text: string; status: "open" | "done"; from: Origin | "user"; createdAt: string;
  priority?: "normal" | "urgent"; due?: string; blocking?: boolean; note?: string;
  doneAt?: string; closedAs?: "done" | "removed"; archivedAt?: string;
};
type Store = { version: 2; nextId: number; items: Item[]; archive: Item[] };

mkdirSync(STATE_DIR, { recursive: true });

function load(): Store {
  if (!existsSync(DATA)) return { version: 2, nextId: 1, items: [], archive: [] };
  const s = JSON.parse(readFileSync(DATA, "utf8"));
  return { version: 2, nextId: s.nextId, items: s.items ?? [], archive: s.archive ?? [] };
}

// Cross-process lock (several agents can write at once): mkdir is atomic.
async function mutate<T>(fn: (s: Store) => T): Promise<T> {
  const start = Date.now();
  for (;;) {
    try { mkdirSync(LOCK); break; } catch {
      try { if (Date.now() - statSync(LOCK).mtimeMs > 10_000) rmdirSync(LOCK); } catch {}
      if (Date.now() - start > 5_000) throw new Error("No se pudo tomar el bloqueo de pendientes");
      await Bun.sleep(25);
    }
  }
  try {
    const store = load();
    const out = fn(store);
    const tmp = `${DATA}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(store, null, 2));
    renameSync(tmp, DATA);
    return out;
  } finally { try { rmdirSync(LOCK); } catch {} }
}

// ---------- herdr helpers ----------
function herdrRun(args: string[]) { return spawnSync(HERDR, args, { encoding: "utf8", timeout: 5000 }); }
function herdrJson(args: string[]): any {
  const r = herdrRun(args);
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout).result; } catch { return null; }
}

function detectOrigin(): Origin {
  const o: Origin = { cwd: process.cwd() };
  if (!process.env.HERDR_PANE_ID) return o;
  const pane = herdrJson(["pane", "current", "--current"])?.pane;
  if (pane) { o.pane = pane.pane_id; o.workspace = pane.workspace_id; o.agent = pane.agent; o.cwd = pane.cwd ?? o.cwd; }
  const ws = herdrJson(["workspace", "list"])?.workspaces?.find((w: any) => w.workspace_id === o.workspace);
  if (ws) o.workspaceLabel = ws.label;
  return o;
}

const wsName = (f: Item["from"]) => f === "user" ? "tú" : (f.workspaceLabel ?? f.workspace ?? "sesión");
const origin = (f: Item["from"]) => f === "user" ? "tú" : [f.workspaceLabel ?? f.workspace, f.agent].filter(Boolean).join(" · ") || "sesión";

function notify(title: string, body: string, urgent: boolean) {
  if (process.env.PENDING_NOTIFY === "0" || !process.env.HERDR_ENV) return;
  herdrRun(["notification", "show", title, "--body", body, "--position", "bottom-right", "--sound", urgent ? "request" : "none"]);
}

// Tells the agent that was waiting on a blocking item that the user answered. Returns a short status for the UI.
function wakeAgent(item: Item, verdict: "resuelto" | "descartado", note?: string): string {
  if (!item.blocking || item.from === "user" || !item.from.pane) return "";
  if (process.env.HERDR_PANE_ID && process.env.HERDR_PANE_ID === item.from.pane) return ""; // the agent itself closed it
  const msg = `El usuario marcó como ${verdict} tu pendiente #${item.id}: "${item.text}".${note ? ` Nota: ${note}` : ""} Puedes continuar.`;
  const r = herdrRun(["agent", "prompt", item.from.pane, msg]);
  return r.status === 0 ? "agente avisado" : "no se pudo avisar al agente";
}

// ---------- dates ----------
const dayKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d); // YYYY-MM-DD
const today = () => dayKey(new Date());
const toUtc = (k: string) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10));
const addDays = (k: string, n: number) => new Date(toUtc(k) + n * 86400000).toISOString().slice(0, 10);
const diffDays = (a: string, b: string) => Math.round((toUtc(a) - toUtc(b)) / 86400000);
const WEEKDAYS: Record<string, number> = { domingo: 0, lunes: 1, martes: 2, miercoles: 3, miércoles: 3, jueves: 4, viernes: 5, sabado: 6, sábado: 6 };

function parseDue(raw: string): string | null {
  const s = raw.trim().toLowerCase(), t = today();
  if (s === "hoy") return t;
  if (s === "mañana" || s === "manana") return addDays(t, 1);
  let m = s.match(/^\+(\d+)d?$/); if (m) return addDays(t, +m[1]);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  m = s.match(/^(\d{1,2})\/(\d{1,2})$/); if (m) return `${t.slice(0, 4)}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  if (s in WEEKDAYS) { const now = new Date(toUtc(t)).getUTCDay(); let n = (WEEKDAYS[s] - now + 7) % 7; if (n === 0) n = 7; return addDays(t, n); }
  return null;
}

function dueLabel(due: string): { text: string; overdue: boolean } {
  const d = diffDays(due, today());
  if (d < 0) return { text: `venció hace ${-d}d`, overdue: true };
  if (d === 0) return { text: "vence hoy", overdue: false };
  if (d === 1) return { text: "vence mañana", overdue: false };
  return { text: `vence ${due.slice(8, 10)}/${due.slice(5, 7)}`, overdue: false };
}

function age(iso: string): { text: string; stale: boolean } {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (min < 60) return { text: `hace ${min}m`, stale: false };
  if (min < 1440) return { text: `hace ${Math.floor(min / 60)}h`, stale: false };
  const d = Math.floor(min / 1440);
  return { text: `hace ${d}d`, stale: d >= STALE_DAYS };
}

// Urgent first, then earliest due date, then oldest.
function cmp(a: Item, b: Item) {
  if (a.status !== b.status) return a.status === "open" ? -1 : 1;
  const ua = a.priority === "urgent" ? 0 : 1, ub = b.priority === "urgent" ? 0 : 1;
  if (ua !== ub) return ua - ub;
  if (a.due !== b.due) return (a.due ?? "9999") < (b.due ?? "9999") ? -1 : 1;
  return a.id - b.id;
}

// ---------- arg parsing ----------
function takeOpt(args: string[], name: string): string | undefined {
  const i = args.indexOf(name); if (i < 0) return undefined;
  const v = args[i + 1]; args.splice(i, v === undefined ? 1 : 2); return v;
}
function takeFlag(args: string[], name: string) { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; }
const ids = (a: string[]) => a.map(Number).filter(Number.isInteger);

function usage(): never {
  console.error(`Uso: pending <comando>
  add [--urgent] [--blocking] [--until FECHA] "texto"
        Anota un pendiente para el usuario (imprime su id).
        --blocking: quedas esperando; cuando el usuario lo resuelva, herdr te avisa.
        FECHA: hoy, mañana, +3d, lunes..domingo, 2026-12-31 o 31/12
  list [--all|--done|--json] [--ws NOMBRE] [--agent NOMBRE]
  done <id...> [--note "texto"]   Marca como hecho (la nota la leen los agentes con list --done)
  reopen <id...>                  Vuelve a abrir
  rm <id...>                      Quita (queda en el historial)
  clear --done                    Archiva todos los hechos
  history [--limit N]             Historial de archivados
  restore <id...>                 Recupera del historial
  panel                           Panel interactivo en esta terminal
  toggle                          Activa/desactiva el panel lateral en todos los workspaces
  ensure                          Asegura un panel en cada workspace (si está activado)
  popup                           Abre los pendientes en una ventana flotante (sirve en cualquier workspace)`);
  process.exit(2);
}

function line(i: Item) {
  const bits = [origin(i.from), age(i.createdAt).text];
  if (i.due) bits.push(dueLabel(i.due).text);
  if (i.blocking) bits.push("bloquea");
  const mark = i.status === "done" ? "x" : i.priority === "urgent" ? "!" : " ";
  return `${String(i.id).padStart(3)} [${mark}] ${i.text}  (${bits.join(" · ")})${i.note ? `\n      nota: ${i.note}` : ""}`;
}

// ---------- store operations (shared by CLI and panel) ----------
async function closeItems(want: number[], as: "done" | "removed", note?: string): Promise<Item[]> {
  return mutate(s => {
    const hit = s.items.filter(i => want.includes(i.id));
    const at = new Date().toISOString();
    for (const i of hit) {
      if (as === "done") { i.status = "done"; i.doneAt = at; if (note) i.note = note; }
      else { s.items = s.items.filter(x => x.id !== i.id); s.archive.push({ ...i, closedAs: "removed", archivedAt: at }); }
    }
    return hit;
  });
}
async function archiveDone(): Promise<number> {
  return mutate(s => {
    const done = s.items.filter(i => i.status === "done"), at = new Date().toISOString();
    s.items = s.items.filter(i => i.status !== "done");
    s.archive.push(...done.map(i => ({ ...i, closedAs: "done" as const, archivedAt: at })));
    return done.length;
  });
}
async function restore(want: number[]): Promise<number> {
  return mutate(s => {
    const back = s.archive.filter(i => want.includes(i.id));
    s.archive = s.archive.filter(i => !want.includes(i.id));
    for (const i of back) { i.status = "open"; delete i.doneAt; delete i.closedAs; delete i.archivedAt; s.items.push(i); }
    return back.length;
  });
}
async function reopen(want: number[]): Promise<number> {
  return mutate(s => s.items.filter(i => want.includes(i.id)).map(i => { i.status = "open"; delete i.doneAt; }).length);
}
async function addItem(text: string, from: Item["from"], opts: { urgent?: boolean; blocking?: boolean; due?: string } = {}): Promise<Item> {
  return mutate(s => {
    const it: Item = { id: s.nextId++, text, status: "open", from, createdAt: new Date().toISOString() };
    if (opts.urgent) it.priority = "urgent";
    if (opts.blocking) it.blocking = true;
    if (opts.due) it.due = opts.due;
    s.items.push(it); return it;
  });
}

// ---------- CLI ----------
async function cli(argv: string[]) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "add": {
      const urgent = takeFlag(rest, "--urgent"), blocking = takeFlag(rest, "--blocking"), until = takeOpt(rest, "--until");
      const text = rest.join(" ").trim(); if (!text) usage();
      let due: string | undefined;
      if (until) { const d = parseDue(until); if (!d) { console.error(`Fecha no válida: ${until}`); process.exit(2); } due = d; }
      const it = await addItem(text, detectOrigin(), { urgent, blocking, due });
      notify(urgent || blocking ? "Pendiente urgente" : "Pendiente nuevo", `${text} (${origin(it.from)})`, urgent || blocking);
      console.log(it.id);
      if (blocking) console.error("Pendiente bloqueante: espera la respuesta; herdr te avisará cuando el usuario lo resuelva.");
      return;
    }
    case "list": {
      const json = takeFlag(rest, "--json"), all = takeFlag(rest, "--all"), onlyDone = takeFlag(rest, "--done");
      const ws = takeOpt(rest, "--ws"), agent = takeOpt(rest, "--agent");
      let items = load().items.filter(i => all || (onlyDone ? i.status === "done" : i.status === "open"));
      if (ws) items = items.filter(i => wsName(i.from).toLowerCase() === ws.toLowerCase());
      if (agent) items = items.filter(i => i.from !== "user" && i.from.agent === agent);
      items.sort(cmp);
      if (json) { console.log(JSON.stringify(items, null, 2)); return; }
      if (!items.length) { console.log("Sin pendientes."); return; }
      for (const i of items) console.log(line(i));
      return;
    }
    case "done": {
      const note = takeOpt(rest, "--note"), want = ids(rest); if (!want.length) usage();
      const hit = await closeItems(want, "done", note);
      const msgs = hit.map(i => wakeAgent(i, "resuelto", note)).filter(Boolean);
      console.log(`${hit.length} actualizado(s)${msgs.length ? " · " + msgs.join(", ") : ""}`); return;
    }
    case "reopen": { const want = ids(rest); if (!want.length) usage(); console.log(`${await reopen(want)} actualizado(s)`); return; }
    case "rm": {
      const want = ids(rest); if (!want.length) usage();
      const hit = await closeItems(want, "removed");
      const msgs = hit.map(i => wakeAgent(i, "descartado")).filter(Boolean);
      console.log(`${hit.length} quitado(s) (en el historial)${msgs.length ? " · " + msgs.join(", ") : ""}`); return;
    }
    case "clear": { if (!takeFlag(rest, "--done")) usage(); console.log(`${await archiveDone()} archivado(s)`); return; }
    case "history": {
      const limit = Number(takeOpt(rest, "--limit") ?? 30);
      const arch = load().archive.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "")).slice(0, limit);
      if (!arch.length) { console.log("Historial vacío."); return; }
      for (const i of arch) console.log(`${line(i).replace(/\[.\]/, i.closedAs === "removed" ? "[-]" : "[x]")}  · ${(i.archivedAt ?? "").slice(0, 10)}`);
      return;
    }
    case "restore": { const want = ids(rest); if (!want.length) usage(); console.log(`${await restore(want)} recuperado(s)`); return; }
    case "toggle": return toggle();
    case "ensure": return ensure(false);
    case "startup": return ensure(true);
    case "popup": return popup();
    case "panel": return panel();
    default: usage();
  }
}

// ---------- herdr side panels (one per workspace, kept alive across workspaces and restarts) ----------
type Panels = { enabled: boolean; panes: Record<string, string> };
const loadPanels = (): Panels => { try { return { enabled: false, panes: {}, ...JSON.parse(readFileSync(PANELS, "utf8")) }; } catch { return { enabled: false, panes: {} }; } };
const savePanels = (p: Panels) => writeFileSync(PANELS, JSON.stringify(p, null, 2));
const livePanes = (): Set<string> => new Set((herdrJson(["pane", "list"])?.panes ?? []).map((p: any) => p.pane_id));

async function withPanelLock<T>(fn: () => T): Promise<T> {
  const lock = `${PANELS}.lock`, start = Date.now();
  for (;;) {
    try { mkdirSync(lock); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) rmdirSync(lock); } catch {}
      if (Date.now() - start > 20_000) throw new Error("No se pudo tomar el bloqueo de paneles");
      await Bun.sleep(100);
    }
  }
  try { return fn(); } finally { try { rmdirSync(lock); } catch {} }
}

function openPanel(workspace: string): string | null {
  // Real herdr requires an existing pane to split: use a pane of the workspace's active tab, not the panel itself.
  const ws = (herdrJson(["workspace", "list"])?.workspaces ?? []).find((w: any) => w.workspace_id === workspace);
  const panes: any[] = herdrJson(["pane", "list", "--workspace", workspace])?.panes ?? [];
  const target = panes.find((p) => p.tab_id === ws?.active_tab_id && p.label !== "Pendientes") ?? panes.find((p) => p.label !== "Pendientes");
  if (!target) return null;
  const r = herdrRun(["plugin", "pane", "open", "--plugin", PLUGIN_ID, "--entrypoint", "panel", "--placement", "split", "--direction", "right", "--target-pane", target.pane_id, "--no-focus"]);
  if (r.status !== 0) { console.error(r.stderr || r.stdout); return null; }
  try { const res = JSON.parse(r.stdout).result; return res?.plugin_pane?.pane?.pane_id ?? res?.pane?.pane_id ?? res?.pane_id ?? null; } catch { return null; }
}

// reset=true (server startup): panes recorded before the restart come back as plain shells, so close them and open fresh panels.
async function ensure(reset: boolean) {
  await withPanelLock(() => {
    const st = loadPanels(); if (!st.enabled) return;
    const workspaces: string[] = (herdrJson(["workspace", "list"])?.workspaces ?? []).map((w: any) => w.workspace_id);
    if (!workspaces.length) return;
    let live = livePanes();
    if (reset) { for (const id of Object.values(st.panes)) if (live.has(id)) herdrRun(["plugin", "pane", "close", id]); st.panes = {}; live = livePanes(); }
    for (const ws of Object.keys(st.panes)) if (!workspaces.includes(ws) || !live.has(st.panes[ws])) delete st.panes[ws];
    for (const ws of workspaces) if (!st.panes[ws]) { const id = openPanel(ws); if (id) st.panes[ws] = id; }
    savePanels(st);
  });
}

async function toggle() {
  await withPanelLock(() => {
    if (existsSync(PANEL_FILE)) { const old = readFileSync(PANEL_FILE, "utf8").trim(); if (old && livePanes().has(old)) herdrRun(["plugin", "pane", "close", old]); try { writeFileSync(PANEL_FILE, ""); } catch {} }
    const st = loadPanels();
    if (st.enabled) { const live = livePanes(); for (const id of Object.values(st.panes)) if (live.has(id)) herdrRun(["plugin", "pane", "close", id]); savePanels({ enabled: false, panes: {} }); console.log("Panel desactivado en todos los workspaces"); }
    else { savePanels({ enabled: true, panes: st.panes }); console.log("Panel activado"); }
  });
  if (loadPanels().enabled) await ensure(false);
}

function popup() {
  const r = herdrRun(["plugin", "pane", "open", "--plugin", PLUGIN_ID, "--entrypoint", "popup", "--placement", "popup", "--width", "70%", "--height", "80%"]);
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
}

// ---------- interactive panel ----------
function wrap(text: string, width: number): string[] {
  const out: string[] = []; let ln = "";
  for (const w of text.split(/\s+/)) {
    if (!ln) ln = w; else if ((ln + " " + w).length <= width) ln += " " + w; else { out.push(ln); ln = w; }
    while (ln.length > width) { out.push(ln.slice(0, width)); ln = ln.slice(width); }
  }
  if (ln) out.push(ln); return out.length ? out : [""];
}

// Inline syntax when adding from the panel: leading "!" = urgent, "@fecha" = due date.
function parseInline(raw: string): { text: string; urgent: boolean; due?: string } {
  let text = raw.trim(), urgent = false, due: string | undefined;
  if (text.startsWith("!")) { urgent = true; text = text.slice(1).trim(); }
  const m = text.match(/\s@(\S+)\s*$/) ?? text.match(/^@(\S+)\s+/);
  if (m) { const d = parseDue(m[1]); if (d) { due = d; text = text.replace(m[0], " ").trim(); } }
  return { text, urgent, due };
}

async function panel() {
  if (!process.stdin.isTTY) { console.error("El panel necesita una terminal interactiva"); process.exit(1); }
  const E = "\x1b[", C = (code: string, s: string) => `${E}${code}m${s}${E}0m`;
  const dim = (s: string) => C("2", s), bold = (s: string) => C("1", s);
  let sel = 0, top = 0, mode: "list" | "add" | "note" = "list", draft = "", note = "", showDone = true, view: "open" | "history" = "open";
  let filter: string | null = null, lastMtime = -1;

  const groupName = (it: Item) => wsName(it.from) === "tú" ? "Míos" : wsName(it.from);
  const visible = (): Item[] => {
    const s = load();
    if (view === "history") return s.archive.slice().sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
    const items = s.items.filter(i => (showDone || i.status === "open") && (!filter || wsName(i.from) === filter));
    // Groups with an urgent open item first, then alphabetical; "Míos" (your own) last. Inside a group: urgent, due date, id.
    const urgentIn = new Set(items.filter(i => i.status === "open" && i.priority === "urgent").map(groupName));
    const rank = (n: string) => (n === "Míos" ? 2 : urgentIn.has(n) ? 0 : 1);
    return items.sort((a, b) => { const ga = groupName(a), gb = groupName(b); return ga === gb ? cmp(a, b) : rank(ga) - rank(gb) || ga.localeCompare(gb); });
  };

  // Each row is a list of colored segments. Light style: thin rules, colored group titles, a pointer for the selection.
  type Seg = { t: string; c?: string };
  const fg = (n: number) => `38;5;${n}`;
  const WS_COLORS = [39, 41, 208, 171, 220, 44, 204, 112, 141, 209, 80, 185];
  const wsColor = (name: string) => WS_COLORS[[...name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % WS_COLORS.length];
  const paint = (segs: Seg[]) => segs.map(g => g.c ? `${E}${g.c}m${g.t}${E}0m` : g.t).join("");

  function draw() {
    const w = Math.max(20, process.stdout.columns ?? 40), h = process.stdout.rows ?? 24, list = visible();
    sel = Math.min(sel, Math.max(0, list.length - 1));
    const all = load(), openN = all.items.filter(i => i.status === "open").length;
    const urgentN = all.items.filter(i => i.status === "open" && i.priority === "urgent").length;
    const rows: { segs: Seg[]; idx: number }[] = [];
    const hist = view === "history";
    let lastGroup = "";
    list.forEach((it, idx) => {
      const group = groupName(it), color = wsColor(group), done = it.status === "done" || hist, urgent = it.priority === "urgent" && !done, picked = idx === sel;
      if (!hist && group !== lastGroup) { // Group title: colored name + counts, then a thin rule.
        if (lastGroup) rows.push({ idx: -1, segs: [{ t: "" }] });
        lastGroup = group;
        const inGroup = list.filter(x => groupName(x) === group), open = inGroup.filter(x => x.status === "open").length, urg = inGroup.filter(x => x.status === "open" && x.priority === "urgent").length;
        const name = ` ${group} `, count = ` ${open}${urg ? ` · ${urg}!` : ""}`;
        rows.push({ idx: -1, segs: [{ t: "──", c: fg(color) }, { t: name, c: `1;${fg(color)}` }, { t: count, c: fg(244) }, { t: " " + "─".repeat(Math.max(0, w - 4 - [...name].length - [...count].length)), c: fg(238) }] });
      }
      const ptr: Seg = { t: picked ? "›" : " ", c: `1;${fg(81)}` };
      const mark = hist ? (it.closedAs === "removed" ? "– " : "✓ ") : done ? "✓ " : urgent ? "▲ " : "● ";
      const markC = hist ? (it.closedAs === "removed" ? fg(244) : fg(108)) : done ? fg(108) : urgent ? `1;${fg(196)}` : fg(color);
      const textC = done ? `2;${fg(250)}` : urgent ? `1;${fg(210)}` : picked ? `1;${fg(231)}` : fg(253);
      wrap(it.text, w - 4).forEach((l, k) => rows.push({ idx, segs: [ptr, ...(k === 0 ? [{ t: mark, c: markC }] : [{ t: "  " }]), { t: l, c: textC }] }));
      // Meta line: (workspace in history) · agent · age · due · blocking.
      const a = age(it.createdAt), meta: Seg[] = [{ t: "   " }];
      if (hist) meta.push({ t: `${group} · `, c: fg(color) });
      if (it.from !== "user" && it.from.agent) meta.push({ t: `${it.from.agent} · `, c: fg(244) });
      meta.push({ t: a.text, c: a.stale && !done ? `1;${fg(208)}` : fg(244) });
      if (it.due && !done) { const d = dueLabel(it.due); meta.push({ t: ` · ${d.text}`, c: d.overdue ? `1;${fg(196)}` : d.text === "vence hoy" ? `1;${fg(220)}` : d.text === "vence mañana" ? fg(214) : fg(109) }); }
      if (it.blocking && !done) meta.push({ t: " · ⏸ bloquea", c: `1;${fg(213)}` });
      // Wrap the meta line by segments instead of cutting words.
      let cur: Seg[] = [], used = 0;
      for (const g of meta) {
        const len = [...g.t].length;
        if (used + len > w && cur.length > 1) { rows.push({ idx, segs: cur }); cur = [{ t: "   " }, { t: g.t.replace(/^ · /, ""), c: g.c }]; used = 3 + [...g.t.replace(/^ · /, "")].length; }
        else { cur.push(g); used += len; }
      }
      rows.push({ idx, segs: cur });
      if (it.note) wrap("↳ " + it.note, w - 4).forEach(l => rows.push({ idx, segs: [{ t: "   " + l, c: fg(117) }] }));
    });
    const avail = Math.max(3, h - 4);
    const first = rows.findIndex(r => r.idx === sel), last = rows.length - 1 - [...rows].reverse().findIndex(r => r.idx === sel);
    if (first >= 0) { if (first < top) top = first; if (last >= top + avail) top = last - avail + 1; }
    if (first > 0 && rows[first - 1].idx === -1 && first - 1 < top) top = first - 1; // keep the group title above the first item
    top = Math.max(0, Math.min(top, Math.max(0, rows.length - avail)));
    const title = hist ? `Historial (${list.length})` : `Pendientes (${openN})`;
    let out = `${E}H${E}2J${C(`1;${fg(81)}`, " " + title)}${urgentN && !hist ? C(`1;${fg(196)}`, ` · ${urgentN} urgente${urgentN > 1 ? "s" : ""}`) : ""}${filter ? C(fg(220), ` · ${filter}`) : ""}${!hist && !showDone ? dim(" · sin hechos") : ""}\n${C(fg(238), "─".repeat(w))}\n`;
    if (!list.length) out += dim(hist ? " Historial vacío.\n" : " Sin pendientes.\n");
    rows.slice(top, top + avail).forEach(r => { out += paint(r.segs) + "\n"; });
    out += `${E}${h - 1};1H${C(fg(238), "─".repeat(w))}`;
    const help = hist ? (w >= 50 ? "j/k mover · u recuperar · v volver · q salir" : "j/k u v q") : (w >= 70 ? "j/k · ⏎ ir · d hecho · n nota · x quitar · a nuevo · ! urgente · f filtro · v historial · q" : "⏎ d n x a ! f v q");
    out += `${E}${h};1H${mode === "list" ? (note ? C(fg(222), " " + note.slice(0, w - 1)) : C(fg(245), " " + help.slice(0, w - 1))) : C(fg(81), mode === "add" ? " + " : " nota: ") + draft + "█"}`;
    process.stdout.write(out);
  }

  const cleanup = () => { process.stdout.write(`${E}?1049l${E}?25h`); process.stdin.setRawMode(false); process.exit(0); };
  process.stdout.write(`${E}?1049h${E}?25l`);
  process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding("utf8");
  process.stdout.on("resize", draw);
  setInterval(() => { try { const m = statSync(DATA).mtimeMs; if (m !== lastMtime) { lastMtime = m; draw(); } } catch { draw(); } }, 500);
  setInterval(() => { if (mode === "list") draw(); }, 60_000); // keep "hace Xm" fresh

  let queue: Promise<void> = Promise.resolve();
  process.stdin.on("data", (chunk: string) => {
    // Input can arrive batched ("jd" or pasted text): split into keys and handle them in order.
    for (const key of chunk.match(/\x1b\[[A-D]|[\s\S]/g) ?? []) queue = queue.then(() => handleKey(key));
  });

  async function handleKey(k: string) {
    note = "";
    const list = visible(), cur = list[sel];
    if (mode !== "list") {
      if (k === "\r") {
        const t = draft.trim(); draft = "";
        if (mode === "add" && t) { const p = parseInline(t); if (p.text) await addItem(p.text, "user", { urgent: p.urgent, due: p.due }); }
        if (mode === "note" && cur) { const hit = await closeItems([cur.id], "done", t || undefined); note = hit.map(i => wakeAgent(i, "resuelto", t || undefined)).filter(Boolean).join(", "); }
        mode = "list";
      } else if (k === "\x1b") { draft = ""; mode = "list"; }
      else if (k === "\x7f") draft = draft.slice(0, -1);
      else if (k === "\x03") return cleanup();
      else if (k >= " " && !k.startsWith("\x1b")) draft += k;
      return draw();
    }
    if (k === "q" || k === "\x03") return cleanup();
    if (k === "j" || k === "\x1b[B") sel = Math.min(list.length - 1, sel + 1);
    else if (k === "k" || k === "\x1b[A") sel = Math.max(0, sel - 1);
    else if (k === "v") { view = view === "open" ? "history" : "open"; sel = 0; top = 0; }
    else if (view === "history") { if (k === "u" && cur) { await restore([cur.id]); note = "recuperado"; } }
    else if (k === "a") mode = "add";
    else if (k === "h") showDone = !showDone;
    else if (k === "f") {
      const names = [...new Set(load().items.filter(i => i.status === "open").map(i => wsName(i.from)))].sort();
      const idx = filter ? names.indexOf(filter) : -1; filter = idx + 1 < names.length ? names[idx + 1] : null; sel = 0; top = 0;
    }
    else if (k === "\r" && cur) {
      if (cur.from === "user" || !cur.from.pane) note = "Este pendiente no tiene sesión de origen";
      else { const r = herdrRun(["agent", "focus", cur.from.pane]); note = r.status === 0 ? "" : "No se pudo ir (¿la sesión se cerró?)"; }
    }
    else if (k === "d" && cur) {
      if (cur.status === "done") await reopen([cur.id]); else { const hit = await closeItems([cur.id], "done"); note = hit.map(i => wakeAgent(i, "resuelto")).filter(Boolean).join(", "); }
    }
    else if (k === "n" && cur && cur.status === "open") mode = "note";
    else if (k === "!" && cur) await mutate(s => { const i = s.items.find(x => x.id === cur.id); if (i) i.priority = i.priority === "urgent" ? "normal" : "urgent"; });
    else if (k === "x" && cur) { const hit = await closeItems([cur.id], "removed"); note = hit.map(i => wakeAgent(i, "descartado")).filter(Boolean).join(", ") || "quitado (v = historial)"; }
    else if (k === "c") note = `${await archiveDone()} hecho(s) archivado(s)`;
    draw();
  }
  draw();
}

await cli(process.argv.slice(2));
