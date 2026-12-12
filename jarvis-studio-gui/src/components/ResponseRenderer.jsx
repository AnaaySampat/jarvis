import { lazy, Suspense, useContext, useMemo, useState } from "react";
import StateMessage from "./StateMessage";
import { parseJSON } from "./jsonRepair";
import { splitCodeFences, splitMarkdownTables } from "../brain/formatting";
import { DocumentView, InlineMarkdown, MarkdownTable } from "./Markdown";

// Headings, lists and quotes in a chat reply get real structure; plain prose stays a paragraph.
const BLOCK_MD = /^\s{0,3}#{1,6}\s+\S|^\s*(?:[-*+]|\d+[.)])\s+\S|^\s*>/m;
import CodeBlock from "./CodeBlock";
import { ArtifactCard } from "./Artifacts";
import { ChatFixContext, FIX_LABELS } from "./chatFix";
import { confirmPhrasing } from "../brain/learnedPhrasings";
// recharts (with its d3/lodash deps) is ~390 kB and only ever renders when a
// reply actually contains a [CHART] block, which most never do. Loading it on
// demand keeps it out of the startup parse on a phone.
const ChartBlock = lazy(() => import("./ChartBlock"));

// Save a generated image (a data: URL) to the user's disk. We decode it to a
// Blob first — a plain `<a download href="data:…">` can fail in the WebView2
// runtime for multi-MB images, whereas an object URL downloads reliably. The
// filename is derived from the caption so saved files are self-describing.
function downloadDataUrl(dataUrl, caption) {
  try {
    const mime = (dataUrl.match(/^data:([^;,]+)/) || [])[1] || "image/png";
    const ext = (mime.split("/")[1] || "png").replace("jpeg", "jpg").replace("svg+xml", "svg");
    const base =
      (caption || "")
        .replace(/^here'?s the image for:\s*/i, "")
        .replace(/[^a-z0-9]+/gi, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "jarvis-image";
    const b64 = dataUrl.split(",")[1] || "";
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${base}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    console.error("[image download] failed", e);
  }
}

/* ── Charts ───────────────────────────────────────────────────────────────── */

/* ── Table ────────────────────────────────────────────────────────────────── */
function TableBlock({ body }) {
  const [data, err] = parseJSON(body);
  if (err || !Array.isArray(data?.columns) || !Array.isArray(data?.rows)) {
    return (
      <StateMessage variant="error">{err ?? "Missing or malformed columns/rows"}</StateMessage>
    );
  }
  return (
    <div className="card table-block">
      {data.title && <div className="card-title">{data.title}</div>}
      <div className="table-scroll">
        <table className="jarvis-table">
          <thead>
            <tr>
              {data.columns.map((c, i) => (
                <th key={i}>{String(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, r) => (
              <tr key={r}>
                {/* A row may not be an array (model sent an object/scalar) — coerce. */}
                {(Array.isArray(row) ? row : [row]).map((cell, c) => (
                  <td key={c}>{String(cell)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── Schedule ─────────────────────────────────────────────────────────────── */
function ScheduleBlock({ body }) {
  const [data, err] = parseJSON(body);
  if (err || !Array.isArray(data?.items)) {
    return <StateMessage variant="error">{err ?? "Missing or malformed items"}</StateMessage>;
  }
  return (
    <div className="card sched-block">
      {data.title && <div className="card-title">{data.title}</div>}
      <div className="sched-timeline">
        {data.items.map((item, i) => (
          <div key={i} className="sched-row">
            <span className="sched-time">{item.time}</span>
            <div className="sched-track">
              <div className="sched-dot" />
              {i < data.items.length - 1 && <div className="sched-line" />}
            </div>
            <div className="sched-body">
              <span className="sched-task">{item.task}</span>
              {item.duration && <span className="sched-dur">{item.duration}</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ── Flowchart ────────────────────────────────────────────────────────────── */
function FlowchartBlock({ body }) {
  const [data, err] = parseJSON(body);
  if (err || !Array.isArray(data?.nodes)) {
    return <StateMessage variant="error">{err ?? "Missing or malformed nodes"}</StateMessage>;
  }

  // Build an outgoing-edge-label map so arrows can carry "yes/no" style labels.
  const labelFor = {};
  (Array.isArray(data.edges) ? data.edges : []).forEach((e) => {
    labelFor[e.from] = e.label;
  });

  return (
    <div className="card flow-block">
      {data.title && <div className="card-title">{data.title}</div>}
      <div className="flow-nodes">
        {data.nodes.map((node, i) => {
          const isEnd = i === 0 || i === data.nodes.length - 1;
          return (
            <div key={node.id ?? i} className="flow-step">
              <div className={`flow-node${isEnd ? " flow-node--cap" : ""}`}>{node.label}</div>
              {i < data.nodes.length - 1 && (
                <div className="flow-conn">
                  <span className="flow-arrow">↓</span>
                  {labelFor[node.id] && <span className="flow-edge-lbl">{labelFor[node.id]}</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Action result card ───────────────────────────────────────────────────── */
/** The one button a failed request's reply carries: what fixes it (chatFix.js). Drawn
 *  only where App can act on it. */
function FixButton({ card }) {
  const onFix = useContext(ChatFixContext);
  const label = FIX_LABELS[card.fix];
  if (typeof onFix !== "function" || !label) return null;
  return (
    <button type="button" className="chat-fix" onClick={() => onFix(card)}>
      {label}
    </button>
  );
}

/** The first time the model answered a phrasing with one direct command: run it straight
 *  away next time, without waiting for a second answer (learnedPhrasings.ts). */
function LearnChip({ card }) {
  const [state, setState] = useState("offer");
  if (state === "done")
    return <p className="chat-learn">Remembered. It&apos;s under Memory ▸ Learned phrasings.</p>;
  if (state === "gone")
    return <p className="chat-learn">That phrasing isn&apos;t kept any more.</p>;
  return (
    <div className="chat-learn">
      <span>
        Next time, “{card.said}” can {card.does} straight away.
      </span>
      <button
        type="button"
        className="chat-fix"
        onClick={() => setState(confirmPhrasing(card) ? "done" : "gone")}
      >
        Remember this
      </button>
    </div>
  );
}

const CHIPS = new Set(["artifact", "fix", "learn"]);

function ActionCard({ results, runAction }) {
  const icon = (t) =>
    ({
      open_app: "🪟",
      open: "🪟",
      launch: "🪟",
      close_app: "🗙",
      close: "🗙",
      kill: "🗙",
      open_url: "🌐",
      url: "🌐",
      website: "🌐",
      search_web: "🔍",
      search: "🔍",
      browse: "🔍",
      open_folder: "📁",
      folder: "📁",
      system: "⚙️",
      media: "⏯️",
      volume: "🔊",
      set_volume: "🔊",
      power: "⏻",
      shutdown: "⏻",
      restart: "🔄",
      time: "🕐",
      current_time: "🕐",
      day: "📅",
      date: "📅",
      ip_address: "🛰️",
      ip: "🛰️",
      location: "📍",
      geolocate: "📍",
      internet_speed: "📶",
      speedtest: "📶",
      qr_code: "🔳",
      qr: "🔳",
      screenshot: "📸",
      read_pdf: "📄",
      text_to_pdf: "📝",
      record: "⏺️",
      list_dir: "📂",
      read_file: "📄",
      open_file: "📂",
      generate_image: "🎨",
      image: "🎨",
      web_search: "🔍",
      web_answer: "🔍",
      schedule: "🗓️",
      silence: "🤫",
      sleep_mode: "😴",
      browser: "🌐",
      web: "🌐",
      browser_task: "🤖",
      computer: "🖱",
      computer_task: "🤖",
    })[t] ?? "⚡";
  return (
    <div className="action-cards">
      {results.map((r, i) => (
        <div key={i} className={`action-card${r.ok ? "" : " action-card--fail"}`}>
          <div className="action-card-row">
            <span className="action-ico">{icon(r.type)}</span>
            <span className="action-msg">{r.message}</span>
            <span className="action-state">{r.ok ? "✓" : "✕"}</span>
          </div>
          {r.image &&
            (r.type === "generate_image" ? (
              <div className="action-image-wrap">
                <img className="action-image" src={r.image} alt="generated image" />
                <div className="action-img-btns">
                  <button
                    type="button"
                    className="action-dl"
                    onClick={() => downloadDataUrl(r.image, r.message)}
                  >
                    ⬇ Download
                  </button>
                  {/* Reliable fallback when the in-webview download fails: the
                      backend already saved the file, so open it from disk (the
                      OS viewer can then Save-As anywhere). */}
                  {r.target && typeof runAction === "function" && (
                    <button
                      type="button"
                      className="action-dl"
                      onClick={() => runAction({ type: "open_file", target: r.target })}
                    >
                      📂 Open
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <img
                className={r.type === "screenshot" ? "action-image" : "action-qr"}
                src={r.image}
                alt={r.type === "screenshot" ? "Task screenshot" : "QR code"}
              />
            ))}
          {Array.isArray(r.sources) && r.sources.length > 0 && (
            <div className="action-sources">
              {r.sources.map((s, j) => (
                <span key={j} className="action-source" title={s.uri || ""}>
                  {s.title || s.uri}
                </span>
              ))}
            </div>
          )}
          {Array.isArray(r.findings) && r.findings.length > 0 && (
            <div className="action-findings">
              <div className="action-findings-h">What I found</div>
              <ul>
                {r.findings.map((f, j) => (
                  <li key={j}>{f}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/* ── Segment parser ───────────────────────────────────────────────────────── */
function parseSegments(text) {
  const segments = [];
  const re =
    /\[(CHART[^\]]*|SCHEDULE|FLOWCHART|TABLE)\]([\s\S]*?)\[\/(?:CHART|SCHEDULE|FLOWCHART|TABLE)\]/g;
  let last = 0,
    match;

  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      const plain = text.slice(last, match.index).trim();
      if (plain) segments.push({ kind: "text", content: plain });
    }
    const tagHead = match[1];
    // SCHEDULE/TABLE/FLOWCHART tag heads equal their kind verbatim; only CHART
    // carries a variant suffix (e.g. "CHART:bar"), so collapse just that case.
    const kind = tagHead.startsWith("CHART") ? "CHART" : tagHead;
    segments.push({ kind, tagHead, content: match[2] });
    last = match.index + match[0].length;
  }

  const tail = text.slice(last).trim();
  if (tail) segments.push({ kind: "text", content: tail });
  if (segments.length === 0) segments.push({ kind: "text", content: text });
  return segments;
}

// Block kind → renderer. Non-chart blocks ignore the extra tagHead prop.
const BLOCKS = {
  CHART: ChartBlock,
  TABLE: TableBlock,
  SCHEDULE: ScheduleBlock,
  FLOWCHART: FlowchartBlock,
};

export default function ResponseRenderer({ text, actions, runAction }) {
  // Memoize the parse so a finalized bubble doesn't re-scan its text on every
  // re-render driven by another message still streaming.
  const segments = useMemo(
    () =>
      parseSegments(text).map((seg) =>
        seg.kind === "text" ? { ...seg, blocks: splitCodeFences(seg.content) } : seg,
      ),
    [text],
  );
  // Every code block in the reply: an HTML preview takes in the CSS and JS written beside it.
  const fenced = useMemo(() => segments.flatMap((seg) => seg.blocks ?? []), [segments]);

  return (
    <div className="resp-renderer">
      {segments.map((seg, i) => {
        const Block = BLOCKS[seg.kind];
        if (Block === ChartBlock) {
          return (
            <Suspense
              key={i}
              fallback={<div className="card chart-block" style={{ height: 240 }} />}
            >
              <ChartBlock tagHead={seg.tagHead} body={seg.content} />
            </Suspense>
          );
        }
        if (Block) return <Block key={i} tagHead={seg.tagHead} body={seg.content} />;
        return seg.blocks.map((fb, k) =>
          fb.kind === "code" ? (
            <CodeBlock key={`${i}.${k}`} lang={fb.lang} code={fb.content} siblings={fenced} />
          ) : (
            splitMarkdownTables(fb.content).map((b, j) =>
              b.kind === "table" ? (
                <MarkdownTable key={`${i}.${k}.${j}`} header={b.header} rows={b.rows} />
              ) : BLOCK_MD.test(b.content) ? (
                <DocumentView key={`${i}.${k}.${j}`} text={b.content} className="chat-md" />
              ) : (
                <p key={`${i}.${k}.${j}`} className="chat-text">
                  <InlineMarkdown text={b.content} />
                </p>
              ),
            )
          ),
        );
      })}
      {actions
        ?.filter((a) => a.type === "artifact")
        .map((a) => (
          <ArtifactCard key={a.id} id={a.id} title={a.title} kind={a.kind} />
        ))}
      {actions?.some((a) => !CHIPS.has(a.type)) && (
        <ActionCard results={actions.filter((a) => !CHIPS.has(a.type))} runAction={runAction} />
      )}
      {actions
        ?.filter((a) => a.type === "fix")
        .map((a, i) => (
          <FixButton key={`fix-${i}`} card={a} />
        ))}
      {actions
        ?.filter((a) => a.type === "learn")
        .map((a) => (
          <LearnChip key={`learn-${a.phrase}`} card={a} />
        ))}
    </div>
  );
}
