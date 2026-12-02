import { lazy, Suspense, useMemo } from "react";
import { documentBlocks, inlineMarkdownSegments } from "../brain/formatting";
import CodeBlock from "./CodeBlock";

// KaTeX loads the first time a reply has math in it, not at startup.
const MathTex = lazy(() => import("./MathTex"));

/** One piece of TeX: the source as written until KaTeX has loaded. */
function Math({ part }) {
  return (
    <Suspense fallback={<code className="math-raw">{part.source}</code>}>
      <MathTex tex={part.content} display={part.display} source={part.source} />
    </Suspense>
  );
}

/** Render the safe Markdown subset shared with TTS. React escapes every text
 * node, so model output can never inject HTML into the chat; math goes through KaTeX
 * (MathTex.jsx), which escapes it too. */
export function InlineMarkdown({ text }) {
  const parts = inlineMarkdownSegments(text);
  return parts.map((part, i) => {
    if (part.kind === "math") return <Math key={i} part={part} />;
    if (part.kind === "code") {
      return (
        <code key={i} className="md-code">
          {part.content}
        </code>
      );
    }
    if (part.kind === "bold") return <strong key={i}>{part.content}</strong>;
    if (part.kind === "boldItalic") {
      return (
        <strong key={i}>
          <em>{part.content}</em>
        </strong>
      );
    }
    // Display math is a block of its own: the blank lines written around it would only
    // add space above and below it.
    let content = part.content;
    if (parts[i + 1]?.display) content = content.replace(/\s+$/, "");
    if (parts[i - 1]?.display) content = content.replace(/^\s+/, "");
    return content;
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
export function DocumentView({ text, className = "" }) {
  const blocks = useMemo(() => documentBlocks(text), [text]);
  return (
    <div className={`doc-view ${className}`.trim()}>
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
        if (b.kind === "code") return <CodeBlock key={i} lang={b.lang ?? ""} code={b.content} />;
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
