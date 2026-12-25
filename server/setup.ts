import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { STATE_DIR } from "./gitlab.ts";

/** How Edit reaches Rex on this machine: its CLI, the Mac app's AppleScript, or not at all. */
export type RexMode = "app" | "cli" | "none";
export type Setup = { rex: RexMode };

export const REX_APP = "/Applications/Rex.app";
const REX_CLI = `${REX_APP}/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`;
export const rexBin = process.env.REX_BIN_DIR ? path.join(process.env.REX_BIN_DIR, "rex") : existsSync(REX_CLI) ? REX_CLI : "rex";
const FILE = path.join(STATE_DIR, "setup.json");
const MODES: RexMode[] = ["app", "cli", "none"];

const works = (cmd: string, args: string[]) =>
  new Promise<boolean>((resolve) => {
    const child = spawn(cmd, args, { stdio: "ignore", timeout: 5000 });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });

async function detect(): Promise<Setup> {
  const app = process.platform === "darwin" && existsSync(REX_APP);
  return { rex: (await works(rexBin, ["--help"])) ? "cli" : app ? "app" : "none" };
}

export async function saveSetup(s: Setup) {
  await mkdir(STATE_DIR, { recursive: true });
  await writeFile(FILE, JSON.stringify(s, null, 2));
}

/** Detected once per machine and reused; `fresh` detects again. */
export async function loadSetup(fresh = false): Promise<Setup> {
  if (!fresh) {
    const saved = await readFile(FILE, "utf8").then(JSON.parse, () => null);
    if (MODES.includes(saved?.rex)) return saved as Setup;
  }
  const s = await detect();
  await saveSetup(s);
  console.log(`Setup: Edit reaches Rex via ${s.rex} (saved to ${FILE})`);
  return s;
}
