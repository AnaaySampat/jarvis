// CodeBlock.jsx — a fenced code block in a reply or a document: the code, Copy, and for
// HTML or SVG a Preview. A preview never runs in JARVIS's WebView: it goes to the native
// viewer (ArtifactViewer.kt) exactly as an artifact's Run does, a WebView with no way
// back into JARVIS (docs/SECURITY.md).
import { useState } from "react";
import Icon from "./Icon";
import { isPreviewableCode, previewPage } from "../brain/formatting";
import { runnablePage } from "../brain/artifacts";
import { artifactAction } from "../brain/platform";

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
        <code>{code}</code>
      </pre>
      {note && (
        <p className="code-block__note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
