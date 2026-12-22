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
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Mr, Thread } from "../shared/api.ts";
import { type AnyNode, CodeNode, Ctx, getJson, PillNode, WIDTH } from "./CodeNode.tsx";
import "./style.css";

const nodeTypes = { code: CodeNode, pill: PillNode };
const GAP = 60;

function initialNodes(mr: Mr): AnyNode[] {
  return mr.files.map((f): AnyNode => {
    const id = `file:${f.path}`;
    const position = { x: 0, y: 0 };
    if (f.minimised || !f.rows) return { data: { file: f }, id, position, type: "pill" };
    const data = { inMr: true, kind: "file" as const, links: [], path: f.path, rows: f.rows, title: "", windows: f.windows };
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

function App({ mr }: { mr: Mr }) {
  const [nodes, setNodes] = useState<AnyNode[]>(() => initialNodes(mr));
  const [edges, , onEdgesChange] = useEdgesState<Edge>([]);
  const [threads, setThreads] = useState<Thread[]>(mr.threads);
  const [status, setStatus] = useState("");
  const [ready, setReady] = useState(false);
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
    <Ctx.Provider value={{ mr, setStatus, setThreads, threads }}>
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
          {mr.files.length} files · <span className="plus-n">+{added}</span> <span className="minus-n">−{removed}</span>
        </span>
      </header>
      <ReactFlow
        className={ready ? "" : "pending"}
        colorMode="system"
        deleteKeyCode={null}
        edges={edges}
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
