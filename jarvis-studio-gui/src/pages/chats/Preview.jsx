/* Preview.jsx — a thing JARVIS made, small, as it looks. Nothing in it runs: a page is shown in
   a sandbox with no scripts, no forms and no network, so what only appears once it runs is
   missing here; running it is the native viewer's (ArtifactViewer.kt). */
import { useEffect, useRef, useState } from "react";
import { DocumentView } from "../../components/Markdown";

const STILL =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:\">" +
  "<style>*{animation:none!important;transition:none!important}html{overflow:hidden}</style>";
/** Enough of a document or of code to fill the picture; the rest can be long. */
const ENOUGH = 1200;
/** How wide a page thinks it is, so it is laid out as on a phone and then made small. */
const PAGE_W = 360;

function StillPage({ html }) {
  const box = useRef(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const fit = () => setScale((box.current?.clientWidth ?? 0) / PAGE_W);
    fit();
    const watch = globalThis.ResizeObserver && new ResizeObserver(fit);
    watch?.observe(box.current);
    return () => watch?.disconnect();
  }, []);
  return (
    <span className="ch-still" ref={box}>
      <iframe
        sandbox=""
        srcDoc={STILL + html}
        title="Preview"
        tabIndex={-1}
        loading="lazy"
        style={{ width: PAGE_W, transform: `scale(${scale})` }}
      />
    </span>
  );
}

/** `thing`: {kind, content}. Decoration for whoever can see it; the title is beside it. */
export default function Preview({ thing, big = false }) {
  return (
    <span
      className={`ch-preview ch-preview--${thing.kind}${big ? " is-big" : ""}`}
      aria-hidden="true"
    >
      {thing.kind === "page" ? (
        <StillPage html={thing.content} />
      ) : thing.kind === "code" ? (
        <pre>{thing.content.slice(0, ENOUGH)}</pre>
      ) : (
        <span className="ch-paper">
          <DocumentView text={thing.content.slice(0, ENOUGH)} />
        </span>
      )}
    </span>
  );
}
