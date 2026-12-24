import type { Edge, NodeChange } from "@xyflow/react";
import type { Link } from "../shared/api.ts";
import type { AnyNode } from "./CodeNode.tsx";

/** Shrinking pulls the cards below back up too. */
export function pushDown(prev: AnyNode[], next: AnyNode[], changes: NodeChange<AnyNode>[]): AnyNode[] {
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
export function autoEdges(nodes: AnyNode[], links: Map<string, Link[]>, explicit: Edge[]): Edge[] {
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
export function collapse(edges: Edge[], reviewed: Set<string>): Edge[] {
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
