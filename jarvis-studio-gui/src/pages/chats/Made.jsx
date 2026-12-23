/* Made.jsx — what JARVIS made: small pictures of each, and one of them whole, with its
   versions. The work is useArtifact.js's; a page only ever runs in the native viewer. */
import { useContext, useState } from "react";
import { Head, Note, Row, Voice } from "../../components/page";
import { DocumentView } from "../../components/Markdown";
import { PageBarContext } from "../../components/pageBar";
import Sheet, { HeaderButton } from "../../components/Sheet";
import { useArtifact } from "../../components/useArtifact";
import { isPreviewableCode } from "../../brain/formatting";
import { clockAt, dayWords } from "../dates";
import { Sure } from "../settings/parts";
import Preview from "./Preview";
import "./chats.css";

const KIND = { page: "Web page", doc: "Document", code: "Code" };

/** The pictures. `items` as brain/artifacts.ts lists them. */
export function MadeGrid({ items, onOpen }) {
  return (
    <div className="ch-made">
      {items.map((a) => (
        <button key={a.id} type="button" onClick={() => onOpen(a.id)}>
          <Preview thing={a} />
          <span>{a.title}</span>
        </button>
      ))}
    </div>
  );
}

/** Everything it made. `items` null: still being read. */
export function MadeList({ items, onOpen, onClose }) {
  return (
    <Sheet open title="Things I made for you" onClose={onClose}>
      {items?.length === 0 && (
        <Voice>
          Nothing yet. Ask me to make something, like a tip calculator or your notes as a document.
        </Voice>
      )}
      {items?.length > 0 && <MadeGrid items={items} onOpen={onOpen} />}
    </Sheet>
  );
}

const day = (ts, now) => dayWords(ts, now);

/** `onBack` leads to the list it was opened from; without one it was opened from a chat. */
export function MadePage({ id, onClose, onBack }) {
  const it = useArtifact(id);
  const { artifact, shown, at, count, position, note, editing } = it;
  const [over, setOver] = useState(null); // "more" | "versions" | "delete" | "discard"
  const [now] = useState(() => Date.now());
  const bar = useContext(PageBarContext);
  const leave = onBack ?? onClose;
  if (artifact === undefined) return null;
  if (artifact === null)
    return (
      <Sheet open title="Gone" onClose={leave}>
        <Voice>This was deleted.</Voice>
      </Sheet>
    );

  if (editing)
    return (
      <>
        <Sheet
          open
          title="Edit it"
          className="ch-edit"
          onClose={() => void it.finishEdit()}
          action={{ label: "Save", go: true, onClick: () => void it.finishEdit() }}
          actions={
            <button
              type="button"
              className="pg-tool"
              onClick={() => (editing.text === editing.start ? it.discard() : setOver("discard"))}
            >
              Discard
            </button>
          }
        >
          {artifact.updated !== editing.base && (
            <Note>I changed this while you were editing. Saving keeps my version too.</Note>
          )}
          {note && (
            <p className="pg-note" role="status">
              {note}
            </p>
          )}
          <textarea
            className={artifact.kind === "doc" ? "ch-editor" : "ch-editor ch-editor--code"}
            aria-label={`Edit ${artifact.title}`}
            value={editing.text}
            onChange={(e) => it.type(e.target.value)}
            spellCheck={artifact.kind === "doc"}
          />
        </Sheet>
        <Sure
          open={over === "discard"}
          title="Discard your changes?"
          keep="Keep them"
          go="Discard them"
          onGo={it.discard}
          onClose={() => setOver(null)}
        >
          What you typed since you opened this goes. The saved one stays as it was.
        </Sure>
      </>
    );

  const runs =
    shown.kind === "page" ||
    (shown.kind === "code" && isPreviewableCode(shown.language ?? "", shown.content));
  const change = bar?.say && {
    label: "Change something",
    onClick: () => bar.say(`In “${artifact.title}”, `),
  };
  const kind =
    shown.kind === "code" && shown.language
      ? `${shown.language[0].toUpperCase()}${shown.language.slice(1)} code`
      : KIND[shown.kind];
  const title =
    count > 1 ? `Version ${position}, ${day(shown.updated, now)}` : (kind ?? "Document");
  const then = (run) => () => {
    setOver(null);
    run();
  };
  return (
    <>
      <Sheet
        open
        title={title}
        onClose={leave}
        action={
          at !== null
            ? { label: "Bring this one back", onClick: () => void it.restore() }
            : runs
              ? { label: "Open it", onClick: () => void it.act("open") }
              : change || undefined
        }
        second={at === null && runs && change ? { ...change, label: "Change it" } : undefined}
        actions={<HeaderButton icon="more" label="More" onClick={() => setOver("more")} />}
      >
        <p className="pg-title">{shown.title}</p>
        {note && (
          <p className="pg-note ch-note" role="status">
            {note}
          </p>
        )}
        {shown.kind === "doc" && (
          <div className="ch-page">
            <DocumentView text={shown.content} />
          </div>
        )}
        {shown.kind === "page" && (
          <>
            <button
              type="button"
              className="ch-window"
              aria-label="Open it"
              onClick={() => void it.act("open")}
            >
              <Preview thing={shown} big />
            </button>
            <Note>A still picture. What moves or answers you starts when you open it.</Note>
          </>
        )}
        {shown.kind === "code" && (
          <pre className="ch-code" data-wide>
            <code>{shown.content}</code>
          </pre>
        )}
      </Sheet>
      <Sheet open={over === "more"} low title={artifact.title} onClose={() => setOver(null)}>
        <Row title="Share it" onClick={then(() => void it.act("share"))} />
        {shown.kind === "doc" && (
          <Row title="Save as a PDF" onClick={then(() => void it.act("print"))} />
        )}
        <Row title="Copy the text" onClick={then(() => void it.copy())} />
        {at === null && <Row title="Edit it yourself" onClick={then(it.edit)} />}
        {count > 1 && (
          <Row
            title="Older versions"
            sub={`${count - 1} kept`}
            onClick={() => setOver("versions")}
          />
        )}
        <Row title="Delete it" stop onClick={() => setOver("delete")} />
      </Sheet>
      <Sheet open={over === "versions"} title="Versions" onClose={() => setOver(null)}>
        <Head>{artifact.title}</Head>
        {Array.from({ length: count }, (_, i) => count - i).map((n) => {
          const v = n === count ? artifact : artifact.versions[n - 1];
          return (
            <Row
              key={n}
              title={n === count ? `Version ${n}, the one now` : `Version ${n}`}
              sub={`${day(v.updated, now)}, ${clockAt(v.updated)}`}
              onClick={then(() => it.show(n))}
            />
          );
        })}
      </Sheet>
      <Sure
        open={over === "delete"}
        title={`Delete “${artifact.title}”?`}
        go="Delete it"
        onGo={() => void it.remove().then((gone) => gone && leave())}
        onClose={() => setOver(null)}
      >
        {count > 1
          ? `All ${count} versions of it go, from this phone. This can’t be undone.`
          : "It goes from this phone. This can’t be undone."}
      </Sure>
    </>
  );
}
