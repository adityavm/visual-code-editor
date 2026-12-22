import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import type { Def } from "../shared/api.ts";

/** Cached per sha under tmpdir, so reruns skip the unpack. */
export async function extractTree(root: string, sha: string): Promise<string> {
  const dir = path.join(os.tmpdir(), "mr-canvas", sha);
  if (existsSync(path.join(dir, ".done"))) return dir;
  await mkdir(dir, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const git = spawn("git", ["archive", sha], { cwd: root });
    const tar = spawn("tar", ["-x", "-C", dir]);
    git.stdout.pipe(tar.stdin);
    git.on("error", reject);
    tar.on("error", reject);
    git.on("close", (code) => code !== 0 && reject(new Error(`git archive exited ${code}`)));
    tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))));
  });
  await writeFile(path.join(dir, ".done"), "");
  return dir;
}

type Service = { ls: ts.LanguageService; roots: Set<string> };

/** Source comes from the unpacked head tree; node_modules and gitignored files come from the local checkout. */
export function definitions(root: string, tree: Promise<string>): (rel: string, line: number, col: number) => Promise<Def[]> {
  const registry = ts.createDocumentRegistry();
  const services = new Map<string, Service>();
  let dir = "";

  const local = (f: string) => {
    const rel = path.relative(root, f);
    return rel.startsWith("..") || path.isAbsolute(rel) || rel.split(path.sep).includes("node_modules") ? null : rel;
  };
  const at = (f: string) => {
    const rel = local(f);
    if (rel === null) return f;
    const p = path.join(dir, rel);
    return existsSync(p) ? p : f;
  };
  const read = (f: string) => {
    try {
      return readFileSync(at(f), "utf8");
    } catch {
      return undefined;
    }
  };
  const host = {
    directoryExists: (d: string) => existsSync(at(d)),
    fileExists: (f: string) => existsSync(at(f)),
    getDirectories: (d: string) => ts.sys.getDirectories(at(d)),
    readFile: read,
    realpath: (f: string) => (local(f) === null ? (ts.sys.realpath?.(f) ?? f) : f),
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
  };

  function service(file: string): Service {
    const cfg = ts.findConfigFile(path.dirname(file), host.fileExists) ?? "";
    const known = services.get(cfg);
    if (known) return known;
    /* Only the clicked files are roots, so the program loads just their imports. */
    const options = cfg
      ? ts.parseJsonConfigFileContent(ts.readConfigFile(cfg, read).config, { ...host, readDirectory: () => [] }, path.dirname(cfg)).options
      : { allowJs: true };
    const roots = new Set<string>();
    const ls = ts.createLanguageService(
      {
        ...host,
        useCaseSensitiveFileNames: () => host.useCaseSensitiveFileNames,
        getCompilationSettings: () => options,
        getCurrentDirectory: () => root,
        getDefaultLibFileName: ts.getDefaultLibFilePath,
        getScriptFileNames: () => [...roots],
        getScriptSnapshot: (f) => {
          const t = read(f);
          return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t);
        },
        getScriptVersion: () => "0",
      },
      registry,
    );
    const s = { ls, roots };
    services.set(cfg, s);
    return s;
  }

  const lineOf = (text: string, pos: number) => text.slice(0, pos).split("\n").length;
  const clientPath = (f: string) => (f.startsWith(root + path.sep) ? path.relative(root, f) : f);

  return async (rel, line, col) => {
    dir = await tree;
    const file = path.join(root, rel);
    const text = read(file);
    if (text === undefined) return [];
    const s = service(file);
    s.roots.add(file);
    let pos = 0;
    for (let i = 1; i < line; i++) pos = text.indexOf("\n", pos) + 1;
    /* ponytail: first definition only; list all if overloads matter. */
    return (s.ls.getDefinitionAtPosition(file, pos + col) ?? []).slice(0, 1).map((d) => {
      const span = d.contextSpan ?? d.textSpan;
      const t = read(d.fileName) ?? "";
      return { endLine: lineOf(t, span.start + span.length), line: lineOf(t, span.start), path: clientPath(d.fileName) };
    });
  };
}
