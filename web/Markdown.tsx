import type { ReactNode } from "react";
import { type Block, type Inline, type Item, parse } from "../shared/markdown.ts";

/** Renders GitLab markdown; `webUrl` is the current MR's URL, used to resolve `!123` and relative links. */
export function Markdown({ src, webUrl }: { src: string; webUrl?: string }) {
  const mrUrl = (n: number) => webUrl?.replace(/\d+\/?$/, String(n));
  const href = (h: string) => (h.startsWith("/") && webUrl ? new URL(h, webUrl).href : h);

  const a = (url: string | undefined, key: number, children: ReactNode) =>
    url ? (
      <a href={url} key={key} rel="noreferrer" target="_blank">
        {children}
      </a>
    ) : (
      <span key={key}>{children}</span>
    );

  const inl = (xs: Inline[]): ReactNode[] =>
    xs.map((x, k) => {
      if (typeof x === "string") return x;
      switch (x.t) {
        case "a":
          return a(href(x.href), k, inl(x.c));
        case "b":
          return <strong key={k}>{inl(x.c)}</strong>;
        case "code":
          return <code key={k}>{x.s}</code>;
        case "del":
          return <del key={k}>{inl(x.c)}</del>;
        case "i":
          return <em key={k}>{inl(x.c)}</em>;
        case "mr":
          return a(mrUrl(x.n), k, `!${x.n}`);
      }
    });

  const items = (xs: Item[]) =>
    xs.map((it, k) => (
      <li className={it.checked === null ? undefined : "task"} key={k}>
        {it.checked !== null && <input checked={it.checked} disabled type="checkbox" />}
        {blocks(it.blocks)}
      </li>
    ));

  const blocks = (bs: Block[]): ReactNode[] =>
    bs.map((b, k) => {
      switch (b.t) {
        case "h": {
          const H = `h${b.level}` as "h1";
          return <H key={k}>{inl(b.c)}</H>;
        }
        case "hr":
          return <hr key={k} />;
        case "ol":
          return (
            <ol key={k} start={b.start}>
              {items(b.items)}
            </ol>
          );
        case "p":
          return <p key={k}>{inl(b.c)}</p>;
        case "pre":
          return (
            <pre key={k}>
              <code>{b.s}</code>
            </pre>
          );
        case "quote":
          return <blockquote key={k}>{blocks(b.c)}</blockquote>;
        case "table":
          return (
            <table key={k}>
              <thead>
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} style={{ textAlign: b.align[j] || undefined }}>
                      {inl(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, i) => (
                  <tr key={i}>
                    {r.map((c, j) => (
                      <td key={j} style={{ textAlign: b.align[j] || undefined }}>
                        {inl(c)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        case "ul":
          return <ul key={k}>{items(b.items)}</ul>;
      }
    });

  return <div className="md">{blocks(parse(src))}</div>;
}
