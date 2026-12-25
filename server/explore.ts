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

/* Edit opens a Rex tab with the rex CLI when started inside Rex, else through the app's AppleScript, which also covers Macs where an allowlister blocks the CLI. */
const REX_APP = "/Applications/Rex.app";
const REX_CLI = `${REX_APP}/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`;
const rexSession = process.env.REX_SESSION;
const rex = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : existsSync(REX_CLI) ? REX_CLI : "rex";
const viaApp = process.platform === "darwin" && existsSync(REX_APP);
const canEdit = viaApp || !!rexSession;
let cli = !!rexSession;

const run = (cmd: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d));
    child.on("error", (e) => resolve(e.message));
    child.on("close", (code) => resolve(code === 0 ? null : err.trim() || `${path.basename(cmd)} exited ${code}`));
  });

const sq = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/* Values go in as argv, so file names never become AppleScript. Without a session, Rex uses the one it shows. */
const REX_SCRIPT = [
  "on run argv",
  'tell application "Rex"',
  "if (count of argv) > 2 then",
  "run command (item 1 of argv) in (item 3 of argv) at (item 2 of argv)",
  "else",
  "run command (item 1 of argv) at (item 2 of argv)",
  "end if",
  "end tell",
  "end run",
].flatMap((l) => ["-e", l]);

async function edit(raw: unknown) {
  const { line, path: p } = raw as Record<string, unknown>;
  if (typeof p !== "string" || !inRoot(root, p) || !Number.isInteger(line)) throw new HttpError(400, "Bad request");
  let err = cli ? await run(rex, ["run", "--session", rexSession as string, "-c", root, "--label", path.basename(p), "--", "nvim", `+${line}`, "--", p]) : "no session";
  if (!err) return {};
  if (viaApp) {
    cli = false;
    const args = [...REX_SCRIPT, `nvim +${line} -- ${sq(p)}`, root];
    if (rexSession && !(await run("osascript", [...args, rexSession]))) return {};
    err = await run("osascript", args);
    if (!err) return {};
  }
  throw new HttpError(500, `Couldn't open Rex: ${err}`);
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
