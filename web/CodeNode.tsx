import { Handle, MarkerType, type Node, type NodeProps, Position, useNodeId, useReactFlow, useUpdateNodeInternals, type XYPosition } from "@xyflow/react";
import { createContext, type CSSProperties, type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Def, Link, Mr, MrFile, NewComment, Note, Ref, Sym, Thread } from "../shared/api.ts";
import type { Bookmark } from "../shared/explore.ts";
import { type FileRows, foldEnds, gaps, type Gap, hide, merge, NAMES, reveal, type Row, type Tok, type Win, windowFor } from "../shared/diff.ts";
import { Markdown } from "./Markdown.tsx";

/** `base` is the git revision explore diffs the working tree against; empty means HEAD. */
export type CodeData = { base?: string; collapsed?: boolean; fns?: Win[]; inMr: boolean; kind: "def" | "file"; path: string; reviewed?: boolean; rows: Row[]; title: string; windows: Win[] };
export type CodeNodeT = Node<CodeData, "code">;
export type PillNodeT = Node<{ file: MrFile }, "pill">;
export type RefsNodeT = Node<{ name: string; refs: Ref[] }, "refs">;
export type AnyNode = CodeNodeT | PillNodeT | RefsNodeT;

/** Explore-only hooks; absent on the review page. */
export type Explore = {
  bookmarks: Bookmark[];
  edit: ((path: string, line: number) => void) | null;
  goto: (path: string, line: number) => void;
  removeBookmark: (id: string) => void;
  saveBookmark: (b: Bookmark) => void;
};

export type Shared = {
  explore?: Explore;
  /** Handle ids each node must render, derived from the edges. */
  handles: Map<string, Set<string>>;
  mr: Mr | null;
  setLinks: (id: string, links: Link[]) => void;
  setStatus: (s: string) => void;
  setThreads: (f: (t: Thread[]) => Thread[]) => void;
  threads: Thread[];
};
export const Ctx = createContext<Shared>(null as unknown as Shared);

export const WIDTH = 820;
export const ROW_H = 18;

export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body as T;
}

const post = <T,>(url: string, body: unknown) =>
  getJson<T>(url, { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "POST" });

let chain: Promise<unknown> = Promise.resolve();
/** Link lookups run one at a time so clicks and expansions get server time between them. */
function queued<T>(f: () => Promise<T>): Promise<T> {
  const p = chain.then(f);
  chain = p.catch(() => undefined);
  return p;
}

export const isScript = (path: string) => /\.[cm]?[jt]sx?$/.test(path);

const rowsCache = new Map<string, Promise<FileRows>>();
export function rowsFor(path: string, base = ""): Promise<FileRows> {
  const key = `${base}:${path}`;
  let p = rowsCache.get(key);
  if (!p) {
    p = getJson<FileRows>(`/api/rows?path=${encodeURIComponent(path)}&base=${base}`);
    p.catch(() => rowsCache.delete(key));
    rowsCache.set(key, p);
  }
  return p;
}

/** Explore mode reads a working tree that changes, so it drops cached rows when it reloads. */
export const forgetRows = () => rowsCache.clear();

export function freeSpot(nodes: AnyNode[], at: XYPosition, w: number, h: number): XYPosition {
  let { x } = at;
  for (let i = 0; i < 100; i++) {
    const hit = nodes.find((n) => {
      const [nw, nh] = [n.measured?.width ?? 0, n.measured?.height ?? 0];
      return x < n.position.x + nw + 20 && x + w + 20 > n.position.x && at.y < n.position.y + nh + 20 && at.y + h + 20 > n.position.y;
    });
    if (!hit) break;
    x = hit.position.x + (hit.measured?.width ?? 0) + 60;
  }
  return { x, y: at.y };
}

type Flow = ReturnType<typeof useReactFlow<AnyNode>>;

function connect(flow: Flow, source: string, sourceHandle: string, target: string) {
  const id = `${source}>${sourceHandle}>${target}`;
  if (!flow.getEdge(id)) flow.addEdges({ id, markerEnd: { type: MarkerType.ArrowClosed }, source, sourceHandle, target, targetHandle: "head", zIndex: 1000 });
}

function place(flow: Flow, from: string, el: HTMLElement, node: Omit<AnyNode, "position">, height: number) {
  if (flow.getNode(node.id)) return;
  const me = flow.getNode(from) as AnyNode;
  const rect = el.getBoundingClientRect();
  const at = { x: me.position.x + (me.measured?.width ?? WIDTH) + 80, y: flow.screenToFlowPosition({ x: rect.right, y: rect.top }).y - 40 };
  flow.addNodes({ ...node, position: freeSpot(flow.getNodes(), at, WIDTH, height) } as AnyNode);
}

function Menu({ at, items, onClose }: { at: XYPosition; items: [string, () => void][]; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("pointerdown", onClose);
    addEventListener("wheel", onClose);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("pointerdown", onClose);
      removeEventListener("wheel", onClose);
      removeEventListener("keydown", key);
    };
  }, [onClose]);
  return createPortal(
    <div className="menu" onPointerDown={(e) => e.stopPropagation()} style={{ left: at.x, top: at.y }}>
      {items.map(([label, f]) => (
        <button key={label} onClick={() => (onClose(), f())}>
          {label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

const TOKEN_CLASS: Record<number, string> = { 1: "c", 3: "k", 4: "n", 6: "s", 7: "s", 11: "t", 12: "t", 13: "t", 15: "t", 16: "t", 17: "p", 18: "k", 19: "x", 20: "x", 21: "x", 22: "p", 24: "s", 25: "n" };

type Pick = (col: number, el: HTMLElement, menuAt?: XYPosition) => void;

function Code({ k, onPick, s }: { k?: Tok[]; onPick?: Pick; s: string }) {
  if (!k) return <>{s}</>;
  const out: ReactNode[] = [];
  let last = 0;
  for (const [col, len, type] of k) {
    if (col < last) continue;
    const pick = onPick && NAMES.has(type);
    out.push(
      s.slice(last, col),
      <span
        className={`tk-${TOKEN_CLASS[type] ?? "i"}${pick ? " id" : ""}`}
        key={col}
        onClick={pick ? (e) => onPick(col, e.currentTarget) : undefined}
        onContextMenu={pick ? (e) => (e.preventDefault(), onPick(col, e.currentTarget, { x: e.clientX, y: e.clientY })) : undefined}
      >
        {s.slice(col, col + len)}
      </span>,
    );
    last = col + len;
  }
  out.push(s.slice(last));
  return <>{out}</>;
}

type ComposerProps = { initial?: string; label?: string; onCancel: () => void; onSubmit: (text: string) => Promise<void> | void; placeholder?: string };

export function Composer({ initial = "", label = "Comment", onCancel, onSubmit, placeholder = "Comment on this line" }: ComposerProps) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    if (!text.trim()) return setError("Write a comment first");
    setBusy(true);
    try {
      await onSubmit(text);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="composer nodrag nowheel">
      <textarea
        autoFocus
        onChange={(e) => (setText(e.target.value), setError(""))}
        onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && submit()}
        onKeyDownCapture={(e) => e.key === "Escape" && onCancel()}
        placeholder={placeholder}
        value={text}
      />
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button disabled={busy} onClick={submit}>
          {busy ? "Saving…" : label}
        </button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Collapse choices outlive the node, so closing and reopening a file keeps them. */
const collapsedThreads = new Map<string, boolean>();

function ThreadView({ thread }: { thread: Thread }) {
  const { mr, setThreads } = useContext(Ctx);
  const [replying, setReplying] = useState(false);
  const [collapsed, setCollapsed] = useState(() => collapsedThreads.get(thread.id) ?? thread.resolved);
  const nodeId = useNodeId();
  const updateInternals = useUpdateNodeInternals();
  useLayoutEffect(() => {
    if (nodeId) updateInternals(nodeId);
  }, [collapsed, nodeId, updateInternals]);
  const toggle = () => {
    collapsedThreads.set(thread.id, !collapsed);
    setCollapsed(!collapsed);
    setReplying(false);
  };
  const [first] = thread.notes;
  if (collapsed)
    return (
      <div className={`thread collapsed nodrag${thread.resolved ? " resolved" : ""}`} onClick={toggle} title="Expand thread">
        <span className="chevron">▸</span> <span className="author">{first?.author}</span>{" "}
        <span className="preview">{first?.body.replace(/\s+/g, " ")}</span>
        <span className="count">
          {thread.notes.length > 1 && `${thread.notes.length - 1} ${thread.notes.length === 2 ? "reply" : "replies"}`}
          {thread.resolved && " · resolved"}
        </span>
      </div>
    );
  const reply = async (text: string) => {
    const note = await post<Note>("/api/comment", { text, threadId: thread.id } satisfies NewComment);
    setThreads((ts) => ts.map((t) => (t.id === thread.id ? { ...t, notes: [...t.notes, note] } : t)));
    setReplying(false);
  };
  return (
    <div className={`thread nodrag${thread.resolved ? " resolved" : ""}`}>
      {thread.notes.map((n, i) => (
        <div className={`note${mr?.me && n.username === mr.me ? " mine" : ""}`} key={n.id}>
          {i === 0 && (
            <button aria-label="Collapse thread" className="chevron" onClick={toggle} title="Collapse thread">
              ▾
            </button>
          )}
          <span className="author">{n.author}</span> {mr?.webUrl ? (
            <a className="when" href={`${mr.webUrl}#note_${n.id}`} rel="noreferrer" target="_blank" title="Open in GitLab">
              {new Date(n.createdAt).toLocaleString()}
            </a>
          ) : (
            <span className="when">{new Date(n.createdAt).toLocaleString()}</span>
          )}
          <div className="body">
            <Markdown src={n.body} webUrl={mr?.webUrl} />
          </div>
        </div>
      ))}
      {replying ? <Composer onCancel={() => setReplying(false)} onSubmit={reply} /> : <button onClick={() => setReplying(true)}>Reply</button>}
    </div>
  );
}

/** Places line-level extras (threads, composer) in the code column, past both gutters. */
function InCode({ children }: { children: ReactNode }) {
  return (
    <div className="row in-code">
      <span />
      <span />
      <div className="slot">{children}</div>
    </div>
  );
}

function GapRow({ gap, onReveal, windows }: { gap: Gap; onReveal: (how: "all" | "down" | "up") => void; windows: Win[] }) {
  const size = gap.to - gap.from + 1;
  return (
    <div className="gap nodrag">
      {size <= 20 ? (
        <button onClick={() => onReveal("all")}>Show {size} lines</button>
      ) : (
        <>
          {gap.g > 0 && <button onClick={() => onReveal("down")}>↓ 20 lines</button>}
          {gap.g < windows.length && <button onClick={() => onReveal("up")}>↑ 20 lines</button>}
          <button onClick={() => onReveal("all")}>All {size} lines</button>
        </>
      )}
    </div>
  );
}

let warm = false;

function GitStat({ base, rows }: { base?: string; rows: Row[] }) {
  const added = rows.filter((r) => r.t === "+").length;
  const removed = rows.filter((r) => r.t === "-").length;
  if (!added && !removed) return null;
  const status = removed === 0 && added === rows.length ? "added" : added === 0 && removed === rows.length ? "deleted" : null;
  return (
    <>
      {status && <span className="tag">{status}</span>}
      <span className="stat" title={`Against ${base ? base.slice(0, 10) : "HEAD"}`}>
        <span className="plus-n">+{added}</span> <span className="minus-n">−{removed}</span>
      </span>
    </>
  );
}

function Floating({ children, dx = 0, dy = 0, onMove }: { children: ReactNode; dx?: number; dy?: number; onMove?: (dx: number, dy: number) => void }) {
  const flow = useReactFlow<AnyNode>();
  const el = useRef<HTMLDivElement>(null);
  const [off, setOff] = useState({ dx, dy });
  const [top, setTop] = useState(0);
  useEffect(() => setOff({ dx, dy }), [dx, dy]);
  useLayoutEffect(() => setTop(el.current?.offsetTop ?? 0));
  const down = (e: React.PointerEvent) => {
    if (!onMove || (e.target as HTMLElement).closest("button, textarea")) return;
    e.stopPropagation();
    const [x0, y0, z, start] = [e.clientX, e.clientY, flow.getZoom(), off];
    let last = start;
    const move = (m: PointerEvent) => setOff((last = { dx: start.dx + (m.clientX - x0) / z, dy: start.dy + (m.clientY - y0) / z }));
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      if (last !== start) onMove(Math.round(last.dx), Math.round(last.dy));
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  const [ax, ay] = [SIDE + GAP - off.dx, 9 - top - off.dy];
  const x = ax > SIDE / 2 ? SIDE : 0;
  return (
    <div className={`floating${onMove ? " movable" : ""}`} onPointerDown={down} ref={el} style={{ transform: `translate(${off.dx}px, ${off.dy}px)` }}>
      <svg className="tether">
        <line x1={x} x2={ax} y1={9} y2={ay} />
      </svg>
      {children}
    </div>
  );
}

const [SIDE, GAP] = [300, 18];

function BookmarkNote({ b, ex }: { b: Bookmark; ex: Explore }) {
  const [editing, setEditing] = useState(false);
  return (
    <Floating dx={b.dx} dy={b.dy} onMove={(dx, dy) => ex.saveBookmark({ ...b, dx, dy })}>
      {editing ? (
        <Composer initial={b.comment} label="Save" onCancel={() => setEditing(false)} onSubmit={(comment) => (ex.saveBookmark({ ...b, comment }), setEditing(false))} />
      ) : (
        <div className="bookmark-note nodrag">
          {b.deleted && <span className="flag">Line deleted · </span>}
          <span className="text">{b.comment}</span>
          <span className="actions">
            <button onClick={() => setEditing(true)}>Edit</button>
            <button onClick={() => ex.removeBookmark(b.id)}>Delete</button>
          </span>
        </div>
      )}
    </Floating>
  );
}

function Symbols({ onClose, onPick, path }: { onClose: () => void; onPick: (line: number) => void; path: string }) {
  const [syms, setSyms] = useState<Sym[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    getJson<Sym[]>(`/api/symbols?path=${encodeURIComponent(path)}`).then(setSyms, () => setSyms([]));
  }, [path]);
  const hits = (syms ?? []).filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="symbols nodrag nowheel">
      <input autoFocus onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} placeholder="Filter symbols" value={q} />
      <div className="hits">
        {syms === null && <div className="muted">Loading…</div>}
        {syms && !hits.length && <div className="muted">No symbols</div>}
        {hits.map((s, i) => (
          <div className="hit" key={i} onClick={() => onPick(s.line)} style={{ paddingLeft: 10 + (q ? 0 : s.depth * 14) }}>
            <span className="kind">{s.kind}</span> {s.name} <span className="muted">{s.line}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

type NewBookmarkProps = { cancel: () => void; done: () => void; ex: Explore; path: string; rows: Row[]; sel: [number, number] };

function NewBookmark({ cancel, done, ex, path, rows, sel }: NewBookmarkProps) {
  const a = rows[sel[0]].n as number;
  const b = rows.slice(sel[0], sel[1] + 1).findLast((r) => r.n !== undefined)?.n ?? a;
  return (
    <Floating>
    <Composer
      label="Bookmark"
      onCancel={cancel}
      onSubmit={(comment) => (ex.saveBookmark({ comment, end: b, id: crypto.randomUUID(), line: a, path }), done())}
      placeholder={a === b ? `Note for line ${a}` : `Note for lines ${a}–${b}`}
    />
    </Floating>
  );
}

/** Per-row Handles lag long files; hover-mount instead. */
function HoverHandles({ card, has, id }: { card: RefObject<HTMLDivElement | null>; has?: Set<string>; id: string }) {
  const [row, setRow] = useState<HTMLElement | null>(null);
  const updateInternals = useUpdateNodeInternals();
  useEffect(() => {
    const el = card.current;
    const over = (e: MouseEvent) => setRow((e.target as HTMLElement).closest<HTMLElement>(".row[data-i]") ?? ((r) => r));
    el?.addEventListener("mouseover", over);
    return () => el?.removeEventListener("mouseover", over);
  }, [card]);
  useEffect(() => updateInternals(id), [id, row, updateInternals]);
  if (!row?.isConnected) return null;
  const i = row.dataset.i;
  return createPortal(
    <>
      {!has?.has(`r${i}`) && <Handle className="conn" id={`r${i}`} position={Position.Right} type="source" />}
      {!has?.has(`t${i}`) && <Handle id={`t${i}`} position={Position.Left} type="target" />}
    </>,
    row,
  );
}

const BUBBLE = "M2 2h12v9H6l-3 3v-3H2z";

/** Marks a folded block that hides comment threads; clicking unfolds it. */
function HiddenThreads({ onOpen, threads }: { onOpen: () => void; threads: Thread[] }) {
  const open = threads.filter((t) => !t.resolved).length;
  const label = `${threads.length} ${threads.length === 1 ? "thread" : "threads"} folded${open < threads.length ? ` (${threads.length - open} resolved)` : ""}, click to unfold`;
  return (
    <button aria-label={label} className={`hidden-threads${open ? "" : " resolved"}`} onClick={onOpen} title={label} type="button">
      <svg aria-hidden="true" viewBox="0 0 16 16">
        <path d={BUBBLE} />
      </svg>
    </button>
  );
}

function FoldToggle({ open, toggle }: { open: boolean; toggle: () => void }) {
  return (
    <button aria-label={open ? "Fold" : "Unfold"} className="fold" onClick={toggle}>
      {open ? "▾" : "▸"}
    </button>
  );
}

export function CodeNode({ data, id }: NodeProps<CodeNodeT>) {
  const { explore: ex, handles, mr, setLinks, setStatus, setThreads, threads } = useContext(Ctx);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const anchor = useRef(0);
  const [marking, setMarking] = useState(false);
  const [symbols, setSymbols] = useState(false);
  const flow = useReactFlow<AnyNode>();
  const updateInternals = useUpdateNodeInternals();
  const [composer, setComposer] = useState<number | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ at: XYPosition; col: number; el: HTMLElement; row: number } | null>(null);
  const file = mr?.files.find((f) => f.path === data.path);
  const total = data.rows.length;

  const hs = handles.get(id);
  const handleKey = [...(hs ?? [])].sort().join();
  const pickable = isScript(data.path);
  const ranges = useMemo(
    () =>
      data.windows
        .map(([a, b]) => {
          const ns = data.rows.slice(a, b + 1).flatMap((r) => (r.n === undefined ? [] : [r.n]));
          return ns.length ? `${ns[0]}-${ns.at(-1)}` : "";
        })
        .filter(Boolean)
        .join(","),
    [data.rows, data.windows],
  );

  const ends = useMemo(() => foldEnds(data.rows), [data.rows]);
  const marks = ex?.bookmarks.filter((b) => b.path === data.path) ?? [];
  const markKey = marks.map((b) => `${b.id}:${b.line}-${b.end}:${b.comment}`).join();
  useEffect(() => updateInternals(id), [composer, data.windows, handleKey, id, markKey, marking, sel, threads, updateInternals]);

  useEffect(() => {
    if (!pickable || !ranges) return;
    let live = true;
    queued(() => getJson<Link[]>(`/api/links?path=${encodeURIComponent(data.path)}&ranges=${ranges}`)).then(
      (links) => live && setLinks(id, links),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [data.path, id, pickable, ranges, setLinks]);

  async function open(row: number, col: number, el: HTMLElement) {
    const line = data.rows[row].n as number;
    setStatus(warm ? "Finding definition…" : "Loading TypeScript, the first lookup can take a minute…");
    try {
      const [def] = await getJson<Def[]>(`/api/def?path=${encodeURIComponent(data.path)}&line=${line}&col=${col}`);
      warm = true;
      if (!def) return setStatus("No definition found");
      if (def.path === data.path && def.line === line) return setStatus("Already at the definition");
      const target = `def:${def.path}:${def.line}`;
      const { fns, rows } = await rowsFor(def.path);
      const win = windowFor(rows, def.line, def.endLine);
      const inMr = !!mr?.files.some((f) => f.path === def.path);
      const box = { fns, inMr, kind: "def" as const, path: def.path, rows, title: el.textContent ?? "", windows: [win] };
      place(flow, id, el, { data: box, dragHandle: ".head", id: target, type: "code" }, (win[1] - win[0] + 1) * ROW_H + 80);
      connect(flow, id, `r${row}`, target);
      setStatus("");
    } catch (e) {
      setStatus((e as Error).message);
    }
  }

  async function openRefs(row: number, col: number, el: HTMLElement) {
    setStatus(warm ? "Finding references…" : "Loading TypeScript, the first lookup can take a minute…");
    try {
      const refs = await getJson<Ref[]>(`/api/refs?path=${encodeURIComponent(data.path)}&line=${data.rows[row].n}&col=${col}`);
      warm = true;
      const target = `refs:${data.path}:${data.rows[row].n}:${col}`;
      const files = new Set(refs.map((r) => r.path)).size;
      place(flow, id, el, { data: { name: el.textContent ?? "", refs }, dragHandle: ".head", id: target, type: "refs" }, Math.min(files * 28, 480) + 60);
      connect(flow, id, `r${row}`, target);
      setStatus("");
    } catch (e) {
      setStatus((e as Error).message);
    }
  }

  const setReviewed = async (reviewed: boolean) => {
    flow.updateNodeData(id, { reviewed });
    try {
      await post("/api/reviewed", { path: data.path, reviewed });
    } catch (e) {
      flow.updateNodeData(id, { reviewed: !reviewed });
      setStatus((e as Error).message);
    }
  };

  const postThread = async (r: Row, text: string) => {
    const t = await post<Thread>("/api/comment", { n: r.n, o: r.o, path: data.path, text } satisfies NewComment);
    setThreads((ts) => [...ts, t]);
    setComposer(null);
  };

  const threadsAt = (r: Row) =>
    threads.filter((t) => t.path === data.path && (t.newLine !== null ? r.t !== "-" && r.n === t.newLine : r.t === "-" && r.o === t.oldLine));

  const body: ReactNode[] = [];
  const gutters = useMemo(() => {
    // Leading space keeps the hover "+" comment button clear of the numbers.
    const lead = file ? 20 : 0;
    const width = (k: "n" | "o", extra = 0) => {
      const max = data.rows.reduce((m, r) => Math.max(m, r[k] ?? 0), 0);
      return max ? `calc(${String(max).length}ch + ${10 + extra}px)` : `${extra}px`;
    };
    return { "--gutter-n": width("n", 10), "--gutter-o": width("o", lead) } as CSSProperties;
  }, [data.rows, file]);
  const fold = (i: number, win: Win) =>
    flow.updateNodeData(id, { windows: i < win[1] ? hide(data.windows, i + 1, ends[i]) : merge([...data.windows, [i + 1, ends[i]]]) });
  const gapList = gaps(data.windows, total);
  for (let w = 0; w <= data.windows.length; w++) {
    const gap = gapList.find((g) => g.g === w);
    if (gap) {
      const onReveal = (how: "all" | "down" | "up") => flow.updateNodeData(id, { windows: reveal(data.windows, w, how, total) });
      body.push(<GapRow gap={gap} key={`g${w}`} onReveal={onReveal} windows={data.windows} />);
    }
    const win = data.windows[w];
    if (!win) continue;
    for (let i = win[0]; i <= win[1]; i++) {
      const r = data.rows[i];
      const marked = r.n !== undefined && marks.some((b) => b.line <= (r.n as number) && (r.n as number) <= b.end);
      const selected = sel && sel[0] <= i && i <= sel[1];
      const pickLine = (e: React.MouseEvent) => {
        if (e.shiftKey && sel) return setSel([Math.min(anchor.current, i), Math.max(anchor.current, i)]);
        anchor.current = i;
        setSel(sel?.[0] === i && sel[1] === i ? null : [i, i]);
      };
      const hidden = !ex && ends[i] > i && i === win[1] ? data.rows.slice(i + 1, ends[i] + 1).flatMap(threadsAt) : [];
      body.push(
        <div className={`row ${r.t === "+" ? "add" : r.t === "-" ? "del" : "ctx"}${marked ? " bm" : ""}${selected ? " sel" : ""}`} data-i={i} key={i}>
          <span className="num">
            {ex && ends[i] > i ? (
              <FoldToggle open={i < win[1]} toggle={() => fold(i, win)} />
            ) : (
              (r.o ?? "")
            )}
          </span>
          <span className={`num${ex ? " pick" : ""}`} onClick={ex && r.n !== undefined ? pickLine : undefined}>
            {(ex ? (r.n ?? r.o) : r.n) ?? ""}
            {!ex && ends[i] > i && <FoldToggle open={i < win[1]} toggle={() => fold(i, win)} />}
          </span>
          {hidden.length > 0 && <HiddenThreads onOpen={() => fold(i, win)} threads={hidden} />}
          {file && !hidden.length && (
            <button aria-label="Comment on line" className="plus" onClick={() => setComposer(i)}>
              +
            </button>
          )}
          <span className="code">
            {r.t === "+" ? " " : r.t}
            <Code
              k={r.k}
              onPick={pickable && r.n !== undefined ? (col, el, at) => (at ? setMenu({ at, col, el, row: i }) : open(i, col, el)) : undefined}
              s={r.s}
            />
          </span>
          {ex && (marks.some((b) => b.line === r.n) || (marking && sel?.[0] === i)) && (
            <div className="bookmark-side nodrag nopan nowheel">
              {marks.filter((b) => b.line === r.n).map((b) => (
                <BookmarkNote b={b} ex={ex} key={b.id} />
              ))}
              {marking && sel?.[0] === i && <NewBookmark ex={ex} path={data.path} rows={data.rows} sel={sel} done={() => (setMarking(false), setSel(null))} cancel={() => setMarking(false)} />}
            </div>
          )}
          {hs?.has(`r${i}`) && <Handle className={ex ? "conn" : ""} id={`r${i}`} isConnectable={!!ex} position={Position.Right} type="source" />}
          {hs?.has(`t${i}`) && <Handle id={`t${i}`} isConnectable={!!ex} position={Position.Left} type="target" />}
        </div>,
        ...threadsAt(r).map((t) => (
          <InCode key={t.id}>
            <ThreadView thread={t} />
          </InCode>
        )),

      );
      if (ex && sel?.[1] === i && r.n !== undefined) {
        const [a, b] = [data.rows[sel[0]].n ?? r.n, r.n];
        if (!marking)
          body.push(
            <div className="seltools nodrag" key="seltools">
              <button onClick={() => setMarking(true)}>Bookmark {a === b ? `line ${a}` : `lines ${a}–${b}`}</button>
              <button onClick={() => setSel(null)}>Clear</button>
              <span className="muted">Shift-click a line number to extend</span>
            </div>,
          );
      }
      if (composer === i) body.push(
          <InCode key="composer">
            <Composer onCancel={() => setComposer(null)} onSubmit={(text) => postThread(r, text)} />
          </InCode>,
        );
    }
  }

  return (
    <div className={`card ${data.kind}${data.reviewed ? " reviewed" : ""}${ex ? " explore" : ""}${symbols ? " syms" : ""}`} ref={card} style={gutters}>
      {ex && <HoverHandles card={card} has={hs} id={id} />}
      {data.kind === "def" && <Handle id="head" isConnectable={false} position={Position.Left} type="target" />}
      {hs?.has("in") && <Handle id="in" isConnectable={false} position={Position.Left} type="target" />}
      {hs?.has("out") && <Handle id="out" isConnectable={false} position={Position.Right} type="source" />}
      {hs?.has("imp-in") && <Handle className="imp" id="imp-in" isConnectable={false} position={Position.Left} style={{ top: 15 }} type="target" />}
      {hs?.has("imp-out") && <Handle className="imp" id="imp-out" isConnectable={false} position={Position.Right} style={{ top: 15 }} type="source" />}
      <div className="head">
        {ex && (
          <button aria-label={data.collapsed ? "Expand" : "Collapse"} className="collapse nodrag" onClick={() => flow.updateNodeData(id, { collapsed: !data.collapsed })}>
            {data.collapsed ? "▸" : "▾"}
          </button>
        )}
        {data.kind === "def" && <span className="title">{data.title}</span>}
        <span className="path">
          {data.path}
          {data.kind === "def" && `:${data.rows[data.windows[0]?.[0]]?.n ?? ""}`}
        </span>
        {file && data.kind === "file" && file.status !== "modified" && <span className="tag">{file.status}</span>}
        {data.kind === "def" && data.inMr && <span className="tag">in this MR</span>}
        {ex && <GitStat base={data.base} rows={data.rows} />}
        {file && data.kind === "file" && (
          <span className="stat">
            <span className="plus-n">+{file.added}</span> <span className="minus-n">−{file.removed}</span>
          </span>
        )}
        {ex && pickable && (
          <button className="edit nodrag" onClick={() => setSymbols((v) => !v)}>
            Symbols
          </button>
        )}
        {ex?.edit && (
          <button className="edit nodrag" onClick={() => ex.edit?.(data.path, data.rows[sel?.[0] ?? data.windows[0]?.[0] ?? 0]?.n ?? 1)}>
            Edit
          </button>
        )}
        {file && data.kind === "file" && (
          <label className="review nodrag">
            <input checked={!!data.reviewed} onChange={(e) => setReviewed(e.target.checked)} type="checkbox" />
            Reviewed
          </label>
        )}
        {(data.kind === "def" || ex) && (
          <button aria-label="Close" className="close nodrag" onClick={() => flow.deleteElements({ nodes: [{ id }] })}>
            ×
          </button>
        )}
      </div>
      {ex && symbols && <Symbols onClose={() => setSymbols(false)} onPick={(line) => ex.goto(data.path, line)} path={data.path} />}
      {!data.reviewed && !data.collapsed && <div className="body nodrag">{body}</div>}
      {menu && (
        <Menu
          at={menu.at}
          items={[
            ["Go to definition", () => open(menu.row, menu.col, menu.el)],
            ["Find references", () => openRefs(menu.row, menu.col, menu.el)],
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

export function PillNode({ data, id }: NodeProps<PillNodeT>) {
  const flow = useReactFlow<AnyNode>();
  const { setStatus } = useContext(Ctx);
  const f = data.file;
  const expandable = f.minimised === "generated";
  const expand = async () => {
    try {
      const { rows, windows } = await rowsFor(f.path);
      flow.updateNode(id, { data: { inMr: true, kind: "file", path: f.path, reviewed: f.reviewed, rows, title: "", windows }, dragHandle: ".head", type: "code" } as Partial<AnyNode>);
    } catch (e) {
      setStatus((e as Error).message);
    }
  };
  return (
    <div className={`pill${expandable ? " expandable" : ""}`} onClick={expandable ? expand : undefined}>
      {expandable ? "▸ " : ""}
      {f.path} · {f.minimised} · <span className="plus-n">+{f.added}</span> <span className="minus-n">−{f.removed}</span>
    </div>
  );
}

export function RefsNode({ data, id }: NodeProps<RefsNodeT>) {
  const { handles, mr, setStatus } = useContext(Ctx);
  const flow = useReactFlow<AnyNode>();
  const updateInternals = useUpdateNodeInternals();
  const hs = handles.get(id);
  const handleKey = [...(hs ?? [])].sort().join();
  useEffect(() => updateInternals(id), [handleKey, id, updateInternals]);
  const groups = Object.entries(Object.groupBy(data.refs, (r) => r.path)) as [string, Ref[]][];

  const openFile = async (i: number, el: HTMLElement) => {
    const [p, refs] = groups[i];
    try {
      const { rows } = await rowsFor(p);
      const windows = merge(
        refs.map((r): Win => {
          const at = Math.max(0, rows.findIndex((x) => x.n === r.line));
          return [Math.max(0, at - 3), Math.min(rows.length - 1, at + 3)];
        }),
      );
      const target = `${id}>${p}`;
      const inMr = !!mr?.files.some((f) => f.path === p);
      const height = windows.reduce((h, [a, b]) => h + (b - a + 2) * ROW_H, 60);
      place(flow, id, el, { data: { inMr, kind: "def", path: p, rows, title: data.name, windows }, dragHandle: ".head", id: target, type: "code" }, height);
      connect(flow, id, `f${i}`, target);
    } catch (e) {
      setStatus((e as Error).message);
    }
  };

  return (
    <div className="card refs">
      <Handle id="head" isConnectable={false} position={Position.Left} type="target" />
      <div className="head">
        <span className="title">{data.name}</span>
        <span className="path">
          {data.refs.length} references · {groups.length} files
        </span>
        <button aria-label="Close" className="close nodrag" onClick={() => flow.deleteElements({ nodes: [{ id }] })}>
          ×
        </button>
      </div>
      <div className="body nodrag nowheel">
        {!groups.length && <div className="row ctx">No references found</div>}
        {groups.map(([p, refs], i) => (
          <div className="row ref-file" key={p} onClick={(e) => openFile(i, e.currentTarget)}>
            <span className="code">{p}</span>
            <span className="num">{refs.map((r) => r.line).join(", ")}</span>
            {hs?.has(`f${i}`) && <Handle id={`f${i}`} isConnectable={false} position={Position.Right} type="source" />}
          </div>
        ))}
      </div>
    </div>
  );
}
