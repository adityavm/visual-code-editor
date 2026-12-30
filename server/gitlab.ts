import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Mr, MrFile, NewComment, Note, Thread } from "../shared/api.ts";
import { type FileRows, fullRows } from "../shared/diff.ts";
import { highlight } from "./highlight.ts";

export function sh(cmd: string, args: string[], cwd: string, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => err.push(d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else reject(new Error(`${cmd} ${args[0]} ${args[1] ?? ""} failed: ${Buffer.concat(err).toString().trim()}`));
    });
    p.stdin.end(input);
  });
}

type GlNote = {
  author: { name: string; username: string };
  body: string;
  created_at: string;
  id: number;
  position?: { new_line: number | null; new_path: string; old_line: number | null; position_type: string };
  resolvable: boolean;
  resolved?: boolean;
  system: boolean;
};
type GlDiscussion = { id: string; notes: GlNote[] };
type GlDiff = { deleted_file: boolean; diff: string; new_file: boolean; new_path: string; old_path: string; renamed_file: boolean; too_large?: boolean };
type Refs = { base_sha: string; head_sha: string; start_sha: string };
type GlMr = { author: { name: string }; diff_refs: Refs; iid: number; project_id: number; source_branch: string; target_branch: string; title: string; web_url: string };

export const STATE_DIR = path.join(os.homedir(), ".local", "state", "mr-canvas");
export const TS_LIB = path.dirname(fileURLToPath(import.meta.resolve("typescript")));
export const MAX_FILE = 2_000_000;

const toNote = (n: GlNote): Note => ({ author: n.author.name, body: n.body, createdAt: n.created_at, id: n.id, username: n.author.username });

function toThread(d: GlDiscussion): Thread[] {
  const pos = d.notes[0]?.position;
  if (!pos || pos.position_type !== "text") return [];
  const notes = d.notes.filter((n) => !n.system);
  const resolved = notes.every((n) => !n.resolvable || n.resolved);
  return [{ id: d.id, newLine: pos.new_line, notes: notes.map(toNote), oldLine: pos.old_line, path: pos.new_path, resolved }];
}

/** Null sha reads attributes from the working tree. */
export async function minimised(root: string, sha: string | null, paths: string[]): Promise<Map<string, "binary" | "generated">> {
  const out = await sh("git", ["check-attr", "-z", ...(sha ? [`--source=${sha}`] : []), "-a", "--stdin"], root, paths.join("\0"));
  const reasons = new Map<string, "binary" | "generated">();
  const f = out.split("\0");
  for (let i = 0; i + 2 < f.length; i += 3) {
    const [p, attr, value] = [f[i], f[i + 1], f[i + 2]];
    const generated = (attr === "gitlab-generated" || attr === "linguist-generated") && value !== "unset" && value !== "false";
    if (generated) reasons.set(p, "generated");
    else if (attr === "diff" && value === "unset" && !reasons.has(p)) reasons.set(p, "binary");
  }
  return reasons;
}

const count = (diff: string, sign: string) => diff.split("\n").filter((l) => l[0] === sign).length;

export type Review = {
  comment: (c: NewComment) => Promise<Note | Thread>;
  headSha: string;
  rows: (p: string) => Promise<FileRows>;
  setReviewed: (p: string, on: boolean) => Promise<void>;
  view: Mr;
};

export async function loadMr(root: string, iid: string): Promise<Review> {
  const api = async <T>(p: string): Promise<T> => JSON.parse(await sh("glab", ["api", p], root)) as T;
  const pages = async <T>(p: string): Promise<T[]> =>
    (await sh("glab", ["api", p, "--paginate", "--output", "ndjson"], root))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as T);
  const mrPath = `projects/:id/merge_requests/${iid}`;

  const mr = await api<GlMr>(mrPath);
  const refs = mr.diff_refs;
  const head = refs.head_sha;
  /* ponytail: assumes the GitLab remote is "origin"; make it a flag if a repo differs. */
  await sh("git", ["cat-file", "-e", `${head}^{commit}`], root).catch(() =>
    sh("git", ["fetch", "origin", `refs/merge-requests/${iid}/head`], root),
  );
  const [diffs, discussions, me] = await Promise.all([
    pages<GlDiff>(`${mrPath}/diffs?per_page=100`),
    pages<GlDiscussion>(`${mrPath}/discussions?per_page=100`),
    api<{ username: string }>("user"),
  ]);
  const attrs = await minimised(root, head, diffs.map((d) => d.new_path));
  const diffOf = new Map(diffs.map((d) => [d.new_path, d.diff]));
  /* Path → hash of the reviewed diff, so a new push to that file clears it. */
  const stateFile = path.join(STATE_DIR, `${mr.project_id}-${mr.iid}.json`);
  const saved = JSON.parse(await readFile(stateFile, "utf8").catch(() => "{}")) as Record<string, string>;
  const hashOf = (p: string) => createHash("sha1").update(diffOf.get(p) ?? "").digest("hex");

  async function content(p: string): Promise<string | null> {
    const abs = path.resolve(root, p);
    const inRoot = abs.startsWith(root + path.sep);
    if (!inRoot && !abs.startsWith(TS_LIB + path.sep)) throw new Error(`Path outside repo: ${p}`);
    const rel = path.relative(root, abs);
    const text =
      inRoot && !rel.split(path.sep).includes("node_modules")
        ? await sh("git", ["show", `${head}:${rel}`], root).catch(() => readFile(abs, "utf8"))
        : await readFile(abs, "utf8");
    return text.length > MAX_FILE ? null : text;
  }

  const files = await Promise.all(
    diffs.map(async (d): Promise<MrFile> => {
      const reason = d.too_large ? "too large" : d.diff.startsWith("Binary files") ? "binary" : (attrs.get(d.new_path) ?? null);
      const status = d.new_file ? "added" : d.deleted_file ? "deleted" : d.renamed_file ? "renamed" : "modified";
      const view = reason ? null : highlight(d.new_path, fullRows(d.diff, status === "deleted" ? null : await content(d.new_path)));
      return {
        added: count(d.diff, "+"),
        fns: view?.fns ?? [],
        minimised: reason,
        oldPath: d.old_path,
        path: d.new_path,
        removed: count(d.diff, "-"),
        reviewed: saved[d.new_path] === hashOf(d.new_path),
        rows: view?.rows ?? null,
        status,
        windows: view?.windows ?? [],
      };
    }),
  );

  async function rows(p: string): Promise<FileRows> {
    const file = files.find((f) => f.path === p);
    const head = file?.status === "deleted" ? null : await content(p);
    return highlight(p, fullRows(diffOf.get(p) ?? "", head));
  }

  async function setReviewed(p: string, on: boolean): Promise<void> {
    const file = files.find((f) => f.path === p);
    if (!file) throw new Error("File not in MR");
    file.reviewed = on;
    if (on) saved[p] = hashOf(p);
    else delete saved[p];
    await mkdir(STATE_DIR, { recursive: true });
    await writeFile(stateFile, JSON.stringify(saved, null, 2));
  }

  async function comment(c: NewComment): Promise<Note | Thread> {
    if ("threadId" in c) {
      if (!/^[0-9a-f]+$/.test(c.threadId)) throw new Error("Bad thread id");
      const note = await sh("glab", ["api", "-X", "POST", `${mrPath}/discussions/${c.threadId}/notes`, "--input", "-"], root, JSON.stringify({ body: c.text }));
      return toNote(JSON.parse(note) as GlNote);
    }
    const file = files.find((f) => f.path === c.path);
    if (!file) throw new Error("File not in MR");
    const position = {
      base_sha: refs.base_sha,
      head_sha: refs.head_sha,
      new_line: c.n,
      new_path: file.path,
      old_line: c.o,
      old_path: file.oldPath,
      position_type: "text",
      start_sha: refs.start_sha,
    };
    const d = await sh("glab", ["api", "-X", "POST", `${mrPath}/discussions`, "--input", "-"], root, JSON.stringify({ body: c.text, position }));
    const [thread] = toThread(JSON.parse(d) as GlDiscussion);
    if (!thread) throw new Error("GitLab did not attach the comment to a line");
    return thread;
  }

  return {
    comment,
    headSha: head,
    rows,
    setReviewed,
    view: {
      author: mr.author.name,
      files,
      iid: mr.iid,
      me: me.username,
      sourceBranch: mr.source_branch,
      targetBranch: mr.target_branch,
      threads: discussions.flatMap(toThread),
      title: mr.title,
      webUrl: mr.web_url,
    },
  };
}
