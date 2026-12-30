import assert from "node:assert/strict";
import { test } from "node:test";
import { foldBodies, foldEnds, fullRows, gaps, hide, reveal, type Win, windowFor } from "./diff.ts";

const head = Array.from({ length: 30 }, (_, i) => `L${i + 1}`).join("\n") + "\n";
/* Old file had an extra "X" after L4 and "L20" read "old20". */
const diff = [
  "@@ -3,4 +3,3 @@ fn",
  " L3",
  " L4",
  "-X",
  " L5",
  "@@ -18,5 +17,5 @@",
  " L17",
  " L18",
  " L19",
  "-old20",
  "+L20",
  " L21",
  "\\ No newline at end of file",
].join("\n");

test("fullRows merges hunks into the head file", () => {
  const { rows, windows } = fullRows(diff, head);
  assert.equal(rows.length, 32);
  assert.deepEqual(windows, [
    [2, 5],
    [17, 22],
  ]);
  assert.deepEqual(rows[1], { n: 2, o: 2, s: "L2", t: " " });
  assert.deepEqual(rows[4], { o: 5, s: "X", t: "-" });
  assert.deepEqual(rows[10], { n: 10, o: 11, s: "L10", t: " " });
  assert.deepEqual(rows[20], { o: 21, s: "old20", t: "-" });
  assert.deepEqual(rows[21], { n: 20, s: "L20", t: "+" });
  assert.deepEqual(rows.at(-1), { n: 30, o: 31, s: "L30", t: " " });
});

test("fullRows handles zero-count hunks", () => {
  assert.deepEqual(fullRows("@@ -0,0 +1,2 @@\n+a\n+b", null).rows, [
    { n: 1, s: "a", t: "+" },
    { n: 2, s: "b", t: "+" },
  ]);
  const { rows } = fullRows("@@ -2,1 +1,0 @@\n-gone", "keep\nlast\n");
  assert.deepEqual(rows, [
    { n: 1, o: 1, s: "keep", t: " " },
    { o: 2, s: "gone", t: "-" },
    { n: 2, o: 3, s: "last", t: " " },
  ]);
});

test("reveal grows windows and merges them", () => {
  const { rows, windows } = fullRows(diff, head);
  assert.deepEqual(gaps(windows, rows.length), [
    { from: 0, g: 0, to: 1 },
    { from: 6, g: 1, to: 16 },
    { from: 23, g: 2, to: 31 },
  ]);
  assert.deepEqual(reveal(windows, 1, "down", rows.length, 5), [
    [2, 10],
    [17, 22],
  ]);
  assert.deepEqual(reveal(windows, 1, "up", rows.length, 20), [[2, 22]]);
  assert.deepEqual(reveal(windows, 0, "all", rows.length), [
    [0, 5],
    [17, 22],
  ]);
  assert.deepEqual(reveal(windows, 2, "all", rows.length), [
    [2, 5],
    [17, 31],
  ]);
});

test("windowFor covers a head line range", () => {
  const { rows } = fullRows(diff, head);
  assert.deepEqual(windowFor(rows, 19, 21), [19, 22]);
  assert.deepEqual(windowFor(rows, 1, 30, 10), [0, 9]);
});

test("foldEnds folds indented blocks and keeps closers", () => {
  const src = ["function a() {", "  if (x) {", "    y();", "", "  }", "}", "z();"];
  const ends = foldEnds(src.map((s) => ({ s, t: " " as const })));
  assert.deepEqual(ends, [4, 2, -1, -1, -1, -1, -1]);
});

test("hide splits windows around a fold", () => {
  assert.deepEqual(hide([[0, 9]], 2, 4), [[0, 1], [5, 9]]);
  assert.deepEqual(hide([[0, 3], [6, 9]], 2, 7), [[0, 1], [8, 9]]);
});

test("foldBodies folds and unfolds bodies whose opening row is shown", () => {
  const fns: Win[] = [
    [1, 8],
    [3, 5],
    [12, 14],
  ];
  const folded = foldBodies([[0, 15]], fns, true);
  assert.deepEqual(folded, [
    [0, 0],
    [9, 11],
    [15, 15],
  ]);
  assert.deepEqual(foldBodies(folded, fns, false), [[0, 15]]);
  assert.deepEqual(foldBodies([[20, 30]], fns, true), [[20, 30]]);
});
