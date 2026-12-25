import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import ts from "typescript";
import type { Def, Link, Mem, Ref, Sym } from "../shared/api.ts";
import { NAMES, type Tok } from "../shared/diff.ts";
import { tokenize } from "./highlight.ts";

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

type Service = { ls: ts.LanguageService; options: ts.CompilerOptions; roots: Set<string> };

export type Definitions = {
  find: (rel: string, line: number, col: number) => Promise<Def[]>;
  imports: (rel: string) => Promise<string[]>;
  links: (rel: string, ranges: [number, number][]) => Promise<Link[]>;
  refs: (rel: string, line: number, col: number) => Promise<Ref[]>;
  symbols: (rel: string) => Promise<Sym[]>;
};

/** Source comes from the unpacked head tree; node_modules and gitignored files come from the local checkout. */
export function definitions(root: string, tree: Promise<string>, seed: string[], all = false): Definitions {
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

  /* Whole-repo programs take GBs each, so keep one: reuse it when it already has the file, else replace it. ponytail: thrashes if lookups alternate between configs. */
  let current: Service | null = null;
  function service(file: string): Service {
    const near = ts.findConfigFile(path.dirname(file), host.fileExists) ?? "";
    if (!all) return make(near);
    if (current && (current.roots.has(file) || current.ls.getProgram()?.getSourceFile(file))) return current;
    const next = make(near);
    for (const [cfg, s] of services) if (s !== next) s.ls.dispose(), services.delete(cfg);
    return (current = next);
  }

  const syntax = ts.createLanguageService(
    {
      getCompilationSettings: () => ({}),
      getCurrentDirectory: () => root,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      getScriptFileNames: () => [],
      getScriptSnapshot: (f) => {
        const t = read(f);
        return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t);
      },
      getScriptVersion: (f) => versions.get(f) ?? String(statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0),
      readFile: read,
      fileExists: host.fileExists,
    },
    undefined,
    ts.LanguageServiceMode.Syntactic,
  );

  function make(cfg: string): Service {
    const known = services.get(cfg);
    if (known) return known;
    /* Unless `all`, roots are only MR and clicked files, so the program loads just their imports. */
    const readDirectory: ts.ParseConfigHost["readDirectory"] = (d, ext, exc, inc, depth) =>
      all ? ts.sys.readDirectory(at(d), ext, exc, inc, depth).map((f) => path.join(root, path.relative(dir, f))) : [];
    const parsed = cfg ? ts.parseJsonConfigFileContent(ts.readConfigFile(cfg, read).config, { ...host, readDirectory }, path.dirname(cfg)) : null;
    const options = parsed?.options ?? { allowJs: true };
    const roots = new Set<string>(parsed?.fileNames);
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
        getScriptVersion: (f) => versions.get(f) ?? "0",
      },
      registry,
    );
    const s = { ls, options, roots };
    services.set(cfg, s);
    return s;
  }

  const clientPath = (f: string) => (f.startsWith(root + path.sep) ? path.relative(root, f) : f);
  const cache = new Map<string, Def | null>();
  const tokens = new Map<string, Tok[][]>();
  const versions = new Map<string, string>();

  /* A working tree (tree is root) can change under us; a commit can't. ponytail: files added after start aren't roots until restart. */
  async function ready() {
    dir = await tree;
    if (dir !== root) return;
    let changed = false;
    for (const s of services.values())
      for (const f of s.roots) {
        const v = String(statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0);
        if (versions.get(f) === v) continue;
        changed ||= versions.has(f);
        versions.set(f, v);
      }
    if (changed) cache.clear(), tokens.clear();
  }

  let seeded = false;
  function prep(rel: string, line: number, col: number) {
    /* Any change to the root list rebuilds the whole program, so add all MR files at once and later ones only if missing. */
    if (!seeded) for (const f of seed) service(path.join(root, f)).roots.add(path.join(root, f));
    seeded = true;
    const file = path.join(root, rel);
    const s = service(file);
    if (!s.roots.has(file) && !s.ls.getProgram()?.getSourceFile(file)) s.roots.add(file);
    const program = s.ls.getProgram();
    const src = program?.getSourceFile(file);
    const pos = program && src && line <= src.getLineStarts().length ? ts.getPositionOfLineAndCharacter(src, line - 1, col) : null;
    return { file, ls: s.ls, pos, program };
  }

  function defAt(rel: string, line: number, col: number): Def | null {
    const key = `${rel}:${line}:${col}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    const { file, ls, pos, program } = prep(rel, line, col);
    let def: Def | null = null;
    if (program && pos !== null) {
      /* ponytail: first definition only; list all if overloads matter. */
      const d = ls.getDefinitionAtPosition(file, pos)?.[0];
      const target = d && program.getSourceFile(d.fileName);
      if (d && target) {
        const span = d.contextSpan ?? d.textSpan;
        const lineOf = (pos: number) => target.getLineAndCharacterOfPosition(pos).line + 1;
        def = { endLine: lineOf(span.start + span.length), line: lineOf(span.start), nameLine: lineOf(d.textSpan.start), path: clientPath(d.fileName) };
      }
    }
    cache.set(key, def);
    return def;
  }

  function refsAt(rel: string, line: number, col: number): Ref[] {
    const { file, ls, pos, program } = prep(rel, line, col);
    if (!program || pos === null) return [];
    const out: Ref[] = [];
    for (const sym of ls.findReferences(file, pos) ?? [])
      for (const r of sym.references) {
        const src = program.getSourceFile(r.fileName);
        if (r.isDefinition || !src || local(r.fileName) === null) continue;
        const lc = src.getLineAndCharacterOfPosition(r.textSpan.start);
        out.push({ col: lc.character, line: lc.line + 1, path: clientPath(r.fileName) });
      }
    return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  }

  return {
    find: async (rel, line, col) => {
      await ready();
      const def = defAt(rel, line, col);
      return def ? [def] : [];
    },
    imports: async (rel) => {
      await ready();
      const file = path.join(root, rel);
      const text = read(file);
      if (text === undefined) return [];
      const { options } = make(ts.findConfigFile(path.dirname(file), host.fileExists) ?? "");
      const out = new Set<string>();
      for (const { fileName } of ts.preProcessFile(text).importedFiles) {
        const hit = ts.resolveModuleName(fileName, file, options, host).resolvedModule?.resolvedFileName;
        if (hit && local(hit) !== null) out.add(clientPath(hit));
      }
      return [...out];
    },
    refs: async (rel, line, col) => {
      await ready();
      return refsAt(rel, line, col);
    },
    symbols: async (rel) => {
      await ready();
      const file = path.join(root, rel);
      const text = read(file);
      if (text === undefined) return [];
      const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
      const out: Sym[] = [];
      const K = ts.ScriptElementKind;
      const nests = new Set<string>([K.classElement, K.enumElement, K.interfaceElement, K.moduleElement]);
      const walk = (n: ts.NavigationTree, depth: number) => {
        const kids = (n.childItems ?? []).filter((c) => c.kind !== K.alias).sort((x, y) => x.spans[0].start - y.spans[0].start);
        for (const c of kids) {
          out.push({ depth, kind: c.kind, line: src.getLineAndCharacterOfPosition(c.spans[0].start).line + 1, name: c.text });
          if (nests.has(c.kind)) walk(c, depth + 1);
        }
      };
      walk(syntax.getNavigationTree(file), 0);
      return out;
    },
    links: async (rel, ranges) => {
      await ready();
      const text = read(path.join(root, rel));
      if (text === undefined) return [];
      const lines = text.split("\n");
      let toks = tokens.get(rel);
      if (!toks) tokens.set(rel, (toks = tokenize(path.extname(rel), lines)));
      const out: Link[] = [];
      /* ponytail: caps lines per request so a fully expanded huge file can't stall the server; batch if it matters. */
      let budget = 2000;
      for (const [a, b] of ranges)
        for (let line = a; line <= Math.min(b, lines.length) && budget-- > 0; line++)
          for (const [col, , type] of toks[line - 1]) {
            const def = NAMES.has(type) ? defAt(rel, line, col) : null;
            if (def && !(def.path === rel && def.nameLine === line)) out.push({ col, def, line });
          }
      return out;
    },
  };
}

/** TypeScript work is synchronous and slow to warm up, so it runs off the request thread. */
export function startDefinitions(root: string, tree: string, seed: string[], all = false): Definitions & { memory: () => Promise<Mem> } {
  /* A big monorepo's program can need 9+ GB; half of RAM up to 16 GB leaves the machine usable. */
  const resourceLimits = all ? { maxOldGenerationSizeMb: Math.min(16384, Math.floor(os.totalmem() / 2 ** 21)) } : undefined;
  const pending = new Map<number, { reject: (e: Error) => void; resolve: (v: never) => void }>();
  let seq = 0;
  let worker: Worker | null = null;
  /* A dead worker (usually out of memory) fails its pending calls; the next call starts a fresh one. */
  const start = () => {
    const w = new Worker(new URL("./defs-worker.ts", import.meta.url), { resourceLimits, workerData: { all, root, seed, tree } });
    let why = "";
    w.on("message", ({ error, id, result }: { error?: string; id: number; result: never }) => {
      const p = pending.get(id);
      pending.delete(id);
      if (error) p?.reject(new Error(error));
      else p?.resolve(result);
    });
    w.on("error", (e) => (why = e.message));
    w.on("exit", (code) => {
      const stopped = new Error(`TypeScript worker stopped (exit ${code})${why ? `: ${why}` : ""}`);
      console.error(stopped.message);
      for (const p of pending.values()) p.reject(stopped);
      pending.clear();
      worker = null;
    });
    return w;
  };
  const call = <T>(method: keyof Definitions, args: unknown[]) =>
    new Promise<T>((resolve, reject) => {
      worker ??= start();
      pending.set(++seq, { reject, resolve: resolve as (v: never) => void });
      worker.postMessage({ args, id: seq, method });
    });
  const memory = async (): Promise<Mem> => {
    const h = await worker?.getHeapStatistics();
    return { limit: h?.heap_size_limit ?? (resourceLimits?.maxOldGenerationSizeMb ?? 0) * 2 ** 20, used: h?.used_heap_size ?? 0 };
  };
  return { find: (...a) => call("find", a), memory, imports: (...a) => call("imports", a), links: (...a) => call("links", a), refs: (...a) => call("refs", a), symbols: (...a) => call("symbols", a) };
}
