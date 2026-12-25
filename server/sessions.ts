import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Bookmark, Connection, End, Layout, Session, SessionInfo } from "../shared/explore.ts";
import { STATE_DIR } from "./gitlab.ts";
import { HttpError, inRoot } from "./http.ts";
import { hunks, remap } from "./track.ts";

/** Snapshots are each anchored file as last seen, so edits since can be diffed and anchors moved. */
type State = { sessions: Session[]; snapshots: Record<string, string> };

export type Sessions = {
  create: (name: string) => Promise<Session>;
  get: (id: string) => Promise<Session>;
  list: (keep?: string) => Promise<SessionInfo[]>;
  remove: (id: string) => Promise<object>;
  save: (raw: unknown) => Promise<SessionInfo>;
};

const str = (v: unknown): v is string => typeof v === "string";
const line = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;

export function sessions(root: string): Sessions {
  const file = path.join(STATE_DIR, `explore-${createHash("sha1").update(root).digest("hex").slice(0, 12)}.json`);
  let state: Promise<State> = readFile(file, "utf8")
    .then((t) => JSON.parse(t) as State)
    .catch(() => ({ sessions: [], snapshots: {} }));
  /* Serialises writes so two saves can't interleave their read-modify-write. */
  const edit = <T>(f: (s: State) => Promise<T> | T): Promise<T> => {
    const prev = state;
    const out = prev.then(f);
    state = out.then(
      () => prev,
      () => prev,
    );
    return out.then(async (v) => {
      await mkdir(STATE_DIR, { recursive: true });
      await writeFile(file, JSON.stringify(await state));
      return v;
    });
  };
  const read = (p: string) => readFile(path.join(root, p), "utf8").catch(() => null);
  const ends = (s: Session): (End | Bookmark)[] => [...s.bookmarks, ...s.connections.flatMap((c) => [c.from, c.to])];
  const info = ({ id, name, updated }: Session): SessionInfo => ({ id, name, updated });
  const find = (s: State, id: string) => {
    const hit = s.sessions.find((x) => x.id === id);
    if (!hit) throw new HttpError(404, "No such session");
    return hit;
  };

  async function sync(s: State) {
    const paths = new Set(s.sessions.flatMap((x) => ends(x).map((e) => e.path)));
    for (const p of paths) {
      const now = await read(p);
      const was = s.snapshots[p];
      if (now === null || now === was) continue;
      if (was !== undefined) {
        const hs = hunks(was, now);
        for (const x of s.sessions)
          for (const e of ends(x)) {
            if (e.path !== p) continue;
            const a = remap(e.line, hs);
            e.line = a.line;
            e.deleted ||= a.deleted;
            if ("end" in e) {
              const b = remap(e.end, hs);
              e.end = Math.max(a.line, b.line);
              e.deleted ||= b.deleted;
            }
          }
      }
      s.snapshots[p] = now;
    }
  }

  function parseEnd(v: unknown): End {
    const e = v as Record<string, unknown>;
    if (!str(e?.path) || !inRoot(root, e.path) || !line(e.line)) throw new HttpError(400, "Bad line reference");
    return { deleted: e.deleted === true || undefined, line: e.line, path: e.path };
  }

  function parse(raw: unknown): Session {
    const r = raw as Record<string, unknown>;
    if (!str(r?.id) || !str(r.name) || !Array.isArray(r.bookmarks) || !Array.isArray(r.connections) || typeof r.layout !== "object" || !r.layout)
      throw new HttpError(400, "Bad session");
    const bookmarks = r.bookmarks.map((v): Bookmark => {
      const b = v as Record<string, unknown>;
      const at = parseEnd(b);
      if (!str(b.id) || !str(b.comment) || !line(b.end) || b.end < at.line) throw new HttpError(400, "Bad bookmark");
      const off = (k: "dx" | "dy") => (typeof b[k] === "number" && Number.isFinite(b[k]) ? { [k]: Math.round(b[k]) } : {});
      return { ...at, comment: b.comment, end: b.end, id: b.id, ...off("dx"), ...off("dy") };
    });
    const connections = r.connections.map((v): Connection => {
      const c = v as Record<string, unknown>;
      if (!str(c.id) || !str(c.comment)) throw new HttpError(400, "Bad connection");
      return { comment: c.comment, from: parseEnd(c.from), id: c.id, to: parseEnd(c.to) };
    });
    const layout = r.layout as Layout;
    if (!Array.isArray(layout.nodes) || !Array.isArray(layout.edges)) throw new HttpError(400, "Bad layout");
    return { bookmarks, connections, id: r.id, layout, name: r.name.trim() || "Untitled", updated: new Date().toISOString() };
  }

  return {
    create: (name) =>
      edit((s) => {
        const x: Session = { bookmarks: [], connections: [], id: randomUUID(), layout: { edges: [], nodes: [] }, name: name.trim() || "Untitled", updated: new Date().toISOString() };
        s.sessions.push(x);
        return x;
      }),
    get: (id) =>
      edit(async (s) => {
        await sync(s);
        return find(s, id);
      }),
    /* Sessions with no bookmarks or connections are throwaway: listing drops them, except `keep` (default the newest), which is the one being shown. */
    list: (keep) =>
      edit((s) => {
        const byNew = s.sessions.toSorted((a, b) => b.updated.localeCompare(a.updated));
        const k = keep ?? byNew[0]?.id;
        s.sessions = byNew.filter((x) => x.id === k || x.bookmarks.length || x.connections.length);
        const used = new Set(s.sessions.flatMap(ends).map((e) => e.path));
        for (const p of Object.keys(s.snapshots)) if (!used.has(p)) delete s.snapshots[p];
        return s.sessions.map(info);
      }),
    remove: (id) =>
      edit((s) => {
        find(s, id);
        s.sessions = s.sessions.filter((x) => x.id !== id);
        return {};
      }),
    save: (raw) =>
      edit(async (s) => {
        const next = parse(raw);
        find(s, next.id);
        s.sessions = s.sessions.map((x) => (x.id === next.id ? next : x));
        /* New anchors were placed on the file as it is now. */
        for (const e of ends(next)) if (!(e.path in s.snapshots)) s.snapshots[e.path] = (await read(e.path)) ?? "";
        return info(next);
      }),
  };
}
