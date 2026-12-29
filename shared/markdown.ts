/** A small GitLab-flavoured markdown subset, parsed to a tree the UI renders without innerHTML. */

export type Inline =
  | string
  | { c: Inline[]; t: "b" | "del" | "i" }
  | { c: Inline[]; href: string; t: "a" }
  | { n: number; t: "mr" }
  | { s: string; t: "code" };

export type Item = { blocks: Block[]; checked: boolean | null };

export type Block =
  | { c: Inline[]; t: "p" }
  | { c: Inline[]; level: number; t: "h" }
  | { lang: string; s: string; t: "pre" }
  | { c: Block[]; t: "quote" }
  | { items: Item[]; start: number; t: "ol" }
  | { items: Item[]; t: "ul" }
  | { align: ("" | "center" | "left" | "right")[]; head: Inline[][]; rows: Inline[][][]; t: "table" }
  | { t: "hr" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?/;
const LIST = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const blank = (l: string) => !l.trim();
const startsBlock = (l: string) => FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || LIST.test(l);

const cells = (l: string) =>
  l
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

export function parse(src: string): Block[] {
  return blocks(src.replace(/\r\n?/g, "\n").split("\n"));
}

function blocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (blank(l)) {
      i++;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = FENCE.exec(l))) {
      const close = new RegExp(`^ {0,3}${m[1][0]}{${m[1].length},}\\s*$`);
      const body: string[] = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push({ lang: m[2], s: body.join("\n"), t: "pre" });
    } else if ((m = HEADING.exec(l))) {
      out.push({ c: inline(m[2] ?? ""), level: m[1].length, t: "h" });
      i++;
    } else if (HR.test(l)) {
      out.push({ t: "hr" });
      i++;
    } else if (QUOTE.test(l)) {
      const body: string[] = [];
      for (; i < lines.length && !blank(lines[i]) && (QUOTE.test(lines[i]) || !startsBlock(lines[i])); i++) body.push(lines[i].replace(QUOTE, ""));
      out.push({ c: blocks(body), t: "quote" });
    } else if ((m = LIST.exec(l))) {
      i = list(lines, i, out);
    } else if (l.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const head = cells(l);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && !blank(lines[i]) && lines[i].includes("|"); i++) rows.push(head.map((_, j) => inline(cells(lines[i])[j] ?? "")));
      out.push({ align, head: head.map(inline), rows, t: "table" });
    } else {
      const para: string[] = [];
      for (; i < lines.length && !blank(lines[i]) && (para.length === 0 || !startsBlock(lines[i])); i++) para.push(lines[i].trim());
      out.push({ c: inline(para.join("\n")), t: "p" });
    }
  }
  return out;
}

/** Consumes one list starting at `i`; returns the index after it. */
function list(lines: string[], i: number, out: Block[]): number {
  const first = LIST.exec(lines[i]) as RegExpExecArray;
  const ordered = /\d/.test(first[2]);
  const kind = (marker: string) => (ordered ? marker.slice(-1) : marker);
  const items: Item[] = [];
  while (i < lines.length) {
    const m = LIST.exec(lines[i]);
    if (!m || /\d/.test(m[2]) !== ordered || kind(m[2]) !== kind(first[2])) break;
    const indent = !m[3] || m[3].length > 4 ? m[1].length + m[2].length + 1 : m[0].length;
    const body = [lines[i].slice(m[0].length)];
    let gap = false;
    for (i++; i < lines.length; i++) {
      const l = lines[i];
      if (blank(l)) {
        gap = true;
        body.push("");
        continue;
      }
      const lead = l.length - l.trimStart().length;
      // Accept two-space nesting under wider markers like "1. ", as GitLab does.
      if (lead >= Math.min(indent, 2)) body.push(l.slice(Math.min(lead, indent)));
      else if (!gap && !startsBlock(l)) body.push(l.trim());
      else break;
      gap = false;
    }
    while (body.length && blank(body[body.length - 1])) body.pop();
    const task = /^\[([ xX])\]\s+/.exec(body[0]);
    if (task) body[0] = body[0].slice(task[0].length);
    items.push({ blocks: blocks(body), checked: task ? task[1] !== " " : null });
  }
  out.push(ordered ? { items, start: parseInt(first[2], 10), t: "ol" } : { items, t: "ul" });
  return i;
}

const SAFE = /^(https?:|mailto:|\/|#)/i;
const URL_RE = /^(?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,;:!?'"\]*_~]/;
const word = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_]/u.test(ch);

export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  const text = (t: string) => (typeof out[out.length - 1] === "string" ? (out[out.length - 1] = (out[out.length - 1] as string) + t) : out.push(t));
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    const prev = s[i - 1];
    let m: RegExpExecArray | null;
    if ((m = /^\\([!-/:-@[-`{-~])/.exec(rest))) {
      text(m[1]);
    } else if ((m = /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/.exec(rest))) {
      out.push({ s: m[2].replace(/^ (.+) $/, "$1"), t: "code" });
    } else if ((m = /^\[((?:[^[\]\\]|\\.)*)\]\(\s*<?([^\s)>]*)>?(?:\s+"[^"]*")?\s*\)/.exec(rest))) {
      if (SAFE.test(m[2])) out.push({ c: inline(m[1]), href: m[2], t: "a" });
      else for (const x of inline(m[1])) typeof x === "string" ? text(x) : out.push(x);
    } else if ((m = /^<((?:https?|mailto):[^\s<>]+)>/i.exec(rest))) {
      out.push({ c: [m[1]], href: m[1], t: "a" });
    } else if (!word(prev) && (m = URL_RE.exec(rest))) {
      let url = m[0];
      while (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) url = url.slice(0, -1);
      m[0] = url;
      out.push({ c: [url], href: url.startsWith("www.") ? `https://${url}` : url, t: "a" });
    } else if (!word(prev) && prev !== "/" && (m = /^!(\d+)(?![\p{L}\p{N}_])/u.exec(rest))) {
      out.push({ n: Number(m[1]), t: "mr" });
    } else if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
      out.push({ c: inline(m[1]), t: "del" });
    } else if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest)) && (m[1] === "**" || (!word(prev) && !word(s[i + m[0].length])))) {
      out.push({ c: inline(m[2]), t: "b" });
    } else if ((m = /^(\*|_)(?=[^\s*_])((?:\*\*[\s\S]*?\*\*|[\s\S])*?[^\s\\])\1(?!\1)/.exec(rest)) && (m[1] === "*" || (!word(prev) && !word(s[i + m[0].length])))) {
      out.push({ c: inline(m[2]), t: "i" });
    } else {
      const next = rest.slice(1).search(/[\\`[<!~*_hw]/);
      const take = next < 0 ? rest.length : next + 1;
      text(rest.slice(0, take));
      i += take;
      continue;
    }
    i += m[0].length;
  }
  return out;
}
