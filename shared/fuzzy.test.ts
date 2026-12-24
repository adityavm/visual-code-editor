import assert from "node:assert/strict";
import test from "node:test";
import { fuzzy, rank } from "./fuzzy.ts";

const paths = ["packages/planner/planner.service.ts", "services/lending/replay.engine.service.ts", "services/plan/rollover.ts", "README.md"];

test("ranks file-name matches first", () => {
  assert.equal(rank("planser", paths)[0].path, "packages/planner/planner.service.ts");
  assert.equal(rank("readme", paths)[0].path, "README.md");
});

test("rejects missing letters and keeps order", () => {
  assert.equal(fuzzy("xyz", paths[0]), null);
  assert.equal(fuzzy("sp", "ps"), null);
});
