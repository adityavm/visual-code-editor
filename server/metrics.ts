import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { STATE_DIR } from "./gitlab.ts";

const FILE = path.join(STATE_DIR, "metrics.jsonl");

/** `first` marks the first call of an event per run, which pays TypeScript warm-up. */
export type Metric = { at: string; event: string; first: boolean; mr: string; ms: number; n?: number; ok: boolean };

const seen = new Set<string>();

export function record(m: Omit<Metric, "at" | "first">): void {
  const first = !seen.has(m.event);
  seen.add(m.event);
  const line = JSON.stringify({ at: new Date().toISOString(), first, ...m } satisfies Metric);
  mkdir(STATE_DIR, { recursive: true })
    .then(() => appendFile(FILE, `${line}\n`))
    .catch((e: Error) => console.error(`Couldn't save metric: ${e.message}`));
}

export async function timed<T>(event: string, mr: string, f: () => Promise<T>): Promise<T> {
  const start = performance.now();
  let ok = false;
  try {
    const out = await f();
    ok = true;
    return out;
  } finally {
    record({ event, mr, ms: Math.round(performance.now() - start), ok });
  }
}

const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor((xs.length * p) / 100))];

export function summarise(metrics: Metric[]): string {
  const groups = new Map<string, number[]>();
  const fails = new Map<string, number>();
  for (const m of metrics) {
    const key = `${m.event}${m.first ? " (cold)" : ""}`;
    if (!m.ok) fails.set(key, (fails.get(key) ?? 0) + 1);
    else groups.set(key, [...(groups.get(key) ?? []), m.ms]);
  }
  const rows = [...new Set([...groups.keys(), ...fails.keys()])].sort().map((k) => {
    const xs = (groups.get(k) ?? []).sort((a, b) => a - b);
    const ms = (v?: number) => (v === undefined ? "-" : `${v}ms`);
    return [k, String(xs.length), String(fails.get(k) ?? 0), ms(pct(xs, 50)), ms(pct(xs, 95)), ms(xs.at(-1))];
  });
  const all = [["event", "ok", "failed", "p50", "p95", "max"], ...rows];
  const widths = all[0].map((_, i) => Math.max(...all.map((r) => r[i].length)));
  return all.map((r) => r.map((c, i) => (i ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  ")).join("\n");
}

export async function stats(days: number): Promise<string> {
  const text = await readFile(FILE, "utf8").catch(() => "");
  const since = Date.now() - days * 86_400_000;
  const metrics = text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Metric)
    .filter((m) => Date.parse(m.at) >= since);
  return metrics.length ? summarise(metrics) : `No metrics in the last ${days} days`;
}
