import { useState, type ReactNode } from "react";

/**
 * Safe message formatting: **bold**, _italic_, ~~strike~~, `code`, ```blocks```,
 * ||spoiler||, links and @mentions. Produces React elements only — never HTML.
 */
const RULES: { re: RegExp; kind: string }[] = [
  { re: /```([\s\S]+?)```/, kind: "pre" },
  { re: /`([^`\n]+)`/, kind: "code" },
  { re: /\*\*([\s\S]+?)\*\*/, kind: "b" },
  { re: /__([\s\S]+?)__/, kind: "i" },
  { re: /(?<![\w*])_(?!\s)([^_\n]+?)_(?!\w)/, kind: "i" },
  { re: /~~([\s\S]+?)~~/, kind: "s" },
  { re: /\|\|([\s\S]+?)\|\|/, kind: "spoiler" },
  { re: /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/, kind: "a" },
  { re: /(?<![\w@])@([a-z][a-z0-9_]{3,23})\b/, kind: "mention" },
];

function Spoiler({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false);
  return (
    <span
      className={"spoiler" + (shown ? " shown" : "")}
      role="button"
      tabIndex={0}
      aria-label={shown ? undefined : "Hidden text, tap to reveal"}
      onClick={() => setShown(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") setShown(true);
      }}
    >
      {children}
    </span>
  );
}

function parse(text: string, me?: string, depth = 0): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text,
    key = 0;
  while (rest) {
    let best: { m: RegExpExecArray; kind: string } | null = null;
    for (const r of RULES) {
      if (depth > 3 && r.kind !== "a") continue;
      const m = r.re.exec(rest);
      if (m && (!best || m.index < best.m.index)) best = { m, kind: r.kind };
    }
    if (!best) {
      out.push(rest);
      break;
    }
    const { m, kind } = best;
    if (m.index) out.push(rest.slice(0, m.index));
    const inner = m[1] ?? m[0];
    const k = depth + ":" + key++;
    switch (kind) {
      case "pre":
        out.push(
          <pre key={k} className="rt-pre">
            <code>{inner.replace(/^\n/, "")}</code>
          </pre>,
        );
        break;
      case "code":
        out.push(
          <code key={k} className="rt-code">
            {inner}
          </code>,
        );
        break;
      case "b":
        out.push(<strong key={k}>{parse(inner, me, depth + 1)}</strong>);
        break;
      case "i":
        out.push(<em key={k}>{parse(inner, me, depth + 1)}</em>);
        break;
      case "s":
        out.push(<s key={k}>{parse(inner, me, depth + 1)}</s>);
        break;
      case "spoiler":
        out.push(<Spoiler key={k}>{parse(inner, me, depth + 1)}</Spoiler>);
        break;
      case "a": {
        let href = m[0];
        try {
          const u = new URL(href);
          if (u.protocol !== "https:" && u.protocol !== "http:") throw 0;
          href = u.href;
        } catch {
          out.push(m[0]);
          break;
        }
        out.push(
          <a
            key={k}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="rt-link"
          >
            {m[0]}
          </a>,
        );
        break;
      }
      case "mention":
        out.push(
          <span
            key={k}
            className={"rt-mention" + (me && inner === me ? " me" : "")}
          >
            @{inner}
          </span>,
        );
        break;
    }
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

export default function RichText({
  text,
  me,
}: {
  text: string;
  /** Your own handle, highlighted when someone mentions you. */
  me?: string;
}) {
  return <>{parse(text, me)}</>;
}
export const mentions = (text: string, handle?: string) =>
  !!handle && new RegExp(`(?<![\\w@])@${handle}\\b`).test(text);
