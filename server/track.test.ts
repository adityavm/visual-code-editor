import assert from "node:assert/strict";
import test from "node:test";
import { hunks, remap } from "./track.ts";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
const text = (ls: string[]) => `${ls.join("\n")}\n`;

test("marks follow inserts, edits and deletes", () => {
  const before = lines(10);
  const after = [...before];
  after.splice(1, 0, "new a", "new b"); // two lines above line 2
  after[4] = "line 3 edited"; // old line 3, now at 5
  after.splice(7, 2); // drops old lines 6-7
  const hs = hunks(text(before), text(after));
  assert.deepEqual(remap(1, hs), { deleted: false, line: 1 });
  assert.deepEqual(remap(2, hs), { deleted: false, line: 4 });
  assert.deepEqual(remap(3, hs), { deleted: false, line: 5 });
  assert.equal(remap(6, hs).deleted, true);
  assert.equal(remap(7, hs).deleted, true);
  assert.deepEqual(remap(8, hs), { deleted: false, line: 8 });
  assert.deepEqual(remap(10, hs), { deleted: false, line: 10 });
});

test("no change keeps lines", () => {
  assert.deepEqual(remap(5, hunks(text(lines(6)), text(lines(6)))), { deleted: false, line: 5 });
});
