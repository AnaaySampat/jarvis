import { useMemo } from "react";
import { documentBlocks, inlineMarkdownSegments } from "../brain/formatting";

/** Render the safe Markdown subset shared with TTS. React escapes every text
 * node, so model output can never inject HTML into the chat. */
export function InlineMarkdown({ text }) {
  return inlineMarkdownSegments(text).map((part, i) => {
    if (part.kind === "bold") return <strong key={i}>{part.content}</strong>;
    if (part.kind === "boldItalic") {
      return (
        <strong key={i}>
          <em>{part.content}</em>
        </strong>
      );
    }
    return part.content;
  });
}

/** A Markdown pipe table from the reply text, drawn like a [TABLE] block. */
export function MarkdownTable({ header, rows }) {
  return (
    <div className="card table-block">
      <div className="table-scroll">
        <table className="jarvis-table">
          <thead>
            <tr>
              {header.map((c, i) => (
                <th key={i}>
                  <InlineMarkdown text={c} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>
                    <InlineMarkdown text={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A document artifact (brain/artifacts.ts), read in the app. */
export function DocumentView({ text }) {
  const blocks = useMemo(() => documentBlocks(text), [text]);
  return (
    <div className="doc-view">
      {blocks.map((b, i) => {
        if (b.kind === "heading") {
          const H = `h${b.level}`;
          return (
            <H key={i}>
              <InlineMarkdown text={b.content} />
            </H>
          );
        }
        if (b.kind === "list") {
          const L = b.ordered ? "ol" : "ul";
          return (
            <L key={i}>
              {b.items.map((t, j) => (
                <li key={j}>
                  <InlineMarkdown text={t} />
                </li>
              ))}
            </L>
          );
        }
        if (b.kind === "quote")
          return (
            <blockquote key={i}>
              <InlineMarkdown text={b.content} />
            </blockquote>
          );
        if (b.kind === "code")
          return (
            <pre key={i} className="doc-code">
              <code>{b.content}</code>
            </pre>
          );
        if (b.kind === "rule") return <hr key={i} />;
        if (b.kind === "table") return <MarkdownTable key={i} header={b.header} rows={b.rows} />;
        return (
          <p key={i}>
            <InlineMarkdown text={b.content} />
          </p>
        );
      })}
    </div>
  );
}
