// Builds mods/tabs-pending/main.js from a copy of Herdr's own tab bar (mods/sheet-tabs): the same
// bar, plus a "Pending" button beside Files and Changes with a count of what is waiting, and the
// engine that reads the agents and the herdr-pending inbox. Herdr's file is never shipped here:
// the installer clones the one installed on this machine and patches the clone.
//
// Every patch names its anchor. If a Herdr update moves one, this fails with that name and
// touches nothing, instead of writing a tab bar that half works.

const edits = [
  ["imports", 'import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH,',
    'import { nextCommand } from "herdr";\nimport { Engine } from "./engine.js";\nimport { readState, loadConfig } from "./state.js";\n', "before"],

  ["init", '    this.pressed = null;\n    this.scroll = ScrollHandle.new();\n',
`    // Pending: the engine runs here because this bar is always on screen, so cards are found and
    // counted before the panel is ever opened.
    this.engine = new Engine();
    const engineConfig = (cx) => cx.spawn(async (cx) => { this.engine.config = await loadConfig(); this.engine._backend = undefined; this.engine._codex = undefined; cx.notify(); });
    engineConfig(cx);
    cx.timer.every(30000, engineConfig);
    cx.timer.every(1000, (cx) => this.engine.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "toggle" || c === "open") this.togglePending(c === "open", cx);
        else if (c === "recheck") this.engine.recheck();
        cx.notify();
      }
    });
`, "after"],

  ["method", '  showPanel(value, cx) {\n',
`  togglePending(forceOpen, cx) {
    const space = spaces().find(p => p.active), root = layout();
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    const on = panel && !panel.hidden && body?.active === "pending";
    this.choosePanel(space, on && !forceOpen ? null : "pending", cx);
  }

`, "before"],

  ["tick on render", '  render(cx) {\n    const t = theme();\n', '    this.engine?.tick(cx);\n', "after"],

  ["enabled", 'const enabled = shared("workspace.panels") ?? ["files", "changes"];',
    'const enabled = [...(shared("workspace.panels") ?? ["files", "changes"]), "pending"];', "replace"],

  ["label widths", '(enabled.includes("changes") ? 86 : 0);', '(enabled.includes("changes") ? 86 : 0) + 96;', "replace"],

  ["icon widths", 'panel === "files" || panel === "changes"', 'panel === "files" || panel === "changes" || panel === "pending"', "replace"],

  ["panel button signature", 'const panelButton = (id, label, icon) => {', 'const panelButton = (id, label, icon, badge) => {', "replace"],

  ["panel button badge", '.child(svg(icon).size(14)).when(panelLabels, el => el.child(label));',
    '.child(svg(icon).size(14)).when(panelLabels, el => el.child(label)).when(Boolean(badge), el => el.child(badge));', "replace"],

  ["badge", '    const panelButton = (id, label, icon, badge) => {',
`    // Waiting items: a count for the shown space, and a dim one when other spaces have some too.
    const waiting = readState().asks.filter(a => a.state === "pending" && !a.notice);
    const here = waiting.filter(a => a.space === space?.id).length, elsewhere = waiting.length - here;
    const pendingBadge = waiting.length ? h_flex().gap(3).items_center()
      .when(here > 0, el => el.child(div().h(16).min_w(16).px(5).rounded(8).flex().items_center().justify_center().text_size(10.5).font_semibold().bg(t.blocked).text_color(t.background).child(String(here))))
      .when(elsewhere > 0, el => el.child(div().text_size(10.5).text_color(t.dim).child(here ? \`+\${elsewhere}\` : \`\${elsewhere} elsewhere\`))) : null;
`, "before"],

  ["button", '.when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))',
    '\n        .when(panelIcons, el => el.child(panelButton("pending", this.engine?.config?.label ?? "Pending", "mods/tabs-pending/pending.svg", pendingBadge)))', "after"],
];

export const ANCHORS = edits.map((e) => e[0]);

// Herdr's own caption icons live in mods/tabs; the clone only changes its folder name.
export function patchSheetTabs(src) {
  let out = src;
  for (const [name, anchor, text, how] of edits) {
    const at = out.indexOf(anchor);
    if (at < 0) throw new Error(`the tab bar changed: could not find "${name}" in mods/sheet-tabs/main.js`);
    if (out.indexOf(anchor, at + 1) >= 0 && how !== "replace") throw new Error(`the tab bar changed: "${name}" now matches twice`);
    if (how === "replace") out = out.replace(anchor, () => text);
    else if (how === "before") out = out.slice(0, at) + text + out.slice(at);
    else out = out.slice(0, at + anchor.length) + text + out.slice(at + anchor.length);
  }
  return out.replaceAll("mods/sheet-tabs/", "mods/tabs-pending/");
}
