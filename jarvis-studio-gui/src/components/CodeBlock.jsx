// CodeBlock.jsx — a fenced code block in a reply or a document: the code, Copy, and for
// HTML or SVG a Preview. A preview never runs in JARVIS's WebView: it goes to the native
// viewer (ArtifactViewer.kt) exactly as an artifact's Run does, a WebView with no way
// back into JARVIS (docs/SECURITY.md).
import { useMemo, useState } from "react";
import Icon from "./Icon";
import { isPreviewableCode, previewPage } from "../brain/formatting";
import { runnablePage } from "../brain/artifacts";
import { artifactAction } from "../brain/platform";

// A small, dependency-free highlighter: comments, strings, numbers and common keywords.
// Good enough to make a reply's code scannable; it never changes the text itself.
const KEYWORDS =
  "function|const|let|var|return|if|else|elif|for|while|do|switch|case|break|continue|class|extends|new|import|from|export|default|async|await|try|catch|finally|throw|def|in|of|not|and|or|is|None|True|False|null|undefined|true|false|fn|pub|struct|enum|impl|use|mut|match|self|this|static|void|int|string|bool|echo|then|fi|done";
const HASH_COMMENT = /^(py|python|sh|bash|shell|zsh|yaml|yml|toml|rb|ruby|r|makefile|dockerfile)$/i;
function highlight(code, lang) {
  if (code.length > 20000) return code;
  const comment = HASH_COMMENT.test(lang || "") ? /#[^\n]*/ : /\/\/[^\n]*|\/\*[\s\S]*?\*\//;
  const str = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/;
  const re = new RegExp(
    `(${comment.source})|(${str.source})|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(${KEYWORDS})\\b|\\b([A-Za-z_$][\\w$]*)(?=\\()`,
    "g",
  );
  const out = [];
  let last = 0;
  let m;
  while ((m = re.exec(code))) {
    if (m.index > last) out.push(code.slice(last, m.index));
    const cls = m[1] ? "c" : m[2] ? "s" : m[3] ? "n" : m[4] ? "k" : "f";
    out.push(
      <span key={m.index} className={`tok-${cls}`}>
        {m[0]}
      </span>,
    );
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

/** `siblings`: the reply's other blocks, so a split-out CSS/JS block joins the preview. */
export default function CodeBlock({ lang, code, siblings, title, className = "" }) {
  const [note, setNote] = useState("");
  const previewable = isPreviewableCode(lang, code);
  const copy = () =>
    navigator.clipboard
      ?.writeText(code)
      .then(() => setNote("Copied."))
      .catch(() => setNote("Couldn't copy it."));
  const preview = async () => {
    setNote("");
    const r = await artifactAction(
      "open",
      title || "Preview",
      runnablePage(previewPage(code, siblings)),
    );
    if (!r.ok) setNote(r.summary || "The preview didn't open.");
  };
  return (
    <div className={`code-block ${className}`.trim()}>
      <div className="code-block__bar">
        <span className="code-block__lang">{lang || "code"}</span>
        {previewable && (
          <button type="button" className="code-block__btn code-block__btn--go" onClick={preview}>
            <Icon name="play" size={14} />
            Preview
          </button>
        )}
        <button type="button" className="code-block__btn" onClick={copy}>
          <Icon name="copy" size={14} />
          Copy
        </button>
      </div>
      <pre>
        <code>{useMemo(() => highlight(code, lang), [code, lang])}</code>
      </pre>
      {note && (
        <p className="code-block__note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
