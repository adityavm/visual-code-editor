#!/usr/bin/env node
import type { NewComment } from "../shared/api.ts";
import { extractTree, startDefinitions } from "./defs.ts";
import { loadMr, sh } from "./gitlab.ts";
import { HttpError, serve } from "./http.ts";
import { stats, timed } from "./metrics.ts";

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

function parseComment(raw: unknown): NewComment {
  const c = raw as Record<string, unknown>;
  const int = (v: unknown) => (v === undefined || Number.isInteger(v) ? (v as number | undefined) : NaN);
  if (typeof c?.text !== "string" || !c.text.trim()) throw new HttpError(400, "Comment is empty");
  if (typeof c.threadId === "string") return { text: c.text, threadId: c.threadId };
  const [o, n] = [int(c.o), int(c.n)];
  if (typeof c.path !== "string" || Number.isNaN(o) || Number.isNaN(n) || (o === undefined && n === undefined)) throw new HttpError(400, "Bad comment position");
  return { n, o, path: c.path, text: c.text };
}

serve({
  defs,
  flags,
  label: iid,
  page: "index.html",
  repo,
  root,
  routes: ({ body, method, pathname }) => {
    if (pathname === "/api/mr") return Promise.resolve(review.view);
    if (method !== "POST") return undefined;
    if (pathname === "/api/comment") return body().then((b) => review.comment(parseComment(b)));
    if (pathname === "/api/reviewed")
      return body().then(async (b) => {
        const { path: p, reviewed } = b as Record<string, unknown>;
        if (typeof p !== "string" || typeof reviewed !== "boolean") throw new HttpError(400, "Bad request");
        await review.setReviewed(p, reviewed);
        return {};
      });
    return undefined;
  },
  rows: review.rows,
});
