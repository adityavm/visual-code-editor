import { parentPort, workerData } from "node:worker_threads";
import { definitions } from "./defs.ts";

const { all, root, seed, tree } = workerData as { all: boolean; root: string; seed: string[]; tree: string };
const defs = definitions(root, Promise.resolve(tree), seed, all);

parentPort?.on("message", async ({ args, id, method }: { args: never[]; id: number; method: "find" | "links" | "refs" }) => {
  try {
    parentPort?.postMessage({ id, result: await (defs[method] as (...a: never[]) => Promise<unknown>)(...args) });
  } catch (e) {
    parentPort?.postMessage({ error: (e as Error).message, id });
  }
});
