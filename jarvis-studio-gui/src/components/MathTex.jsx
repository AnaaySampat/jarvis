// MathTex.jsx — TeX math in a reply, drawn by KaTeX. Loaded on demand (Markdown.jsx): most
// replies have no math, and KaTeX is ~270 kB to parse on a phone.
//
// KaTeX's HTML is the one place the chat sets markup from model text. It is safe because
// KaTeX escapes every character it prints and `trust: false` refuses the commands that
// could add a link, an id, a class or a style of the model's choosing (\href, \url,
// \htmlId…). Anything it can't parse is shown as the TeX that was written.
import { useMemo } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";

export default function MathTex({ tex, display, source }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        throwOnError: true,
        trust: false,
        strict: "ignore",
        // Bounds on what one expression may cost: a model can write a runaway macro.
        maxExpand: 500,
        maxSize: 20,
      });
    } catch {
      return null;
    }
  }, [tex, display]);
  if (html == null) return <code className="math-raw">{source}</code>;
  return (
    <span
      className={display ? "math math--display" : "math"}
      // KaTeX output with trust off: see the top of this file.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
