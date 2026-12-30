import ts from "typescript";
import type { FileRows, Row, Tok, Win } from "../shared/diff.ts";

const SKIP = new Set([ts.ClassificationType.operator, ts.ClassificationType.punctuation, ts.ClassificationType.text, ts.ClassificationType.whiteSpace]);

let current = { name: "", text: "" };
let seq = 0;
/* Syntactic classification only parses, so a host with no files or libs is enough. */
const ls = ts.createLanguageService({
  fileExists: () => false,
  getCompilationSettings: () => ({ allowJs: true }),
  getCurrentDirectory: () => "/",
  getDefaultLibFileName: () => "/lib.d.ts",
  getScriptFileNames: () => [],
  getScriptSnapshot: () => ts.ScriptSnapshot.fromString(current.text),
  getScriptVersion: () => current.name,
  readFile: () => undefined,
});

export function tokenize(ext: string, lines: string[]): Tok[][] {
  current = { name: `/f${++seq}${ext}`, text: lines.join("\n") };
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) starts.push(pos), (pos += l.length + 1);
  const lineAt = (p: number) => {
    let [lo, hi] = [0, lines.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const out: Tok[][] = lines.map(() => []);
  const spans = ls.getEncodedSyntacticClassifications(current.name, { length: current.text.length, start: 0 }).spans;
  for (let i = 0; i < spans.length; i += 3) {
    const [start, end, type] = [spans[i], spans[i] + spans[i + 1], spans[i + 2]];
    if (SKIP.has(type)) continue;
    /* Block comments and template strings span lines; split them per row. */
    for (let l = lineAt(start); l < lines.length && starts[l] < end; l++) {
      const s = Math.max(start, starts[l]);
      const e = Math.min(end, starts[l] + lines[l].length);
      if (e > s) out[l].push([s - starts[l], e - s, type]);
    }
  }
  return out;
}

/** Body ranges of the head file's functions, as row indices strictly between the brace rows. */
export function functionBodies(ext: string, rows: Row[]): Win[] {
  const head = rows.flatMap((r, i) => (r.t === "-" ? [] : [i]));
  if (!head.length) return [];
  const kind = { ".js": ts.ScriptKind.JS, ".jsx": ts.ScriptKind.JSX, ".tsx": ts.ScriptKind.TSX }[ext.replace(/^\.[cm]/, ".")] ?? ts.ScriptKind.TS;
  const src = ts.createSourceFile(`f${ext}`, head.map((i) => rows[i].s).join("\n"), ts.ScriptTarget.Latest, false, kind);
  const out: Win[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isFunctionLike(n) && "body" in n && n.body && ts.isBlock(n.body as ts.Node)) {
      const body = n.body as ts.Block;
      const from = head[src.getLineAndCharacterOfPosition(body.getStart(src)).line];
      const to = head[src.getLineAndCharacterOfPosition(body.end - 1).line];
      if (to - from > 1) out.push([from + 1, to - 1]);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

/** Ctx and added rows are tokenized as the new file, removed rows as the old one. */
export function highlight(path: string, fr: FileRows): FileRows {
  const ext = /\.(?:[cm]?[jt]sx?|json)$/.exec(path)?.[0];
  if (!ext) return fr;
  if (ext !== ".json") fr.fns = functionBodies(ext, fr.rows);
  for (const side of ["n", "o"] as const) {
    const rows = fr.rows.filter((r) => r[side] !== undefined);
    if (!rows.some((r) => (side === "n" ? r.t !== "-" : r.t === "-"))) continue;
    const toks = tokenize(ext, rows.map((r) => r.s));
    rows.forEach((r, i) => (side === "n" || r.t === "-") && (r.k = toks[i]));
  }
  return fr;
}
