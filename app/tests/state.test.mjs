// The two mods carry the same state.js; a drift between them breaks the shared state.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("mods/pending-panel/state.js and mods/tabs-pending/state.js are identical", () => {
  const a = fs.readFileSync(new URL("../mods/pending-panel/state.js", import.meta.url), "utf8");
  const b = fs.readFileSync(new URL("../mods/tabs-pending/state.js", import.meta.url), "utf8");
  assert.equal(a, b);
});

test("parse.js imports nothing from Herdr", () => {
  const src = fs.readFileSync(new URL("../mods/tabs-pending/parse.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "herdr"/);
});

test("mods/pending-panel/pending-source.js and mods/tabs-pending/pending-source.js are identical", () => {
  const a = fs.readFileSync(new URL("../mods/pending-panel/pending-source.js", import.meta.url), "utf8");
  const b = fs.readFileSync(new URL("../mods/tabs-pending/pending-source.js", import.meta.url), "utf8");
  assert.equal(a, b);
});

test("pending-source.js imports nothing from Herdr", () => {
  const src = fs.readFileSync(new URL("../mods/tabs-pending/pending-source.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "herdr"/);
});

test("mods/mergequeue-panel/mergequeue-source.js and mods/tabs-pending/mergequeue-source.js are identical", () => {
  const a = fs.readFileSync(new URL("../mods/mergequeue-panel/mergequeue-source.js", import.meta.url), "utf8");
  const b = fs.readFileSync(new URL("../mods/tabs-pending/mergequeue-source.js", import.meta.url), "utf8");
  assert.equal(a, b);
});

test("mergequeue-source.js imports nothing from Herdr", () => {
  const src = fs.readFileSync(new URL("../mods/tabs-pending/mergequeue-source.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from "herdr"/);
});
