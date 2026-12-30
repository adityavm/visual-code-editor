import type { Row, Win } from "./diff.ts";

/** line..endLine is the whole declaration; nameLine is where its name sits. */
export type Def = { endLine: number; line: number; nameLine: number; path: string };

export type Link = { col: number; def: Def; line: number };

export type Ref = { col: number; line: number; path: string };

/** TS worker heap in bytes; used is 0 while no worker runs. */
export type Mem = { limit: number; used: number };

export type Sym = { depth: number; kind: string; line: number; name: string };

export type MrFile = {
  added: number;
  fns: Win[];
  minimised: "binary" | "generated" | "too large" | null;
  oldPath: string;
  path: string;
  removed: number;
  reviewed: boolean;
  rows: Row[] | null;
  status: "added" | "deleted" | "modified" | "renamed";
  windows: Win[];
};

export type Note = { author: string; body: string; createdAt: string; id: number; username: string };

export type Thread = { id: string; newLine: number | null; notes: Note[]; oldLine: number | null; path: string; resolved: boolean };

export type Mr = {
  author: string;
  files: MrFile[];
  iid: number;
  /** Username of whoever runs mr-canvas, to pick out their own comments. */
  me: string;
  sourceBranch: string;
  targetBranch: string;
  threads: Thread[];
  title: string;
  webUrl: string;
};

export type NewComment = { n?: number; o?: number; path: string; text: string } | { text: string; threadId: string };
