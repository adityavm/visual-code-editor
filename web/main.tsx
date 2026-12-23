import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  MiniMap,
  type NodeChange,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesInitialized,
  useReactFlow,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Link, Mr, Thread } from "../shared/api.ts";
import { type AnyNode, CodeNode, Ctx, getJson, PillNode, RefsNode, WIDTH } from "./CodeNode.tsx";
import "./style.css";

const nodeTypes = { code: CodeNode, pill: PillNode, refs: RefsNode };
const GAP = 60;

function initialNodes(mr: Mr): AnyNode[] {
  return mr.files.map((f): AnyNode => {
    const id = `file:${f.path}`;
    const position = { x: 0, y: 0 };
    if (f.minimised || !f.rows) return { data: { file: f }, id, position, type: "pill" };
    const data = { inMr: true, kind: "file" as const, path: f.path, reviewed: f.reviewed, rows: f.rows, title: "", windows: f.windows };
    return { data, dragHandle: ".head", id, position, type: "code" };
  });
}

function layout(nodes: AnyNode[]): AnyNode[] {
  const cards = nodes.filter((n) => n.type === "code");
  const cols = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(cards.length))));
  const heights = Array<number>(cols).fill(0);
  const pos = new Map<string, XYPosition>();
  for (const n of cards) {
    const c = heights.indexOf(Math.min(...heights));
    pos.set(n.id, { x: c * (WIDTH + GAP), y: heights[c] });
    heights[c] += (n.measured?.height ?? 0) + GAP;
  }
  let y = 0;
  for (const n of nodes.filter((n) => n.type === "pill")) {
    pos.set(n.id, { x: cols * (WIDTH + GAP), y });
    y += (n.measured?.height ?? 0) + 12;
  }
  return nodes.map((n) => ({ ...n, position: pos.get(n.id) ?? n.position }));
}

/** Shrinking pulls the cards below back up too. */
function pushDown(prev: AnyNode[], next: AnyNode[], changes: NodeChange<AnyNode>[]): AnyNode[] {
  for (const c of changes) {
    if (c.type !== "dimensions" || !c.dimensions) continue;
    const before = prev.find((n) => n.id === c.id)?.measured?.height;
    const me = next.find((n) => n.id === c.id);
    const delta = before && me ? c.dimensions.height - before : 0;
    if (!me || !delta) continue;
    const [x0, x1] = [me.position.x, me.position.x + (me.measured?.width ?? 0)];
    next = next.map((n) =>
      n !== me && n.position.y > me.position.y && n.position.x < x1 && n.position.x + (n.measured?.width ?? 0) > x0
        ? { ...n, position: { ...n.position, y: n.position.y + delta } }
        : n,
    );
  }
  return next;
}

/** Usage → definition name line when both show in different cards; drawn under cards to cut clutter. */
function autoEdges(nodes: AnyNode[], links: Map<string, Link[]>, explicit: Edge[]): Edge[] {
  const byPath = new Map<string, { id: string; rowOf: Map<number, number> }[]>();
  const rowsOf = new Map<string, Map<number, number>>();
  for (const n of nodes) {
    if (n.type !== "code") continue;
    const rowOf = new Map<number, number>();
    for (const [a, b] of n.data.windows)
      for (let i = a; i <= b; i++) {
        const line = n.data.rows[i].n;
        if (line !== undefined) rowOf.set(line, i);
      }
    rowsOf.set(n.id, rowOf);
    byPath.set(n.data.path, [...(byPath.get(n.data.path) ?? []), { id: n.id, rowOf }]);
  }
  const clicked = new Set(explicit.map((e) => `${e.source}>${e.target}`));
  const out = new Map<string, Edge>();
  for (const [source, list] of links) {
    const sourceRows = rowsOf.get(source);
    for (const { def, line } of sourceRows ? list : []) {
      const r = sourceRows?.get(line);
      for (const target of r === undefined ? [] : (byPath.get(def.path) ?? [])) {
        const j = target.rowOf.get(def.nameLine);
        /* ponytail: one edge per definition per card (first usage); fan out to every usage if wanted. */
        const key = `${source}>${target.id}:${j}`;
        if (j === undefined || target.id === source || clicked.has(`${source}>${target.id}`) || out.has(key)) continue;
        out.set(key, { className: "auto", focusable: false, id: `auto:${key}`, selectable: false, source, sourceHandle: `r${r}`, target: target.id, targetHandle: `t${j}` });
      }
    }
  }
  return [...out.values()];
}

/** Reviewed cards hide their rows, so their edges move to the header. */
function collapse(edges: Edge[], reviewed: Set<string>): Edge[] {
  const seen = new Set<string>();
  return edges.flatMap((e) => {
    const sourceHandle = reviewed.has(e.source) ? "out" : e.sourceHandle;
    const targetHandle = reviewed.has(e.target) ? "in" : e.targetHandle;
    const key = `${e.source}:${sourceHandle}>${e.target}:${targetHandle}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...e, sourceHandle, targetHandle }];
  });
}

function App({ mr }: { mr: Mr }) {
  const [nodes, setNodes] = useState<AnyNode[]>(() => initialNodes(mr));
  const [edges, , onEdgesChange] = useEdgesState<Edge>([]);
  const [threads, setThreads] = useState<Thread[]>(mr.threads);
  const [status, setStatus] = useState("");
  const [ready, setReady] = useState(false);
  const [links, setLinksMap] = useState(() => new Map<string, Link[]>());
  const setLinks = useCallback((id: string, l: Link[]) => setLinksMap((m) => new Map(m).set(id, l)), []);
  const visibleKey = nodes.map((n) => (n.type === "code" ? `${n.id}:${n.data.windows.join(";")}` : "")).join("|");
  const reviewedKey = nodes.flatMap((n) => (n.type === "code" && n.data.reviewed ? [n.id] : [])).join("|");
  const cards = nodes.filter((n) => n.type === "code" && n.data.kind === "file");
  const reviewed = cards.filter((n) => n.type === "code" && n.data.reviewed).length;
  /* Keyed on windows, not nodes, so dragging doesn't recompute. */
  const auto = useMemo(() => autoEdges(nodes, links, edges), [visibleKey, links, edges]);
  const allEdges = useMemo(() => collapse([...edges, ...auto], new Set(reviewedKey.split("|"))), [edges, auto, reviewedKey]);
  const handles = useMemo(() => {
    const m = new Map<string, Set<string>>();
    const add = (id: string, h?: string | null) => h && m.set(id, (m.get(id) ?? new Set()).add(h));
    for (const e of allEdges) add(e.source, e.sourceHandle), add(e.target, e.targetHandle);
    return m;
  }, [allEdges]);
  const shared = useMemo(() => ({ handles, mr, setLinks, setStatus, setThreads, threads }), [handles, mr, setLinks, threads]);
  const initialized = useNodesInitialized();
  const { fitView } = useReactFlow();

  useEffect(() => {
    if (!initialized || ready) return;
    setNodes(layout);
    setReady(true);
    setTimeout(() => fitView({ maxZoom: 1 }));
  }, [fitView, initialized, ready]);

  const onNodesChange = useCallback((changes: NodeChange<AnyNode>[]) => setNodes((ns) => pushDown(ns, applyNodeChanges(changes, ns), changes)), []);
  const added = mr.files.reduce((s, f) => s + f.added, 0);
  const removed = mr.files.reduce((s, f) => s + f.removed, 0);

  return (
    <Ctx.Provider value={shared}>
      <header>
        <a href={mr.webUrl} rel="noreferrer" target="_blank">
          !{mr.iid}
        </a>
        <span className="mr-title">{mr.title}</span>
        <span className="muted">
          {mr.author} · {mr.sourceBranch} → {mr.targetBranch}
        </span>
        <span className="status">{status}</span>
        <span className="muted">
          {reviewed}/{cards.length} reviewed · {mr.files.length} files · <span className="plus-n">+{added}</span> <span className="minus-n">−{removed}</span>
        </span>
      </header>
      <ReactFlow
        className={ready ? "" : "pending"}
        colorMode="system"
        deleteKeyCode={null}
        edges={allEdges}
        maxZoom={2}
        minZoom={0.05}
        nodes={nodes}
        nodeTypes={nodeTypes}
        onEdgesChange={onEdgesChange}
        onNodesChange={onNodesChange}
        panOnScroll
        zoomOnPinch
      >
        <Background variant={BackgroundVariant.Dots} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </Ctx.Provider>
  );
}

const root = document.getElementById("root") as HTMLElement;
getJson<Mr>("/api/mr").then(
  (mr) => {
    document.title = `!${mr.iid} ${mr.title}`;
    createRoot(root).render(
      <ReactFlowProvider>
        <App mr={mr} />
      </ReactFlowProvider>,
    );
  },
  (e: Error) => (root.textContent = `Couldn't load the MR: ${e.message}`),
);
