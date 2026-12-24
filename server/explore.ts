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

const flags = process.argv.slice(2);
if (flags.some((f) => f !== "--no-open")) {
  console.error("Usage: code-canvas [--no-open]");
  process.exit(1);
}

const root = (await sh("git", ["rev-parse", "--show-toplevel"], process.cwd())).trim();
/* One whole-repo program serves every lookup: files open one at a time, and each new root would rebuild a scoped one. */
const ts = startDefinitions(root, root, [], true);
const store = sessions(root);
/* Loading the program takes minutes on a big repo, so start it before the first click. */
sh("git", ["ls-files", "*.ts", "*.tsx"], root).then((t) => {
  const first = t.split("\n").find(Boolean);
  if (first) ts.links(first, [[1, 1]]).catch(() => undefined);
});

/* Edit opens a tab in the Rex session this command was started from, so it only works when started inside Rex. */
const REX_APP = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex";
const rexSession = process.env.REX_SESSION;
const rex = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : existsSync(REX_APP) ? REX_APP : "rex";

function edit(raw: unknown) {
  const { line, path: p } = raw as Record<string, unknown>;
  if (typeof p !== "string" || !inRoot(root, p) || !Number.isInteger(line)) throw new HttpError(400, "Bad request");
  const args = ["run", "--session", rexSession as string, "-c", root, "--label", path.basename(p), "--", "nvim", `+${line}`, "--", p];
  return new Promise((resolve, reject) => {
    const child = spawn(rex, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d));
    child.on("error", (e) => reject(new HttpError(500, `Couldn't run rex: ${e.message}`)));
    child.on("close", (code) => (code === 0 ? resolve({}) : reject(new HttpError(500, err.trim() || `rex exited ${code}`))));
  });
}

async function rows(p: string) {
  const abs = path.resolve(root, p);
  if (!inRoot(root, p) && !abs.startsWith(TS_LIB + path.sep)) throw new HttpError(400, "Path outside repo");
  const text = await readFile(abs, "utf8").catch(() => {
    throw new HttpError(404, "File not found");
  });
  if (text.length > MAX_FILE) throw new HttpError(413, "File too large");
  return highlight(p, fullRows("", text));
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
    if (pathname === "/api/info") return Promise.resolve({ editor: !!rexSession, name: path.basename(root) });
    if (pathname === "/api/edit" && post) return body().then(edit);
    if (pathname === "/api/files")
      return sh("git", ["ls-files", "-co", "--exclude-standard"], root).then((t) => t.split("\n").filter(Boolean));
    if (pathname === "/api/imports") {
      if (!inRoot(root, q("path"))) throw new HttpError(400, "Bad path");
      return ts.imports(q("path"));
    }
    if (pathname === "/api/sessions") return post ? body().then((b) => store.create(String((b as { name?: unknown })?.name ?? ""))) : store.list();
    if (pathname === "/api/session") return post ? body().then(store.save) : store.get(q("id"));
    return undefined;
  },
  rows,
});
