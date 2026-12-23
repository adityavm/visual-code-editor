#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NewComment } from "../shared/api.ts";
import { extractTree, startDefinitions } from "./defs.ts";
import { loadMr, sh } from "./gitlab.ts";
import { record, stats, timed } from "./metrics.ts";

const [iid, ...flags] = process.argv.slice(2);
if (iid === "stats") {
  console.log(await stats(Number(flags[0] ?? 30)));
  process.exit(0);
}
if (!/^\d+$/.test(iid ?? "")) {
  console.error("Usage: mr-canvas <mr-number> [--no-open]\n       mr-canvas stats [days]");
  process.exit(1);
}

const root = (await sh("git", ["rev-parse", "--show-toplevel"], process.cwd())).trim();
console.log(`Loading !${iid}…`);
const review = await timed("load-mr", iid, () => loadMr(root, iid));
const scripts = review.view.files.filter((f) => f.status !== "deleted" && /\.[cm]?[jt]sx?$/.test(f.path)).map((f) => f.path);
const tree = await timed("unpack-tree", iid, () => extractTree(root, review.headSha));
const defs = startDefinitions(root, tree, scripts);
const repo = startDefinitions(root, tree, scripts, true);

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const TYPES: Record<string, string> = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml" };

const body = async (req: IncomingMessage) => {
  let s = "";
  for await (const chunk of req) {
    s += chunk;
    if (s.length > 1_000_000) throw new Error("Body too large");
  }
  return s;
};

function parseComment(raw: unknown): NewComment {
  const c = raw as Record<string, unknown>;
  const int = (v: unknown) => (v === undefined || Number.isInteger(v) ? (v as number | undefined) : NaN);
  if (typeof c?.text !== "string" || !c.text.trim()) throw new Error("Comment is empty");
  if (typeof c.threadId === "string") return { text: c.text, threadId: c.threadId };
  const [o, n] = [int(c.o), int(c.n)];
  if (typeof c.path !== "string" || Number.isNaN(o) || Number.isNaN(n) || (o === undefined && n === undefined)) throw new Error("Bad comment position");
  return { n, o, path: c.path, text: c.text };
}

let origin = "";
const server = createServer(async (req, res) => {
  const start = performance.now();
  const send = (code: number, data: unknown, type = "application/json") => {
    const event = new URL(req.url ?? "/", "http://x").pathname;
    const ms = Math.round(performance.now() - start);
    if (event.startsWith("/api/")) record({ event, mr: iid, ms, n: Array.isArray(data) ? data.length : undefined, ok: code < 400 });
    res.writeHead(code, { "content-type": type });
    res.end(type === "application/json" ? JSON.stringify(data) : (data as Buffer));
  };
  /* Blocks DNS rebinding and cross-site posts from other pages. */
  if (`http://${req.headers.host}` !== origin) return send(403, { error: "Bad host" });
  const url = new URL(req.url ?? "/", origin);
  const q = (k: string) => url.searchParams.get(k) ?? "";
  try {
    if (url.pathname === "/api/mr") return send(200, review.view);
    if (url.pathname === "/api/rows") return send(200, await review.rows(q("path")));
    if (url.pathname === "/api/def" || url.pathname === "/api/refs") {
      if (!path.resolve(root, q("path")).startsWith(root + path.sep)) return send(400, { error: "Bad path" });
      const lookup = url.pathname === "/api/def" ? defs.find : repo.refs;
      return send(200, await lookup(q("path"), Number(q("line")), Number(q("col"))));
    }
    if (url.pathname === "/api/links") {
      const ranges = q("ranges")
        .split(",")
        .map((r) => r.split("-").map(Number) as [number, number]);
      const bad = ranges.some(([a, b]) => !Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a);
      if (bad || !path.resolve(root, q("path")).startsWith(root + path.sep)) return send(400, { error: "Bad request" });
      return send(200, await defs.links(q("path"), ranges));
    }
    if (req.method === "POST" && req.headers.origin !== origin) return send(403, { error: "Bad origin" });
    if (url.pathname === "/api/comment" && req.method === "POST") return send(200, await review.comment(parseComment(JSON.parse(await body(req)))));
    if (url.pathname === "/api/reviewed" && req.method === "POST") {
      const { path: p, reviewed } = JSON.parse(await body(req)) as Record<string, unknown>;
      if (typeof p !== "string" || typeof reviewed !== "boolean") return send(400, { error: "Bad request" });
      await review.setReviewed(p, reviewed);
      return send(200, {});
    }
    const file = path.join(dist, url.pathname === "/" ? "index.html" : path.normalize(url.pathname));
    if (!file.startsWith(dist)) return send(404, { error: "Not found" });
    const data = await readFile(file).catch(() => null);
    if (!data) return send(404, { error: "Not found" });
    send(200, data, TYPES[path.extname(file)] ?? "application/octet-stream");
  } catch (e) {
    console.error(e);
    send(500, { error: (e as Error).message });
  }
});

server.listen(Number(process.env.PORT ?? 0), "127.0.0.1", () => {
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  console.log(`!${iid} ready at ${origin}  (Ctrl-C to stop)`);
  if (!flags.includes("--no-open")) spawn(process.platform === "darwin" ? "open" : "xdg-open", [origin], { stdio: "ignore" });
});
