/** A line that tracks edits; `deleted` once its own line is gone and it sits on the nearest survivor. */
export type End = { deleted?: boolean; line: number; path: string };

export type Bookmark = { comment: string; deleted?: boolean; dx?: number; dy?: number; end: number; id: string; line: number; path: string };

export type Connection = { comment: string; from: End; id: string; to: End };

/** Opaque to the server: the client's open boxes, their edges and the viewport. */
export type Layout = { edges: unknown[]; nodes: unknown[]; viewport?: { x: number; y: number; zoom: number } };

export type Session = { bookmarks: Bookmark[]; connections: Connection[]; id: string; layout: Layout; name: string; updated: string };

export type SessionInfo = { id: string; name: string; updated: string };
