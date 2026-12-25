import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  type Connection as FlowConnection,
  ConnectionMode,
  Controls,
  type Edge,
  MiniMap,
  type NodeChange,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useReactFlow,
  type Viewport,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Link, Mem, Thread } from "../shared/api.ts";
import { merge, type Row, type Win } from "../shared/diff.ts";
import type { Bookmark, Connection, End, Session, SessionInfo } from "../shared/explore.ts";
import { type Match, rank } from "../shared/fuzzy.ts";
import { autoEdges, collapse, pushDown } from "./canvas.ts";
import { type AnyNode, CodeNode, type CodeNodeT, Composer, Ctx, type Explore, forgetRows, freeSpot, getJson, isScript, RefsNode, ROW_H, rowsFor, WIDTH } from "./CodeNode.tsx";
import "./style.css";

type Info = { editor: boolean; name: string };

const nodeTypes = { code: CodeNode, refs: RefsNode };
const NO_THREADS: Thread[] = [];
const post = <T,>(url: string, body: unknown) =>
  getJson<T>(url, { body: JSON.stringify(body), headers: { "content-type": "application/json" }, method: "POST" });
const fileId = (p: string) => `file:${p}`;

const boxHeight = (windows: Win[]) => windows.reduce((h, [a, b]) => h + (b - a + 1) * ROW_H + 26, 60);

type Changes = { base: string; files: { added: number; path: string; removed: number; skip: string | null }[]; sha: string };

function around(rows: Row[], line: number): Win {
  const at = Math.max(0, rows.findIndex((r) => r.n === line));
  return [Math.max(0, at - 10), Math.min(rows.length - 1, at + 30)];
}

function Hits({ m }: { m: Match }) {
  const out: ReactNode[] = [];
  const hit = new Set(m.hits);
  for (let i = 0; i < m.path.length; i++) out.push(hit.has(i) ? <em key={i}>{m.path[i]}</em> : m.path[i]);
  return <>{out}</>;
}

function Picker({ files, onClose, onPick }: { files: string[]; onClose: () => void; onPick: (p: string) => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const hits = useMemo(() => (q ? rank(q, files) : files.slice(0, 50).map((path) => ({ hits: [], path, score: 0 }))), [files, q]);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setAt((i) => Math.max(0, Math.min(hits.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter" && hits[at]) onPick(hits[at].path);
    else if (e.key === "Escape") onClose();
  };
  return (
    <div className="overlay" onPointerDown={onClose}>
      <div className="picker" onPointerDown={(e) => e.stopPropagation()}>
        <input autoFocus onChange={(e) => (setQ(e.target.value), setAt(0))} onKeyDown={key} placeholder="Open file" value={q} />
        <div className="hits" ref={list}>
          {hits.map((m, i) => (
            <div className={`hit${i === at ? " on" : ""}`} key={m.path} onClick={() => onPick(m.path)} onMouseEnter={() => setAt(i)}>
              <Hits m={m} />
            </div>
          ))}
          {!hits.length && <div className="hit">No matching files</div>}
        </div>
        <div className="foot">↑↓ move · Enter open · Esc close · {files.length.toLocaleString()} files</div>
      </div>
    </div>
  );
}

type PanelProps = { bookmarks: Bookmark[]; connections: Connection[]; onClose: () => void; onConnection: (c: Connection) => void; onGo: (e: End) => void };

function Panel({ bookmarks, connections, onClose, onConnection, onGo }: PanelProps) {
  const at = (e: End, end?: number) => `${e.path.split("/").pop()}:${e.line}${end && end !== e.line ? `–${end}` : ""}`;
  return (
    <aside className="panel nowheel">
      <div className="panel-head">
        Bookmarks · {bookmarks.length}
        <button aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      {bookmarks.map((b) => (
        <div className="item" key={b.id} onClick={() => onGo(b)} title={b.path}>
          <div className="where">
            {at(b, b.end)}
            {b.deleted && <span className="flag"> · line deleted</span>}
          </div>
          {b.comment}
        </div>
      ))}
      {!bookmarks.length && <div className="item muted">Select line numbers in a file to bookmark them</div>}
      <div className="panel-head">Connections · {connections.length}</div>
      {connections.map((c) => (
        <div className="item" key={c.id} onClick={() => onConnection(c)} title={`${c.from.path} → ${c.to.path}`}>
          <div className="where">
            {at(c.from)} → {at(c.to)}
            {(c.from.deleted || c.to.deleted) && <span className="flag"> · line deleted</span>}
          </div>
          {c.comment}
        </div>
      ))}
      {!connections.length && <div className="item muted">Drag from a line&apos;s dot to a line in another file</div>}
    </aside>
  );
}

function strip(n: AnyNode): unknown {
  const { dragHandle, id, position, type } = n;
  if (n.type !== "code") return { data: n.data, dragHandle, id, position, type };
  const { base, collapsed, inMr, kind, path, title, windows } = n.data;
  return { data: { base, collapsed, inMr, kind, path, title, windows }, dragHandle, id, position, type };
}

function Memory() {
  const [m, setM] = useState<Mem | null>(null);
  useEffect(() => {
    const poll = () => getJson<Mem>("/api/memory").then(setM, () => setM(null));
    poll();
    const t = setInterval(poll, 3000);
    return () => clearInterval(t);
  }, []);
  if (!m?.limit) return null;
  const ratio = m.used / m.limit;
  /* Muted while under half the cap, then shades through gold to love as it fills. */
  const heat = Math.max(0, Math.min(1, (ratio - 0.5) / 0.4));
  const color = heat < 0.5 ? `color-mix(in oklab, var(--gold) ${heat * 200}%, var(--muted))` : `color-mix(in oklab, var(--love) ${(heat - 0.5) * 200}%, var(--gold))`;
  return (
    <span className="mem" style={{ color }} title={`TypeScript heap: ${(m.used / 2 ** 30).toFixed(1)} of ${(m.limit / 2 ** 30).toFixed(1)} GB`}>
      {Math.round(ratio * 100)}%
    </span>
  );
}

function App({ info }: { info: Info }) {
  const flow = useReactFlow<AnyNode>();
  const [nodes, setNodes] = useState<AnyNode[]>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [links, setLinksMap] = useState(() => new Map<string, Link[]>());
  const setLinks = useCallback((id: string, l: Link[]) => setLinksMap((m) => new Map(m).set(id, l)), []);
  const [imports, setImports] = useState(() => new Map<string, string[]>());
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [session, setSession] = useState<{ id: string; name: string } | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [files, setFiles] = useState<string[] | null>(null);
  const [panel, setPanel] = useState(false);
  const [pending, setPending] = useState<{ from: End; to: End } | null>(null);
  const [editing, setEditing] = useState<Connection | null>(null);
  const [lit, setLit] = useState<Edge | null>(null);
  const [status, setStatus] = useState("");
  const [moved, setMoved] = useState(0);
  const [ready, setReady] = useState(false);
  const viewport = useRef<Viewport | undefined>(undefined);
  const loading = useRef(true);

  const snapshot = (): Session | null =>
    session && { bookmarks, connections, id: session.id, layout: { edges, nodes: nodes.map(strip), viewport: viewport.current }, name: session.name, updated: "" };
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const save = useCallback(async () => {
    const s = latest.current();
    if (s && !loading.current) await post("/api/session", s).catch((e: Error) => setStatus(e.message));
  }, []);

  const fetchImports = useCallback((p: string) => {
    if (!isScript(p)) return;
    getJson<string[]>(`/api/imports?path=${encodeURIComponent(p)}`).then(
      (list) => setImports((m) => new Map(m).set(p, list)),
      () => undefined,
    );
  }, []);

  const load = useCallback(
    async (id: string) => {
      loading.current = true;
      forgetRows();
      const s = await getJson<Session>(`/api/session?id=${id}`);
      const restored: AnyNode[] = [];
      for (const raw of s.layout.nodes as AnyNode[]) {
        if (raw.type !== "code") {
          restored.push(raw);
          continue;
        }
        const rows = await rowsFor(raw.data.path, raw.data.base).then(
          (r) => r.rows,
          () => null,
        );
        if (!rows) continue;
        const last = rows.length - 1;
        const windows = raw.data.windows.map(([a, b]): Win => [Math.min(a, last), Math.min(b, last)]).filter(([a, b]) => a <= b);
        restored.push({ ...raw, data: { ...raw.data, rows, windows: windows.length || last < 0 ? windows : [[0, Math.min(59, last)]] } });
      }
      setLinksMap(new Map());
      setImports(new Map());
      setNodes(restored);
      setEdges(s.layout.edges as Edge[]);
      setBookmarks(s.bookmarks);
      setConnections(s.connections);
      setSession({ id: s.id, name: s.name });
      viewport.current = s.layout.viewport;
      for (const n of restored) if (n.type === "code" && n.data.kind === "file") fetchImports(n.data.path);
      if (s.layout.viewport) flow.setViewport(s.layout.viewport);
      requestAnimationFrame(() => ((loading.current = false), setReady(true)));
    },
    [fetchImports, flow, setEdges],
  );

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      let list = await getJson<SessionInfo[]>("/api/sessions");
      if (!list.length) list = [await post<SessionInfo>("/api/sessions", { name: "Session 1" })];
      setSessions(list);
      await load(list[0].id);
    })().catch((e: Error) => setStatus(e.message));
  }, [load]);

  useEffect(() => {
    if (!session || loading.current) return;
    const t = setTimeout(save, 800);
    return () => clearTimeout(t);
  }, [bookmarks, connections, edges, moved, nodes, save, session]);

  /* Edits made in an editor move bookmarks server-side; reloading picks them up. */
  useEffect(() => {
    const onFocus = () => session && save().then(() => load(session.id));
    addEventListener("focus", onFocus);
    return () => removeEventListener("focus", onFocus);
  }, [load, save, session]);

  const focus = useCallback(
    (id: string, line?: number) => {
      const n = flow.getNode(id) as CodeNodeT | undefined;
      if (!n) return;
      const idx = line ? n.data.rows.findIndex((r) => r.n === line) : -1;
      let y = 0;
      for (const [a, b] of n.data.windows) y += idx >= a ? (Math.min(idx, b) - a + 1) * ROW_H + 26 : 0;
      flow.setCenter(n.position.x + WIDTH / 2, n.position.y + (idx >= 0 ? y : Math.min(300, (n.measured?.height ?? 300) / 2)), { duration: 300, zoom: Math.max(flow.getZoom(), 0.8) });
    },
    [flow],
  );

  const openFile = useCallback(
    async (path: string, line?: number, base?: string, at?: XYPosition) => {
      const id = fileId(path);
      const have = flow.getNode(id) as CodeNodeT | undefined;
      try {
        if (have && base !== undefined && base !== (have.data.base ?? "")) {
          const fr = await rowsFor(path, base);
          flow.updateNodeData(id, { base, rows: fr.rows, windows: fr.rows.length ? [[0, fr.rows.length - 1]] : [] });
          return;
        }
        if (have) {
          const idx = line ? have.data.rows.findIndex((r) => r.n === line) : -1;
          if (idx >= 0 && !have.data.windows.some(([a, b]) => a <= idx && idx <= b)) flow.updateNodeData(id, { windows: merge([...have.data.windows, around(have.data.rows, line as number)]) });
          return setTimeout(() => focus(id, line), 50);
        }
        const fr = await rowsFor(path, base);
        const { rows } = fr;
        const last = rows.length - 1;
        const windows: Win[] = last < 0 ? [] : [[0, last]];
        const c = flow.screenToFlowPosition({ x: innerWidth / 2, y: innerHeight / 3 });
        const position = at ?? freeSpot(flow.getNodes(), { x: c.x - WIDTH / 2, y: c.y }, WIDTH, boxHeight(windows));
        flow.addNodes({ data: { base, inMr: false, kind: "file", path, rows, title: "", windows }, dragHandle: ".head", id, position, type: "code" });
        fetchImports(path);
        if (!at) setTimeout(() => focus(id, line), 50);
      } catch (e) {
        setStatus((e as Error).message);
      }
    },
    [fetchImports, flow, focus],
  );

  const [picking, setPicking] = useState(false);
  const openPicker = useCallback(() => {
    setPicking(true);
    getJson<string[]>("/api/files").then(setFiles, (e: Error) => setStatus(e.message));
  }, []);

  const openChanges = async () => {
    setStatus("Diffing against master…");
    try {
      const c = await getJson<Changes>("/api/changes");
      const open = c.files.filter((f) => !f.skip);
      const right = Math.max(0, ...flow.getNodes().map((n) => n.position.x + (n.measured?.width ?? WIDTH) + 200));
      const heights = [0, 0, 0];
      for (const f of open) {
        const fr = await rowsFor(f.path, c.sha).catch(() => null);
        if (!fr) continue;
        const col = heights.indexOf(Math.min(...heights));
        await openFile(f.path, undefined, c.sha, { x: right + col * (WIDTH + 60), y: heights[col] });
        heights[col] += boxHeight([[0, fr.rows.length - 1]]) + 60;
      }
      const skipped = c.files.length - open.length;
      setStatus(`${open.length} files changed since ${c.base}${skipped ? `, ${skipped} generated or binary not opened` : ""}`);
      setTimeout(() => flow.fitView({ duration: 300, maxZoom: 1, nodes: open.map((f) => ({ id: fileId(f.path) })) }), 400);
    } catch (e) {
      setStatus((e as Error).message);
    }
  };

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.key === "p") e.preventDefault(), openPicker();
      if (e.key === "b") e.preventDefault(), setPanel((p) => !p);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [openPicker]);

  const visibleKey = nodes.map((n) => (n.type === "code" ? `${n.id}:${n.data.windows.join(";")}:${n.data.rows.length}` : n.id)).join("|");
  const auto = useMemo(() => autoEdges(nodes, links, edges), [visibleKey, links, edges]);
  const importEdges = useMemo((): Edge[] => {
    const cards = nodes.filter((n): n is CodeNodeT => n.type === "code" && n.data.kind === "file");
    const open = new Set(cards.map((n) => n.data.path));
    return cards.flatMap((n) =>
      (imports.get(n.data.path) ?? [])
        .filter((p) => open.has(p) && p !== n.data.path)
        .map((p) => ({ className: "imp", focusable: false, id: `imp:${n.data.path}>${p}`, selectable: false, source: n.id, sourceHandle: "imp-out", target: fileId(p), targetHandle: "imp-in" })),
    );
  }, [visibleKey, imports]);
  const connEdges = useMemo((): Edge[] => {
    const handle = (e: End, row: "r" | "t", head: "in" | "out") => {
      const n = nodes.find((x) => x.id === fileId(e.path)) as CodeNodeT | undefined;
      if (!n) return null;
      const idx = n.data.rows.findIndex((r) => r.n === e.line);
      const shown = idx >= 0 && n.data.windows.some(([a, b]) => a <= idx && idx <= b);
      return { handle: shown ? `${row}${idx}` : head, node: n.id };
    };
    return connections.flatMap((c) => {
      const [a, b] = [handle(c.from, "r", "out"), handle(c.to, "t", "in")];
      if (!a || !b) return [];
      const stale = c.from.deleted || c.to.deleted;
      return [{ className: `conn${stale ? " stale" : ""}`, data: { id: c.id }, id: `conn:${c.id}`, label: c.comment, source: a.node, sourceHandle: a.handle, target: b.node, targetHandle: b.handle, zIndex: 1000 }];
    });
  }, [visibleKey, connections]);
  const collapsedKey = nodes.flatMap((n) => (n.type === "code" && n.data.collapsed ? [n.id] : [])).join("|");
  const allEdges = useMemo(
    () => collapse([...edges, ...auto, ...importEdges, ...connEdges], new Set(collapsedKey.split("|"))),
    [auto, collapsedKey, connEdges, edges, importEdges],
  );
  const shownEdges = useMemo(() => (lit ? allEdges.map((e) => (e.id === lit.id ? { ...e, className: `${e.className ?? ""} lit`, zIndex: 1001 } : e)) : allEdges), [allEdges, lit]);
  const shownNodes = useMemo(() => (lit ? nodes.map((n) => (n.id === lit.source || n.id === lit.target ? { ...n, className: "lit" } : n)) : nodes), [lit, nodes]);
  const handles = useMemo(() => {
    const m = new Map<string, Set<string>>();
    const add = (id: string, h?: string | null) => h && m.set(id, (m.get(id) ?? new Set()).add(h));
    for (const e of allEdges) add(e.source, e.sourceHandle), add(e.target, e.targetHandle);
    return m;
  }, [allEdges]);

  const explore = useMemo(
    (): Explore => ({
      bookmarks,
      edit: info.editor ? (path, line) => void post("/api/edit", { line, path }).catch((e: Error) => setStatus(e.message)) : null,
      goto: (path, line) => void openFile(path, line),
      removeBookmark: (id) => setBookmarks((bs) => bs.filter((b) => b.id !== id)),
      saveBookmark: (b) => setBookmarks((bs) => [...bs.filter((x) => x.id !== b.id), b]),
    }),
    [bookmarks, info.editor, openFile],
  );
  const shared = useMemo(() => ({ explore, handles, mr: null, setLinks, setStatus, setThreads: () => undefined, threads: NO_THREADS }), [explore, handles, setLinks]);

  const endOf = (node: string, handle?: string | null): End | null => {
    const n = flow.getNode(node);
    const m = handle && /^[rt](\d+)$/.exec(handle);
    const line = n?.type === "code" && m ? n.data.rows[Number(m[1])]?.n : undefined;
    return n?.type === "code" && line ? { line, path: n.data.path } : null;
  };
  const onConnect = (c: FlowConnection) => {
    const [from, to] = [endOf(c.source, c.sourceHandle), endOf(c.target, c.targetHandle)];
    if (from && to) setPending({ from, to });
    else setStatus("Connect two lines of code");
  };

  const newSession = async () => {
    const name = prompt("Session name", `Session ${sessions.length + 1}`);
    if (name === null) return;
    await save();
    const s = await post<SessionInfo>("/api/sessions", { name });
    setSessions(await getJson<SessionInfo[]>(`/api/sessions?keep=${s.id}`));
    await load(s.id);
  };
  const switchTo = async (id: string) => {
    await save();
    setSessions(await getJson<SessionInfo[]>(`/api/sessions?keep=${encodeURIComponent(id)}`));
    await load(id);
  };
  const rename = () => {
    const name = session && prompt("Rename session", session.name)?.trim();
    if (!session || !name) return;
    setSession({ ...session, name });
    setSessions((l) => l.map((s) => (s.id === session.id ? { ...s, name } : s)));
  };

  const removeSession = async () => {
    if (!session) return;
    const count = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? "" : "s"}`] : []);
    const marks = [...count(bookmarks.length, "bookmark"), ...count(connections.length, "connection")].join(" and ");
    const lose = marks ? ` and its ${marks}` : "";
    if (!confirm(`Delete session "${session.name}"${lose}? This can't be undone.`)) return;
    loading.current = true;
    try {
      await post("/api/session/delete", { id: session.id });
      let list = await getJson<SessionInfo[]>("/api/sessions");
      if (!list.length) list = [await post<SessionInfo>("/api/sessions", { name: "Session 1" })];
      setSessions(list);
      await load(list[0].id);
    } catch (e) {
      loading.current = false;
      setStatus((e as Error).message);
    }
  };

  const onNodesChange = useCallback((changes: NodeChange<AnyNode>[]) => setNodes((ns) => pushDown(ns, applyNodeChanges(changes, ns), changes)), []);

  return (
    <Ctx.Provider value={shared}>
      <header>
        <span className="repo">{info.name}</span>
        <select aria-label="Session" onChange={(e) => (e.target.value === "new" ? newSession() : switchTo(e.target.value))} value={session?.id ?? ""}>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          <option value="new">New session…</option>
        </select>
        <button className="link" onClick={rename}>
          Rename
        </button>
        <button className="link" onClick={removeSession}>
          Delete
        </button>
        <span className="status">{status}</span>
        <button className="link" onClick={openPicker}>
          Open file <kbd>⌘P</kbd>
        </button>
        <button className="link" onClick={() => setPanel((p) => !p)}>
          Bookmarks <kbd>⌘B</kbd>
        </button>
        <Memory />
        <button className="link" onClick={openChanges}>
          Changes vs master
        </button>
      </header>
      <ReactFlow
        colorMode="system"
        connectionMode={ConnectionMode.Loose}
        deleteKeyCode={null}
        edges={shownEdges}
        maxZoom={2}
        minZoom={0.05}
        nodes={shownNodes}
        nodeTypes={nodeTypes}
        onConnect={onConnect}
        onEdgeClick={(_, e) => setLit((l) => (l?.id === e.id ? null : e))}
        onEdgeDoubleClick={(_, e) => e.id.startsWith("conn:") && setEditing(connections.find((c) => `conn:${c.id}` === e.id) ?? null)}
        onPaneClick={() => setLit(null)}
        onEdgesChange={onEdgesChange}
        onMoveEnd={(_, vp) => ((viewport.current = vp), setMoved((m) => m + 1))}
        onNodesChange={onNodesChange}
        panOnScroll
        proOptions={{ hideAttribution: true }}
        zoomOnPinch
      >
        <Background variant={BackgroundVariant.Dots} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable />
      </ReactFlow>
      {!nodes.length && ready && (
        <div className="empty">
          Press <kbd>⌘P</kbd> to open a file
        </div>
      )}
      {panel && (
        <Panel
          bookmarks={[...bookmarks].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)}
          connections={connections}
          onClose={() => setPanel(false)}
          onConnection={async (c) => {
            await openFile(c.from.path, c.from.line);
            await openFile(c.to.path, c.to.line);
          }}
          onGo={(e) => openFile(e.path, e.line)}
        />
      )}
      {picking && (
        <Picker
          files={files ?? []}
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setPicking(false);
            openFile(p);
          }}
        />
      )}
      {(pending || editing) && (
        <div className="overlay" onPointerDown={() => (setPending(null), setEditing(null))}>
          <div className="dialog" onPointerDown={(e) => e.stopPropagation()}>
            <div className="where">
              {(pending ?? editing)?.from.path}:{(pending ?? editing)?.from.line} → {(pending ?? editing)?.to.path}:{(pending ?? editing)?.to.line}
            </div>
            <Composer
              initial={editing?.comment}
              label={editing ? "Save" : "Connect"}
              onCancel={() => (setPending(null), setEditing(null))}
              onSubmit={(comment) => {
                if (pending) setConnections((cs) => [...cs, { comment, id: crypto.randomUUID(), ...pending }]);
                if (editing) setConnections((cs) => cs.map((c) => (c.id === editing.id ? { ...c, comment } : c)));
                setPending(null);
                setEditing(null);
              }}
              placeholder="Why are these lines connected?"
            />
            {editing && (
              <button className="danger" onClick={() => (setConnections((cs) => cs.filter((c) => c.id !== editing.id)), setEditing(null))}>
                Delete connection
              </button>
            )}
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

const root = document.getElementById("root") as HTMLElement;
getJson<Info>("/api/info").then(
  (info) => {
    document.title = `${info.name} · code-canvas`;
    createRoot(root).render(
      <ReactFlowProvider>
        <App info={info} />
      </ReactFlowProvider>,
    );
  },
  (e: Error) => (root.textContent = `Couldn't start: ${e.message}`),
);
