/** Syntax token: column, length and a ts.ClassificationType number. */
export type Tok = [number, number, number];

/** ts.ClassificationType values for names: identifiers, types, params, JSX. */
export const NAMES = new Set([2, 11, 12, 13, 14, 15, 16, 17, 19, 20, 21, 22]);

/** n/o = new/old line number; t = diff marker; k = syntax tokens. */
export type Row = { k?: Tok[]; n?: number; o?: number; s: string; t: " " | "+" | "-" };

/** Inclusive row-index range that is shown. */
export type Win = [number, number];

/** fns: row ranges of function bodies, between the opening and closing brace rows. */
export type FileRows = { fns?: Win[]; rows: Row[]; windows: Win[] };

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Every row of the head file with the diff merged in, plus one window per hunk. Null head (deleted file) yields hunk rows only. */
export function fullRows(diff: string, head: string | null): FileRows {
  const rows: Row[] = [];
  const windows: Win[] = [];
  const lines = head === null ? [] : head.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let n = 1;
  let delta = 0;
  const fill = (until: number) => {
    for (; n < until && n <= lines.length; n++) rows.push({ n, o: n + delta, s: lines[n - 1], t: " " });
  };
  let o = 0;
  let start = -1;
  const close = () => {
    if (start === -1) return;
    windows.push([start, rows.length - 1]);
    delta = o - n;
    start = -1;
  };
  for (const line of diff.split("\n")) {
    const h = HUNK.exec(line);
    if (h) {
      close();
      /* A zero count means the start number is the line before the hunk. */
      o = Number(h[1]) + (h[2] === "0" ? 1 : 0);
      if (head !== null) fill(Number(h[3]) + (h[4] === "0" ? 1 : 0));
      n = Number(h[3]) + (h[4] === "0" ? 1 : 0);
      start = rows.length;
    } else if (start === -1 || line.startsWith("\\")) {
      continue;
    } else if (line[0] === "+") {
      rows.push({ n: n++, s: line.slice(1), t: "+" });
    } else if (line[0] === "-") {
      rows.push({ o: o++, s: line.slice(1), t: "-" });
    } else if (line[0] === " ") {
      rows.push({ n: n++, o: o++, s: line.slice(1), t: " " });
    }
  }
  close();
  if (head !== null) fill(Infinity);
  return { rows, windows };
}

export function merge(wins: Win[]): Win[] {
  const out: Win[] = [];
  for (const w of [...wins].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && w[0] <= last[1] + 1) last[1] = Math.max(last[1], w[1]);
    else out.push([w[0], w[1]]);
  }
  return out;
}

export type Gap = { from: number; g: number; to: number };

/** Hidden row ranges; gap g sits between windows g-1 and g. */
export function gaps(wins: Win[], total: number): Gap[] {
  const out: Gap[] = [];
  for (let g = 0; g <= wins.length; g++) {
    const from = g === 0 ? 0 : wins[g - 1][1] + 1;
    const to = g === wins.length ? total - 1 : wins[g][0] - 1;
    if (from <= to) out.push({ from, g, to });
  }
  return out;
}

/** Shows more of gap g: "down" grows the window above, "up" the window below. */
export function reveal(wins: Win[], g: number, how: "all" | "down" | "up", total: number, by = 20): Win[] {
  const w = wins.map(([a, b]): Win => [a, b]);
  if (w.length === 0) return [[0, total - 1]];
  const above = w[g - 1];
  const below = w[g];
  if (how === "all") {
    if (above) above[1] = below ? below[0] - 1 : total - 1;
    else below[0] = 0;
  }
  if (how === "down" && above) above[1] = Math.min(below ? below[0] - 1 : total - 1, above[1] + by);
  if (how === "up" && below) below[0] = Math.max(above ? above[1] + 1 : 0, below[0] - by);
  return merge(w);
}

/** Window over head lines [line, endLine], capped so huge declarations open short. */
export function windowFor(rows: Row[], line: number, endLine: number, cap = 60): Win {
  const s = rows.findIndex((r) => r.n === line);
  if (s === -1) return [0, Math.min(rows.length, cap) - 1];
  const e = rows.findLastIndex((r) => r.n !== undefined && r.n <= endLine);
  return [s, Math.min(Math.max(s, e), s + cap - 1)];
}

/** Per row, the last row of the block indented under it, or -1. Closing brackets stay outside the fold. */
export function foldEnds(rows: Row[]): number[] {
  const ends = rows.map(() => -1);
  const stack: [number, number][] = [];
  let prev = -1;
  const close = (ind: number) => {
    while (stack.length && stack[stack.length - 1][0] >= ind) {
      const j = (stack.pop() as [number, number])[1];
      if (prev > j) ends[j] = prev;
    }
  };
  rows.forEach((r, i) => {
    if (!r.s.trim()) return;
    const ind = r.s.length - r.s.trimStart().length;
    close(ind);
    stack.push([ind, i]);
    prev = i;
  });
  close(-1);
  return ends;
}

/** Folds or unfolds every body in fns whose opening row is shown; outer bodies go first so nested ones follow. */
export function foldBodies(wins: Win[], fns: Win[], fold: boolean): Win[] {
  const shown = (i: number) => wins.some(([a, b]) => a <= i && i <= b);
  for (const [a, b] of [...fns].sort((x, y) => x[0] - y[0]))
    if (shown(a - 1)) wins = fold ? hide(wins, a, b) : merge([...wins, [a, b]]);
  return wins;
}

export function hide(wins: Win[], from: number, to: number): Win[] {
  return wins.flatMap(([a, b]): Win[] => {
    if (b < from || a > to) return [[a, b]];
    return [...(a < from ? [[a, from - 1] as Win] : []), ...(b > to ? [[to + 1, b] as Win] : [])];
  });
}
