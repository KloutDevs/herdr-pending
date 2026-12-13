#!/usr/bin/env node
// Installs the Pending and Merge queue panels into the Herdr desktop app: three mods, a `pending`
// layout cloned from the one you are using (with both panels and their buttons in the tab bar), and
// the keys cmd-shift-i (Pending) and cmd-shift-m (Merge queue).
// Idempotent; --uninstall reverses it. Your own layout is never edited.
//   node install.mjs [--layout <source>] [--as pending] [--no-switch] [--uninstall]
//
// Derived from the installer of herdr-agent-ask (MIT, sachin-philip), see NOTICE.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { patchSheetTabs } from "./patch-sheet-tabs.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app");
const PANEL = "pending-panel", TABS = "tabs-pending", QUEUE = "mergequeue-panel";
const MODS = [PANEL, QUEUE, TABS];
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const AS = opt("--as", "pending");
const KEYS = { "cmd-shift-i": `${TABS}.toggle`, "cmd-shift-m": `${TABS}.queue` };

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
const app = (...a) => { try { return execFileSync("herdr-app", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { return e.stdout || e.stderr || String(e); } };
const run = (cmd, params) => { const out = app("do", cmd, ...Object.entries(params).flatMap(([k, v]) => [`--${k}`, String(v)])); if (out.includes('"error"')) throw new Error(`${cmd}: ${out.trim()}`); return out; };
const find = (node, pred) => { if (!node) return null; if (pred(node)) return node; for (const c of node.children ?? []) { const f = find(c, pred); if (f) return f; } return null; };
// Our folders carry state.js and pending-source.js; nothing of Herdr's or anyone else's does.
const ours = (dir) => (fs.existsSync(path.join(dir, "state.js")) && fs.existsSync(path.join(dir, "pending-source.js"))) || fs.existsSync(path.join(dir, "mergequeue-source.js"));

if (!fs.existsSync(HOME)) { console.error(`No Herdr app home at ${HOME}. Open the Herdr app once first.`); process.exit(1); }
const shared = readJson(path.join(HOME, "shared.json"), {});
const layoutFile = path.join(HOME, "layouts", `${AS}.json`);
const keysFile = path.join(HOME, "keys.json");

if (flag("--uninstall")) {
  const existing = readJson(layoutFile, null);
  const back = existing?.cloned_from?.name ?? "main";
  if (shared.layout === AS) run("layout.switch", { name: back });
  if (existing) fs.rmSync(layoutFile);
  for (const m of MODS) { const d = path.join(HOME, "mods", m); if (fs.existsSync(d) && ours(d)) fs.rmSync(d, { recursive: true }); }
  const keys = readJson(keysFile, {});
  delete keys[`layout:${AS}`];
  writeJson(keysFile, keys);
  console.log(`Removed the ${AS} layout, the Pending mods and their keys. Shown layout: ${back}.`);
  process.exit(0);
}

// The layout to clone, and the tab bar it uses. Only Herdr's own tab bar (sheet-tabs) is patched.
let source = opt("--layout", null);
let layout = readJson(layoutFile, null);
source ??= layout?.cloned_from?.name ?? (shared.layout && shared.layout !== AS ? shared.layout : "main");
const sourceLayout = layout ?? readJson(path.join(HOME, "layouts", `${source}.json`), null);
if (!sourceLayout) { console.error(`No layout named ${source}.`); process.exit(1); }
const tabsBlock = find(sourceLayout, (n) => n.type === "block" && ["sheet-tabs", TABS].includes(n.content?.mod));
const sheet = path.join(HOME, "mods", "sheet-tabs");
if (!tabsBlock) { console.error(`Layout ${source} has no tab bar block using mods/sheet-tabs. This installer patches Herdr's own tab bar only.`); process.exit(1); }
if (!fs.existsSync(path.join(sheet, "main.js"))) { console.error(`mods/sheet-tabs is missing from ${HOME}.`); process.exit(1); }

// 1. Mods. Only ever replace folders that are ours.
let patched;
try { patched = patchSheetTabs(fs.readFileSync(path.join(sheet, "main.js"), "utf8")); }
catch (e) { console.error(`${e.message}. Nothing was installed.`); process.exit(1); }
for (const m of MODS) {
  const dst = path.join(HOME, "mods", m);
  if (fs.existsSync(dst) && !ours(dst)) { console.error(`mods/${m} exists and is not Pending. Move it aside first.`); process.exit(1); }
}
for (const m of MODS) {
  const src = path.join(here, "mods", m), dst = path.join(HOME, "mods", m);
  fs.rmSync(dst, { recursive: true, force: true });
  if (m === TABS) fs.cpSync(sheet, dst, { recursive: true });   // Herdr's tab bar: sidebar.js, its icons
  fs.cpSync(src, dst, { recursive: true, filter: (p) => !/gpui-kit\.d\.ts$|jsconfig\.json$/.test(p) });
}
fs.writeFileSync(path.join(HOME, "mods", TABS, "main.js"), patched);
console.log(`Copied mods: ${MODS.join(", ")} (the tab bar is a patched copy of mods/sheet-tabs)`);

// 2. Layout: clone the source unless our clone is already there, then point it at our mods.
if (!layout) {
  layout = JSON.parse(JSON.stringify(sourceLayout));
  layout.cloned_from = { name: source, version: readJson(path.join(HOME, "installed.json"), {}).version ?? "unknown" };
  console.log(`Cloned layout ${source} as ${AS}`);
}
find(layout, (n) => n.type === "block" && ["sheet-tabs", TABS].includes(n.content?.mod)).content.mod = TABS;
const body = find(layout, (n) => n.id === "panel-body" && n.type === "stack");
const panel = find(layout, (n) => n.id === "panel");
if (!body || !panel) { console.error("This layout has no right-hand panel stack (ids panel / panel-body); Pending needs one."); process.exit(1); }
if (!body.children.some((c) => c.id === "pending")) body.children.push({ id: "pending", type: "block", content: { mod: PANEL } });
if (!body.children.some((c) => c.id === "mergequeue")) body.children.push({ id: "mergequeue", type: "block", content: { mod: QUEUE } });
writeJson(layoutFile, layout);
console.log(`Patched layouts/${AS}.json: tab bar uses ${TABS}, panel stack has pending and mergequeue (width ${panel.size?.px ?? "?"}px, same as Files and Changes)`);

// 3. Keys: our section, carrying the source layout's keys along.
const keys = readJson(keysFile, {});
fs.copyFileSync(keysFile, `${keysFile}.before-pending-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}`);
const section = { ...(keys[`layout:${source}`] ?? {}), ...(keys[`layout:${AS}`] ?? {}) };
for (const [key, action] of Object.entries(KEYS)) {
  const taken = Object.entries(keys.global ?? {}).concat(Object.entries(section)).find(([k, v]) => k === key && v !== action);
  if (taken) console.warn(`Not binding ${key}: it already runs ${taken[1]}. Add "${key}": "${action}" under "layout:${AS}" yourself.`);
  else section[key] = action;
}
keys[`layout:${AS}`] = section;
writeJson(keysFile, keys);
console.log(`Keys: layout:${AS} → ${JSON.stringify(section)}`);

// 4. Check the mods, then show the layout.
let bad = false;
for (const m of MODS) {
  const out = app("check", path.join(HOME, "mods", m));
  const ok = !/error/i.test(out) || /"errors":\s*\[\]/.test(out);
  console.log(`check ${m}: ${ok ? "ok" : out.trim()}`);
  bad ||= !ok;
}
if (bad) process.exit(1);
if (!flag("--no-switch")) { try { run("layout.switch", { name: AS }); console.log(`Switched to layout ${AS}`); } catch (e) { console.warn(`Could not switch layouts (is the window open?): ${e.message}`); } }
const status = (() => { try { return JSON.parse(app("status")); } catch { return null; } })();
if (status) console.log(`Status: layout=${status.layout} errors=${JSON.stringify(status.errors)}`);
console.log(`Done. Click Pending or Merge queue in the tab bar, or press ${Object.keys(KEYS).join(" / ")} (ctrl-shift-l switches layouts).`);
