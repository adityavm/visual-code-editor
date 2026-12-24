export type Match = { hits: number[]; path: string; score: number };

const BOUNDARY = /[/._\-\s]/;

/** Matches right to left so hits prefer the file name over the directories. */
export function fuzzy(query: string, path: string): Match | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { hits: [], path, score: 0 };
  const s = path.toLowerCase();
  const hits: number[] = [];
  let j = s.length - 1;
  for (let i = q.length - 1; i >= 0; i--) {
    while (j >= 0 && s[j] !== q[i]) j--;
    if (j < 0) return null;
    hits.unshift(j--);
  }
  const base = path.lastIndexOf("/") + 1;
  let score = 0;
  hits.forEach((h, k) => {
    score += 1;
    if (k > 0 && hits[k - 1] === h - 1) score += 5;
    if (h === 0 || BOUNDARY.test(path[h - 1]) || (path[h] >= "A" && path[h] <= "Z" && path[h - 1] >= "a" && path[h - 1] <= "z")) score += 4;
    if (h >= base) score += 3;
  });
  return { hits, path, score: score - path.length / 100 };
}

export function rank(query: string, paths: string[], limit = 50): Match[] {
  const out: Match[] = [];
  for (const p of paths) {
    const m = fuzzy(query, p);
    if (m) out.push(m);
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
