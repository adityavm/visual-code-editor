#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fullRows } from "../shared/diff.ts";
import { startDefinitions } from "./defs.ts";
import { MAX_FILE, sh, TS_LIB } from "./gitlab.ts";
import { highlight } from "./highlight.ts";
import { HttpError, inRoot, serve } from "./http.ts";
import { sessions } from "./sessions.ts";
import { changes, diffOf } from "./worktree.ts";

const flags = process.argv.slice(2);
if (flags.some((f) => f !== "--no-open")) {
  console.error("Usage: code-canvas [--no-open]");
  process.exit(1);
}

const root = (await sh("git", ["rev-parse", "--show-toplevel"], process.cwd())).trim();
/* One whole-repo program serves every lookup: files open one at a time, and each new root would rebuild a scoped one. */
const ts = startDefinitions(root, root, [], true);
const store = sessions(root);

/* Edit opens a tab in the Rex session this command was started from, else (or when rex is blocked) a Terminal.app window. */
const REX_APP = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex";
const rexSession = process.env.REX_SESSION;
const rex = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : existsSync(REX_APP) ? REX_APP : "rex";
const canEdit = !!rexSession || process.platform === "darwin";

const run = (cmd: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d));
    child.on("error", (e) => resolve(e.message));
    child.on("close", (code) => resolve(code === 0 ? null : err.trim() || `${path.basename(cmd)} exited ${code}`));
  });

const sq = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

async function edit(raw: unknown) {
  const { line, path: p } = raw as Record<string, unknown>;
  if (typeof p !== "string" || !inRoot(root, p) || !Number.isInteger(line)) throw new HttpError(400, "Bad request");
  if (rexSession && !(await run(rex, ["run", "--session", rexSession, "-c", root, "--label", path.basename(p), "--", "nvim", `+${line}`, "--", p]))) return {};
  if (process.platform !== "darwin") throw new HttpError(500, "Couldn't run rex");
  /* The command goes in as argv, so file names never become AppleScript. */
  const script = ["on run argv", 'tell application "Terminal"', "activate", "do script (item 1 of argv)", "end tell", "end run"].flatMap((l) => ["-e", l]);
  const err = await run("osascript", [...script, `cd ${sq(root)} && nvim +${line} -- ${sq(p)}`]);
  if (err) throw new HttpError(500, `Couldn't open Terminal: ${err}`);
  return {};
}

async function rows(p: string, base: string) {
  const abs = path.resolve(root, p);
  const local = inRoot(root, p);
  if (!local && !abs.startsWith(TS_LIB + path.sep)) throw new HttpError(400, "Path outside repo");
  const text = await readFile(abs, "utf8").catch(() => null);
  if (text && text.length > MAX_FILE) throw new HttpError(413, "File too large");
  const diff = local ? diffOf(root, path.relative(root, abs), base || "HEAD") : "";
  if (text === null && !diff) throw new HttpError(404, "File not found");
  return highlight(p, fullRows(diff, text));
}

serve({
  defs: ts,
  flags,
  label: path.basename(root),
  page: "explore.html",
  repo: ts,
  root,
  routes: ({ body, method, pathname, q }) => {
    const post = method === "POST";
    if (pathname === "/api/info") return Promise.resolve({ editor: canEdit, name: path.basename(root) });
    if (pathname === "/api/memory") return ts.memory();
    if (pathname === "/api/edit" && post) return body().then(edit);
    if (pathname === "/api/changes") return changes(root);
    if (pathname === "/api/files")
      return sh("git", ["ls-files", "-co", "--exclude-standard"], root).then((t) => t.split("\n").filter(Boolean));
    if (pathname === "/api/imports") {
      if (!inRoot(root, q("path"))) throw new HttpError(400, "Bad path");
      return ts.imports(q("path"));
    }
    if (pathname === "/api/symbols") {
      if (!inRoot(root, q("path"))) throw new HttpError(400, "Bad path");
      return ts.symbols(q("path"));
    }
    if (pathname === "/api/sessions") return post ? body().then((b) => store.create(String((b as { name?: unknown })?.name ?? ""))) : store.list();
    if (pathname === "/api/session") return post ? body().then(store.save) : store.get(q("id"));
    return undefined;
  },
  rows,
});
