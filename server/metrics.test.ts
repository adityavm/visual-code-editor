import assert from "node:assert/strict";
import test from "node:test";
import { type Metric, summarise } from "./metrics.ts";

test("summarise splits cold calls and failures", () => {
  const m = (ms: number, first = false, ok = true): Metric => ({ at: "", event: "/api/def", first, mr: "1", ms, ok });
  const out = summarise([m(9000, true), m(10), m(30), m(20), m(5, false, false)]).split("\n");
  assert.match(out[1], /^\/api\/def\s+3\s+1\s+20ms\s+30ms\s+30ms$/);
  assert.match(out[2], /^\/api\/def \(cold\)\s+1\s+0\s+9000ms/);
});
