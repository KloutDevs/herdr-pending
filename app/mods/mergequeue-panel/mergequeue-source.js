// The merge queue of a GitHub repo as the app shows it. Pure functions, no Herdr import, so they
// can be tested with plain Node. The data comes from `mergequeue json`, the herdr-mergequeue
// plugin's machine-readable view (schema version 1: README, section «Para la app»). The plugin
// owns every rule (what is ready, what is a problem, which session owns a branch); this module
// only reads its output and shapes it for the panel.

export const KEY = "mergequeue.state";
export const SCHEMA = 1;          // of the state kept here
export const JSON_VERSION = 1;    // of `mergequeue json`, the contract this reader understands
export const DEFAULT_REFRESH = 45;

// Where the plugin's launcher may be, in order: the configured path, one on PATH, the folder
// the plugin is usually cloned to. The launcher builds the binary the first time it runs.
export const FIND_AND_RUN = 'for b in "$1" "$(command -v mergequeue 2>/dev/null)" "$HOME/Trabajo/KloutDevs/herdr-mergequeue/mergequeue"; do case "$b" in "~/"*) b="$HOME/${b#\\~/}";; esac; if [ -n "$b" ] && [ -x "$b" ]; then exec "$b" json; fi; done; echo "mergequeue not found" >&2; exit 127';

// What the panel can say about a failed read, in the words of the person, not of the shell.
export function explainFailure(stderr, code) {
  const text = String(stderr ?? "").trim();
  if (code === 127 || /mergequeue not found/.test(text)) return { kind: "missing", text: "No se encontró el plugin herdr-mergequeue. Hay que clonarlo o indicar su ruta en pending-app.json (mergequeue_bin)." };
  if (/auth|login|401|credentials/i.test(text)) return { kind: "auth", text: "gh no tiene sesión en esta máquina (gh auth login)." };
  return { kind: "error", text: text.split("\n").find((l) => l.trim()) ?? `mergequeue terminó con código ${code}` };
}

// The document, or null when the text is not one this reader understands (a half-written read,
// another version, an error message). A document that carries an `error` is still a document:
// the plugin falls back to its last copy and reports why.
export function parseQueue(text) {
  if (!text || !text.trim()) return null;
  let d;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || d.version !== JSON_VERSION || !Array.isArray(d.prs)) return null;
  return { ...d, merged: Array.isArray(d.merged) ? d.merged : [], sessions: Array.isArray(d.sessions) ? d.sessions : [] };
}

// Theme colour for each state, by the names the plugin uses (`state.kind`).
export const KIND_COLOR = { ready: "done", ci: "working", merging: "accent", queued: "dim", no_ci: "dim", draft: "dim", conflict: "blocked", failed: "blocked", behind: "blocked", blocked: "blocked" };
export const colorOf = (kind) => KIND_COLOR[kind] ?? "dim";

// 45 -> "45s", 319 -> "5m", 3725 -> "1h02m".
export function duration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}

// "hace 12 s", "hace 5 min", "hace 2 h", "hace 3 d".
export function ago(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return `hace ${Math.floor(s / 86400)} d`;
}

// Seconds since the document was read, so a number shown a while after the read keeps counting.
export const sinceRead = (fetchedMs, nowMs) => Math.max(0, Math.round((nowMs - fetchedMs) / 1000));

// A PR running CI: how far along it is, counted from the time of the read plus what has passed
// since. `typical` comes from the plugin (~20 min for this repo); past it the bar stays full.
export function progress(pr, extraSec = 0) {
  const typical = Number(pr.typical_seconds) || 0;
  const elapsed = (Number(pr.elapsed_seconds) || 0) + Math.max(0, extraSec);
  const percent = typical > 0 ? Math.min(100, Math.round((elapsed / typical) * 100)) : 0;
  return { elapsed, typical, percent, over: typical > 0 && elapsed > typical, text: typical > 0 ? `${duration(elapsed)}/${duration(typical)}` : duration(elapsed) };
}

// The line under a PR's title: what is going on, in words.
export function whatsHappening(pr, extraSec = 0) {
  const kind = pr.state?.kind;
  if (kind === "ci") { const p = progress(pr, extraSec); return `${pr.ci?.running?.name ?? "CI"} · ${p.text}`; }
  if (kind === "failed") { const f = pr.ci?.failed; return f ? `${f.name} falló${f.duration_seconds ? ` tras ${duration(f.duration_seconds)}` : ""}` : "El CI falló"; }
  if (kind === "conflict") return `Choca con ${pr.base}: hay que resolverlo, el CI no corre`;
  if (kind === "behind") return `${pr.base} avanzó: hay que actualizar la rama`;
  if (kind === "merging") return "Fusión automática armada";
  if (kind === "ready") return pr.auto_merge ? "Todo verde · fusión automática" : "Todo verde, se puede fusionar";
  return String(pr.detail ?? "").replace(/^[█░\s]+/, "");
}

// Where a click on the state's details should go: the failed job, else the running one, else the PR.
export function jobUrl(pr) {
  return pr.ci?.failed?.url || pr.ci?.checks?.find((c) => c.status === "IN_PROGRESS" && c.url)?.url || pr.url || null;
}

// What the tab bar shows next to the button: how many PRs have a problem, else how many wait.
export function badgeOf(data) {
  if (!data) return null;
  const c = data.counts ?? {};
  if (c.problems > 0) return { n: c.problems, problem: true };
  return c.open > 0 ? { n: c.open, problem: false } : null;
}

// Summary line above the list.
export function summaryOf(data) {
  const c = data?.counts ?? {};
  const parts = [`${c.open ?? 0} abiertos`];
  if (c.ci) parts.push(`${c.ci} en CI`);
  if (c.queued) parts.push(`${c.queued} en cola`);
  if (c.ready) parts.push(`${c.ready} listos`);
  if (c.merging) parts.push(`${c.merging} fusionándose`);
  if (c.problems) parts.push(`${c.problems} con problemas`);
  return parts.join(" · ");
}
