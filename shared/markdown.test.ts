import assert from "node:assert/strict";
import test from "node:test";
import { inline, parse } from "./markdown.ts";

test("links MR references but not cross-project refs or words", () => {
  assert.deepEqual(inline("see !123, and !45."), ["see ", { n: 123, t: "mr" }, ", and ", { n: 45, t: "mr" }, "."]);
  assert.deepEqual(inline("group/proj!12 wow!3 !abc"), ["group/proj!12 wow!3 !abc"]);
  assert.deepEqual(inline("(!7)"), ["(", { n: 7, t: "mr" }, ")"]);
  assert.deepEqual(inline("`!8` \\!9"), [{ s: "!8", t: "code" }, " !9"]);
});

test("parses emphasis, code and links", () => {
  assert.deepEqual(inline("**bold** *it* _it_ ~~gone~~ `x`"), [
    { c: ["bold"], t: "b" },
    " ",
    { c: ["it"], t: "i" },
    " ",
    { c: ["it"], t: "i" },
    " ",
    { c: ["gone"], t: "del" },
    " ",
    { s: "x", t: "code" },
  ]);
  assert.deepEqual(inline("snake_case_name"), ["snake_case_name"]);
  assert.deepEqual(inline("[docs](https://x.io/a) [bad](javascript:void)"), [{ c: ["docs"], href: "https://x.io/a", t: "a" }, " bad"]);
  assert.deepEqual(inline("go to https://x.io/a_(b). now"), ["go to ", { c: ["https://x.io/a_(b)"], href: "https://x.io/a_(b)", t: "a" }, ". now"]);
  assert.deepEqual(inline("(see https://x.io)"), ["(see ", { c: ["https://x.io"], href: "https://x.io", t: "a" }, ")"]);
});

test("parses blocks", () => {
  const md = ["# Title", "", "para line", "next", "", "- a", "- [x] b", "  - nested", "", "1. one", "2. two", "", "> quoted", "", "```ts", "const a = 1;", "```", "", "| h1 | h2 |", "|---|:-:|", "| a | b |", "---"].join("\n");
  assert.deepEqual(parse(md), [
    { c: ["Title"], level: 1, t: "h" },
    { c: ["para line\nnext"], t: "p" },
    {
      items: [
        { blocks: [{ c: ["a"], t: "p" }], checked: null },
        { blocks: [{ c: ["b"], t: "p" }, { items: [{ blocks: [{ c: ["nested"], t: "p" }], checked: null }], t: "ul" }], checked: true },
      ],
      t: "ul",
    },
    {
      items: [
        { blocks: [{ c: ["one"], t: "p" }], checked: null },
        { blocks: [{ c: ["two"], t: "p" }], checked: null },
      ],
      start: 1,
      t: "ol",
    },
    { c: [{ c: ["quoted"], t: "p" }], t: "quote" },
    { lang: "ts", s: "const a = 1;", t: "pre" },
    { align: ["", "center"], head: [["h1"], ["h2"]], rows: [[["a"], ["b"]]], t: "table" },
    { t: "hr" },
  ]);
});
