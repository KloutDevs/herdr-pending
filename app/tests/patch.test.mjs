// The tab bar is Herdr's own, patched at install time. This runs the patch against the copy of
// mods/sheet-tabs installed on this machine (skipped when there is none), so a Herdr update
// that moves an anchor shows up here and not as a tab bar that half works.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { patchSheetTabs, ANCHORS } from "../patch-sheet-tabs.mjs";

const file = path.join(process.env.HERDR_APP_HOME || path.join(os.homedir(), ".config", "herdr-app"), "mods", "sheet-tabs", "main.js");
const have = fs.existsSync(file);

test("patchSheetTabs applies every patch to the installed tab bar", { skip: !have && "no mods/sheet-tabs here" }, () => {
  const out = patchSheetTabs(fs.readFileSync(file, "utf8"));
  assert.match(out, /new Engine\(\)/);
  assert.match(out, /panelButton\("pending"/);
  assert.match(out, /panelButton\("mergequeue"/);
  assert.match(out, /new MergeQueue\(\)/);
  assert.match(out, /"mods\/tabs-pending\/foot-left\.svg"|mods\/tabs-pending\/foot-/);
  assert.doesNotMatch(out, /mods\/sheet-tabs\//);
  // The result must be valid JavaScript: imports are resolved by Herdr, so only the syntax is checked.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "patched-"));
  fs.writeFileSync(path.join(tmp, "main.mjs"), out);
  execFileSync(process.execPath, ["--check", path.join(tmp, "main.mjs")]);
  fs.rmSync(tmp, { recursive: true });
});

test("patchSheetTabs names the anchor it cannot find and writes nothing", () => {
  assert.throws(() => patchSheetTabs("export default class Tabs {}"), /could not find "imports"/);
  assert.ok(ANCHORS.length >= 8);
});
