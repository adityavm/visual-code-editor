import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { minimised, sh } from "./gitlab.ts";
import { HttpError } from "./http.ts";

export type Changed = { added: number; path: string; removed: number; skip: "binary" | "generated" | null };
export type Changes = { base: string; files: Changed[]; sha: string };

const BASE = /^(HEAD|[0-9a-f]{40})$/;
const BRANCHES = ["master", "main", "origin/master", "origin/main"];

const git = (root: string, args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** `git diff --numstat -z` without renames: "added\tremoved\tpath\0"; binary files count "-". */
export function parseNumstat(out: string): { added: number; binary: boolean; path: string; removed: number }[] {
  return out
    .split("\0")
    .filter(Boolean)
    .map((rec) => {
      const [a, r, ...p] = rec.split("\t");
      return { added: Number(a) || 0, binary: a === "-", path: p.join("\t"), removed: Number(r) || 0 };
    });
}

/** Working tree against `base`; untracked files diff as all added, ignored ones not at all. */
export function diffOf(root: string, rel: string, base: string): string {
  if (!BASE.test(base)) throw new HttpError(400, "Bad base");
  if (git(root, ["ls-files", "--error-unmatch", "--", rel]).status === 0 || git(root, ["cat-file", "-e", `${base}:${rel}`]).status === 0)
    return git(root, ["diff", "--no-color", "--no-ext-diff", base, "--", rel]).stdout;
  if (git(root, ["ls-files", "-o", "--exclude-standard", "--", rel]).stdout.trim()) return git(root, ["diff", "--no-color", "--no-index", "--", "/dev/null", rel]).stdout;
  return "";
}

/** Everything that differs from where the branch left master: commits, edits and untracked files. */
export async function changes(root: string): Promise<Changes> {
  const base = BRANCHES.find((b) => git(root, ["rev-parse", "--verify", "--quiet", `${b}^{commit}`]).status === 0);
  if (!base) throw new HttpError(404, "No master or main branch");
  const sha = (await sh("git", ["merge-base", "HEAD", base], root)).trim();
  const tracked = parseNumstat(await sh("git", ["diff", "--numstat", "-z", "--no-renames", sha], root));
  const untracked = (await sh("git", ["ls-files", "-o", "--exclude-standard", "-z"], root)).split("\0").filter(Boolean);
  const fresh = await Promise.all(
    untracked.map(async (p) => {
      const text = await readFile(path.join(root, p), "utf8").catch(() => "");
      return { added: text.split("\n").length - (text.endsWith("\n") ? 1 : 0), binary: false, path: p, removed: 0 };
    }),
  );
  const all = [...tracked, ...fresh];
  const attrs = all.length ? await minimised(root, null, all.map((f) => f.path)) : new Map();
  const files = all.map(({ added, binary, path: p, removed }) => ({ added, path: p, removed, skip: binary ? "binary" : (attrs.get(p) ?? null) }) as Changed);
  return { base, files, sha };
}
