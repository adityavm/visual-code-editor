import { parentPort, workerData } from "node:worker_threads";
import { definitions, extractTree } from "./defs.ts";

const { root, seed, sha } = workerData as { root: string; seed: string[]; sha: string };
const tree = extractTree(root, sha);
tree.catch((e: Error) => console.error(`Couldn't unpack head commit: ${e.message}`));
const defs = definitions(root, tree, seed);

parentPort?.on("message", async ({ args, id, method }: { args: never[]; id: number; method: "find" | "links" }) => {
  try {
    parentPort?.postMessage({ id, result: await (defs[method] as (...a: never[]) => Promise<unknown>)(...args) });
  } catch (e) {
    parentPort?.postMessage({ error: (e as Error).message, id });
  }
});
