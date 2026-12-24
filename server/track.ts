import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Old start, old count, new start, new count, as in a unified diff header. */
export type Hunk = [number, number, number, number];

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;

export function parseHunks(diff: string): Hunk[] {
  return [...diff.matchAll(HUNK)].map((m) => [Number(m[1]), Number(m[2] ?? 1), Number(m[3]), Number(m[4] ?? 1)]);
}

export function hunks(before: string, after: string): Hunk[] {
  const dir = mkdtempSync(path.join(os.tmpdir(), "code-canvas-"));
  try {
    const [a, b] = [path.join(dir, "a"), path.join(dir, "b")];
    writeFileSync(a, before);
    writeFileSync(b, after);
    return parseHunks(spawnSync("git", ["diff", "--no-index", "-U0", a, b], { encoding: "utf8" }).stdout);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/**
 * Moves a line through edits like a vim mark. A changed line keeps its mark; a line whose hunk shrank past it is deleted,
 * and lands on the hunk's last surviving line (or the line after a pure deletion).
 */
export function remap(line: number, hs: Hunk[]): { deleted: boolean; line: number } {
  let offset = 0;
  for (const [a, b, c, d] of hs) {
    if (b === 0) {
      if (line <= a) break;
      offset += d;
      continue;
    }
    if (line < a) break;
    if (line < a + b) {
      const i = line - a;
      if (i < d) return { deleted: false, line: c + i };
      return { deleted: true, line: Math.max(1, d === 0 ? c + 1 : c + d - 1) };
    }
    offset += d - b;
  }
  return { deleted: false, line: line + offset };
}
