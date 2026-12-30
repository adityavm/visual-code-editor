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
import { foldBodies } from "../shared/diff.ts";
import { autoEdges, collapse, pushDown } from "./canvas.ts";
import { type AnyNode, CodeNode, Ctx, getJson, PillNode, RefsNode, WIDTH } from "./CodeNode.tsx";
import "./style.css";

const nodeTypes = { code: CodeNode, pill: PillNode, refs: RefsNode };
const GAP = 60;

function initialNodes(mr: Mr): AnyNode[] {
  return mr.files.map((f): AnyNode => {
    const id = `file:${f.path}`;
    const position = { x: 0, y: 0 };
    if (f.minimised || !f.rows) return { data: { file: f }, id, position, type: "pill" };
    const data = { fns: f.fns, inMr: true, kind: "file" as const, path: f.path, reviewed: f.reviewed, rows: f.rows, title: "", windows: f.windows };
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

function Branch({ name }: { name: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(name).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  return (
    <button className={`branch${copied ? " copied" : ""}`} onClick={copy} title="Copy branch name" type="button">
      {copied ? "copied ✓" : name}
    </button>
  );
}

function App({ mr }: { mr: Mr }) {
  const [nodes, setNodes] = useState<AnyNode[]>(() => initialNodes(mr));
  const [edges, , onEdgesChange] = useEdgesState<Edge>([]);
  const [threads, setThreads] = useState<Thread[]>(mr.threads);
  const [status, setStatus] = useState("");
  const [ready, setReady] = useState(false);
  const [folded, setFolded] = useState(false);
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
  const hasFns = mr.files.some((f) => f.fns?.length);
  const toggleFns = () => {
    setNodes((ns) => ns.map((n) => (n.type === "code" && n.data.fns?.length ? { ...n, data: { ...n.data, windows: foldBodies(n.data.windows, n.data.fns, !folded) } } : n)));
    setFolded(!folded);
  };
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
          {mr.author} · <Branch name={mr.sourceBranch} /> → <Branch name={mr.targetBranch} />
        </span>
        <span className="status">{status}</span>
        {hasFns && (
          <button className="link" onClick={toggleFns} title={folded ? "Expand every function body" : "Collapse every function body"} type="button">
            {folded ? "Expand functions" : "Collapse functions"}
          </button>
        )}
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
