import assert from "node:assert/strict";
import { test } from "node:test";
import { fullRows } from "../shared/diff.ts";
import { highlight, tokenize } from "./highlight.ts";

test("tokenize splits multi-line spans per line", () => {
  const [a, b, c] = tokenize(".ts", ["const x = 1; /* one", "two */ class Foo {}", "`a${x}`"]);
  assert.deepEqual(a, [
    [0, 5, 3],
    [6, 1, 2],
    [10, 1, 4],
    [13, 6, 1],
  ]);
  assert.deepEqual(b, [
    [0, 6, 1],
    [7, 5, 3],
    [13, 3, 11],
  ]);
  assert.ok(c.some(([, , type]) => type === 6));
});

test("highlight tokenizes removed rows as the old file", () => {
  const fr = highlight("a.ts", fullRows("@@ -1,2 +1,2 @@\n /*\n-old */ let y;\n+new */ let y;", "/*\nnew */ let y;\n"));
  assert.deepEqual(fr.rows.map((r) => r.k?.[0]), [
    [0, 2, 1],
    [0, 6, 1],
    [0, 6, 1],
  ]);
  assert.equal(highlight("a.md", fullRows("", "# hi\n")).rows[0].k, undefined);
});

test("functionBodies finds block bodies between brace rows, skipping removed rows", () => {
  const src = "function f() {\n  const g = () => {\n    return 1;\n  };\n  return g;\n}\nconst h = () => 2;\n";
  const fr = fullRows("@@ -1,2 +1,2 @@\n function f() {\n-  old();\n+  const g = () => {\n", src);
  assert.deepEqual(highlight("a.ts", fr).fns, [
    [1, 5],
    [3, 3],
  ]);
  assert.equal(highlight("a.md", fullRows("", "x\n")).fns, undefined);
});
