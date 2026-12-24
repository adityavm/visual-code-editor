import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FileRows } from "../shared/diff.ts";
import type { Definitions } from "./defs.ts";
import { record } from "./metrics.ts";

export class HttpError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export type Req = { body: () => Promise<unknown>; method: string; pathname: string; q: (k: string) => string };

/** Returns undefined when the route isn't one of the command's own. */
export type Routes = (r: Req) => Promise<unknown> | undefined;

export type ServeOptions = { defs: Definitions; flags: string[]; label: string; page: string; repo: Definitions; root: string; routes: Routes; rows: (p: string, base: string) => Promise<FileRows> };

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const TYPES: Record<string, string> = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml" };

async function readBody(req: IncomingMessage): Promise<unknown> {
  let s = "";
  for await (const chunk of req) {
    s += chunk;
    if (s.length > 5_000_000) throw new HttpError(413, "Body too large");
  }
  return JSON.parse(s);
}

export const inRoot = (root: string, p: string) => path.resolve(root, p).startsWith(root + path.sep);

export function serve({ defs, flags, label, page, repo, root, routes, rows }: ServeOptions): void {
  let origin = "";
  const server = createServer(async (req, res) => {
    const start = performance.now();
    const url = new URL(req.url ?? "/", "http://x");
    const send = (code: number, data: unknown, type = "application/json") => {
      if (url.pathname.startsWith("/api/"))
        record({ event: url.pathname, mr: label, ms: Math.round(performance.now() - start), n: Array.isArray(data) ? data.length : undefined, ok: code < 400 });
      res.writeHead(code, { "content-type": type });
      res.end(type === "application/json" ? JSON.stringify(data) : (data as Buffer));
    };
    /* Blocks DNS rebinding and cross-site posts from other pages. */
    if (`http://${req.headers.host}` !== origin) return send(403, { error: "Bad host" });
    const q = (k: string) => url.searchParams.get(k) ?? "";
    const method = req.method ?? "GET";
    try {
      if (method === "POST" && req.headers.origin !== origin) return send(403, { error: "Bad origin" });
      if (url.pathname === "/api/rows") return send(200, await rows(q("path"), q("base")));
      if (url.pathname === "/api/def" || url.pathname === "/api/refs") {
        if (!inRoot(root, q("path"))) return send(400, { error: "Bad path" });
        const lookup = url.pathname === "/api/def" ? defs.find : repo.refs;
        return send(200, await lookup(q("path"), Number(q("line")), Number(q("col"))));
      }
      if (url.pathname === "/api/links") {
        const ranges = q("ranges")
          .split(",")
          .map((r) => r.split("-").map(Number) as [number, number]);
        const bad = ranges.some(([a, b]) => !Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a);
        if (bad || !inRoot(root, q("path"))) return send(400, { error: "Bad request" });
        return send(200, await defs.links(q("path"), ranges));
      }
      const own = routes({ body: () => readBody(req), method, pathname: url.pathname, q });
      if (own) return send(200, await own);
      if (url.pathname.startsWith("/api/")) return send(404, { error: "Not found" });
      const file = path.join(dist, url.pathname === "/" ? page : path.normalize(url.pathname));
      if (!file.startsWith(dist)) return send(404, { error: "Not found" });
      const data = await readFile(file).catch(() => null);
      if (!data) return send(404, { error: "Not found" });
      send(200, data, TYPES[path.extname(file)] ?? "application/octet-stream");
    } catch (e) {
      if (e instanceof HttpError || e instanceof SyntaxError) return send(e instanceof HttpError ? e.code : 400, { error: e.message });
      console.error(e);
      send(500, { error: (e as Error).message });
    }
  });

  server.listen(Number(process.env.PORT ?? 0), "127.0.0.1", () => {
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    console.log(`${label} ready at ${origin}  (Ctrl-C to stop)`);
    if (!flags.includes("--no-open")) spawn(process.platform === "darwin" ? "open" : "xdg-open", [origin], { stdio: "ignore" });
  });
}
