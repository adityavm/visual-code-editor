import { Handle, MarkerType, type Node, type NodeProps, Position, useReactFlow, useUpdateNodeInternals, type XYPosition } from "@xyflow/react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { Def, Mr, MrFile, NewComment, Note, Thread } from "../shared/api.ts";
import { type FileRows, gaps, type Gap, reveal, type Row, type Win, windowFor } from "../shared/diff.ts";

export type CodeData = { inMr: boolean; kind: "def" | "file"; links: number[]; path: string; rows: Row[]; title: string; windows: Win[] };
export type CodeNodeT = Node<CodeData, "code">;
export type PillNodeT = Node<{ file: MrFile }, "pill">;
export type AnyNode = CodeNodeT | PillNodeT;

export type Shared = { mr: Mr; setStatus: (s: string) => void; setThreads: (f: (t: Thread[]) => Thread[]) => void; threads: Thread[] };
export const Ctx = createContext<Shared>(null as unknown as Shared);

export const WIDTH = 820;
const ROW_H = 18;

export async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  return body as T;
}

const post = <T,>(c: NewComment) =>
  getJson<T>("/api/comment", { body: JSON.stringify(c), headers: { "content-type": "application/json" }, method: "POST" });

const rowsCache = new Map<string, Promise<FileRows>>();
export function rowsFor(path: string): Promise<FileRows> {
  let p = rowsCache.get(path);
  if (!p) {
    p = getJson<FileRows>(`/api/rows?path=${encodeURIComponent(path)}`);
    p.catch(() => rowsCache.delete(path));
    rowsCache.set(path, p);
  }
  return p;
}

function freeSpot(nodes: AnyNode[], at: XYPosition, w: number, h: number): XYPosition {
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

const KEYWORDS = new Set(
  "as async await break case catch class const continue default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of private protected public readonly return static super switch this throw true try type typeof undefined var void while yield".split(
    " ",
  ),
);

function Code({ onPick, s }: { onPick?: (col: number, el: HTMLElement) => void; s: string }) {
  if (!onPick) return <>{s}</>;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*/g)) {
    if (KEYWORDS.has(m[0])) continue;
    const col = m.index;
    out.push(
      s.slice(last, col),
      <span className="id" key={col} onClick={(e) => onPick(col, e.currentTarget)}>
        {m[0]}
      </span>,
    );
    last = col + m[0].length;
  }
  out.push(s.slice(last));
  return <>{out}</>;
}

function Composer({ onCancel, onSubmit }: { onCancel: () => void; onSubmit: (text: string) => Promise<void> }) {
  const [text, setText] = useState("");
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
        placeholder="Comment on this line"
        value={text}
      />
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button disabled={busy} onClick={submit}>
          {busy ? "Posting…" : "Comment"}
        </button>
        <button onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function ThreadView({ thread }: { thread: Thread }) {
  const { setThreads } = useContext(Ctx);
  const [replying, setReplying] = useState(false);
  const reply = async (text: string) => {
    const note = await post<Note>({ text, threadId: thread.id });
    setThreads((ts) => ts.map((t) => (t.id === thread.id ? { ...t, notes: [...t.notes, note] } : t)));
    setReplying(false);
  };
  return (
    <div className={`thread nodrag${thread.resolved ? " resolved" : ""}`}>
      {thread.notes.map((n) => (
        <div className="note" key={n.id}>
          <span className="author">{n.author}</span> <span className="when">{new Date(n.createdAt).toLocaleString()}</span>
          <div className="body">{n.body}</div>
        </div>
      ))}
      {replying ? <Composer onCancel={() => setReplying(false)} onSubmit={reply} /> : <button onClick={() => setReplying(true)}>Reply</button>}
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

export function CodeNode({ data, id }: NodeProps<CodeNodeT>) {
  const { mr, setStatus, setThreads, threads } = useContext(Ctx);
  const flow = useReactFlow<AnyNode>();
  const updateInternals = useUpdateNodeInternals();
  const [composer, setComposer] = useState<number | null>(null);
  const file = mr.files.find((f) => f.path === data.path);
  const total = data.rows.length;

  useEffect(() => updateInternals(id), [composer, data.links, data.windows, id, threads, updateInternals]);

  async function open(row: number, col: number, el: HTMLElement) {
    const line = data.rows[row].n as number;
    setStatus(warm ? "Finding definition…" : "Loading TypeScript, the first lookup can take a minute…");
    try {
      const [def] = await getJson<Def[]>(`/api/def?path=${encodeURIComponent(data.path)}&line=${line}&col=${col}`);
      warm = true;
      if (!def) return setStatus("No definition found");
      if (def.path === data.path && def.line === line) return setStatus("Already at the definition");
      const target = `def:${def.path}:${def.line}`;
      if (!flow.getNode(target)) {
        const { rows } = await rowsFor(def.path);
        const win = windowFor(rows, def.line, def.endLine);
        const me = flow.getNode(id) as AnyNode;
        const rect = el.getBoundingClientRect();
        const at = { x: me.position.x + (me.measured?.width ?? WIDTH) + 80, y: flow.screenToFlowPosition({ x: rect.right, y: rect.top }).y - 40 };
        const position = freeSpot(flow.getNodes(), at, WIDTH, (win[1] - win[0] + 1) * ROW_H + 80);
        const inMr = mr.files.some((f) => f.path === def.path);
        flow.addNodes({ data: { inMr, kind: "def", links: [], path: def.path, rows, title: el.textContent ?? "", windows: [win] }, dragHandle: ".head", id: target, position, type: "code" });
      }
      flow.updateNodeData(id, (n) => {
        const links = (n.data as CodeData).links;
        return { links: links.includes(row) ? links : [...links, row] };
      });
      const edge = `${id}>${row}>${target}`;
      if (!flow.getEdge(edge)) setTimeout(() => flow.addEdges({ id: edge, markerEnd: { type: MarkerType.ArrowClosed }, source: id, sourceHandle: `r${row}`, target, zIndex: 1000 }));
      setStatus("");
    } catch (e) {
      setStatus((e as Error).message);
    }
  }

  const postThread = async (r: Row, text: string) => {
    const t = await post<Thread>({ n: r.n, o: r.o, path: data.path, text });
    setThreads((ts) => [...ts, t]);
    setComposer(null);
  };

  const pickable = /\.[cm]?[jt]sx?$/.test(data.path);
  const threadsAt = (r: Row) =>
    threads.filter((t) => t.path === data.path && (t.newLine !== null ? r.t !== "-" && r.n === t.newLine : r.t === "-" && r.o === t.oldLine));

  const body: ReactNode[] = [];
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
      body.push(
        <div className={`row ${r.t === "+" ? "add" : r.t === "-" ? "del" : "ctx"}`} key={i}>
          <span className="num">{r.o ?? ""}</span>
          <span className="num">{r.n ?? ""}</span>
          {file && (
            <button aria-label="Comment on line" className="plus" onClick={() => setComposer(i)}>
              +
            </button>
          )}
          <span className="code">
            {r.t}
            <Code onPick={pickable && r.n !== undefined ? (col, el) => open(i, col, el) : undefined} s={r.s} />
          </span>
          {data.links.includes(i) && <Handle id={`r${i}`} isConnectable={false} position={Position.Right} type="source" />}
        </div>,
        ...threadsAt(r).map((t) => <ThreadView key={t.id} thread={t} />),
      );
      if (composer === i) body.push(<Composer key="composer" onCancel={() => setComposer(null)} onSubmit={(text) => postThread(r, text)} />);
    }
  }

  return (
    <div className={`card ${data.kind}`}>
      {data.kind === "def" && <Handle isConnectable={false} position={Position.Left} type="target" />}
      <div className="head">
        {data.kind === "def" && <span className="title">{data.title}</span>}
        <span className="path">
          {data.path}
          {data.kind === "def" && `:${data.rows[data.windows[0]?.[0]]?.n ?? ""}`}
        </span>
        {file && data.kind === "file" && file.status !== "modified" && <span className="tag">{file.status}</span>}
        {data.kind === "def" && data.inMr && <span className="tag">in this MR</span>}
        {file && data.kind === "file" && (
          <span className="stat">
            <span className="plus-n">+{file.added}</span> <span className="minus-n">−{file.removed}</span>
          </span>
        )}
        {data.kind === "def" && (
          <button aria-label="Close" className="close nodrag" onClick={() => flow.deleteElements({ nodes: [{ id }] })}>
            ×
          </button>
        )}
      </div>
      <div className="body nodrag">{body}</div>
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
      flow.updateNode(id, { data: { inMr: true, kind: "file", links: [], path: f.path, rows, title: "", windows }, dragHandle: ".head", type: "code" } as Partial<AnyNode>);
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
