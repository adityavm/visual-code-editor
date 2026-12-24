import assert from "node:assert/strict";
import test from "node:test";
import { parseNumstat } from "./worktree.ts";

test("parseNumstat reads counts, binaries and tabbed paths", () => {
  assert.deepEqual(parseNumstat("3\t1\tsrc/a.ts\0-\t-\timg.png\x002\t0\tweird\tname.ts\0"), [
    { added: 3, binary: false, path: "src/a.ts", removed: 1 },
    { added: 0, binary: true, path: "img.png", removed: 0 },
    { added: 2, binary: false, path: "weird\tname.ts", removed: 0 },
  ]);
});
