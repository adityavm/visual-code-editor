import type { Row, Win } from "./diff.ts";

export type Def = { endLine: number; line: number; path: string };

export type MrFile = {
  added: number;
  minimised: "binary" | "generated" | "too large" | null;
  oldPath: string;
  path: string;
  removed: number;
  rows: Row[] | null;
  status: "added" | "deleted" | "modified" | "renamed";
  windows: Win[];
};

export type Note = { author: string; body: string; createdAt: string; id: number };

export type Thread = { id: string; newLine: number | null; notes: Note[]; oldLine: number | null; path: string; resolved: boolean };

export type Mr = {
  author: string;
  files: MrFile[];
  iid: number;
  sourceBranch: string;
  targetBranch: string;
  threads: Thread[];
  title: string;
  webUrl: string;
};

export type NewComment = { n?: number; o?: number; path: string; text: string } | { text: string; threadId: string };
