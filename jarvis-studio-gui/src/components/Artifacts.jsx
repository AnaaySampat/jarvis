// Artifacts.jsx — the pages, documents and code JARVIS makes (make_artifact,
// brain/artifacts.ts): the card in the chat, the artifact opened full screen, and the
// Artifacts page in the ☰ menu. A page never runs here: Run (and Preview, for HTML or SVG
// code) hands it to the native viewer (ArtifactViewer.kt), a WebView with no way back into
// JARVIS. Edit opens the text in the editor; JARVIS edits the same text with edit_artifact
// (loaded only when it asks for the editor tools), and the open sheet shows its change.
import { useEffect, useState } from "react";
import Sheet, { ActionRow, Group, HeaderButton } from "./Sheet";
import Icon from "./Icon";
import { DocumentView } from "./Markdown";
import { listArtifacts } from "../brain/artifacts";
import { isPreviewableCode } from "../brain/formatting";
import { MadePage, MadeList } from "../pages/chats/Made";
import { IS_MOBILE } from "../utils/phone";
import { useArtifact } from "./useArtifact";
import "./artifacts.css";

const KIND = {
  page: { icon: "globe", label: "Web page" },
  doc: { icon: "note", label: "Document" },
  code: { icon: "terminal", label: "Code" },
};

function describe(a) {
  const kind =
    a.kind === "code" && a.language ? `Code · ${a.language}` : (KIND[a.kind] ?? KIND.doc).label;
  const day = new Date(a.updated).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const versions = a.versions?.length ? ` · ${a.versions.length + 1} versions` : "";
  return `${kind} · ${day}${versions}`;
}

/** One artifact, full screen: run, read or copy it, edit it, step back through its versions
 *  and restore one, share it, save a document as PDF, delete it. */
function ArtifactSheet(props) {
  return IS_MOBILE ? <MadePage {...props} /> : <DesktopSheet {...props} />;
}

function DesktopSheet({ id, onClose, onBack }) {
  const it = useArtifact(id);
  const { artifact, shown, at, count, position, note, editing } = it;
  const { act, edit, restore, copy, finishEdit } = it;
  const [confirming, setConfirming] = useState(false);
  const step = (by) => it.show(position + by);
  const remove = async () => {
    if (!confirming) return setConfirming(true);
    if (await it.remove()) (onBack ?? onClose)();
  };

  return (
    <Sheet
      open
      title={artifact?.title || "Artifact"}
      sub={artifact ? describe(artifact) : undefined}
      // Leaving with unsaved typing saves it first: Back leaves the editor, × the artifact.
      onClose={editing ? () => finishEdit().then((ok) => ok && onClose()) : onClose}
      onBack={editing ? finishEdit : onBack}
      backLabel={artifact?.title}
      className="artifact-sheet"
      actions={
        artifact &&
        !editing && <HeaderButton icon="share" label="Share" onClick={() => act("share")} />
      }
      footer={
        artifact &&
        (editing ? (
          <button type="button" className="artifact-delete" onClick={it.discard}>
            Discard changes
          </button>
        ) : (
          <button type="button" className="artifact-delete" onClick={remove}>
            {confirming ? "Tap again to delete" : "Delete"}
          </button>
        ))
      }
    >
      {editing ? (
        <div className="sp-page">
          <button type="button" className="artifact-run" onClick={finishEdit}>
            <Icon name="check" size={18} />
            Done
          </button>
          {artifact && artifact.updated !== editing.base && (
            <p className="artifact-note" role="status">
              JARVIS changed this while you were editing. Saving keeps its version in the history.
            </p>
          )}
          {note && (
            <p className="artifact-note" role="status">
              {note}
            </p>
          )}
          <textarea
            className={`artifact-editor${artifact?.kind === "doc" ? "" : " artifact-editor--code"}`}
            aria-label={`Edit ${artifact?.title ?? "artifact"}`}
            value={editing.text}
            onChange={(e) => it.type(e.target.value)}
            spellCheck={artifact?.kind === "doc"}
          />
        </div>
      ) : (
        <div className="sp-page">
          {artifact === null && <p className="artifact-note">This artifact was deleted.</p>}
          {count > 1 && (
            <div className="artifact-versions">
              <button
                type="button"
                aria-label="Older version"
                disabled={position === 1}
                onClick={() => step(-1)}
              >
                <Icon name="chevronLeft" size={18} />
              </button>
              <span>
                Version {position} of {count}
                {at === null ? " · current" : ""}
              </span>
              <button
                type="button"
                aria-label="Newer version"
                disabled={at === null}
                onClick={() => step(1)}
              >
                <Icon name="chevronRight" size={18} />
              </button>
            </div>
          )}
          {at !== null && (
            <button type="button" className="artifact-second" onClick={restore}>
              <Icon name="undo" size={17} />
              Restore this version
            </button>
          )}
          {(shown?.kind === "page" ||
            (shown?.kind === "code" && isPreviewableCode(shown.language ?? "", shown.content))) && (
            <button type="button" className="artifact-run" onClick={() => act("open")}>
              <Icon name="play" size={18} />
              {shown.kind === "page" ? "Run" : "Preview"}
            </button>
          )}
          {shown?.kind === "doc" && (
            <button type="button" className="artifact-second" onClick={() => act("print")}>
              <Icon name="download" size={17} />
              Save as PDF
            </button>
          )}
          {artifact && at === null && (
            <button type="button" className="artifact-second" onClick={edit}>
              <Icon name="pencil" size={17} />
              Edit
            </button>
          )}
          {note && (
            <p className="artifact-note" role="status">
              {note}
            </p>
          )}
          {shown?.kind === "doc" && <DocumentView text={shown.content} />}
          {shown && shown.kind !== "doc" && (
            <div className="artifact-code">
              <button type="button" className="artifact-copy" onClick={copy}>
                <Icon name="copy" size={15} />
                Copy
              </button>
              <pre>
                <code>{shown.content}</code>
              </pre>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** The card a make_artifact reply carries in the chat (useChatActivity). */
export function ArtifactCard({ id, title, kind }) {
  const [open, setOpen] = useState(false);
  const k = KIND[kind] ?? KIND.doc;
  return (
    <>
      <button type="button" className="artifact-card" onClick={() => setOpen(true)}>
        <span className="artifact-card__ico">
          <Icon name={k.icon} size={20} />
        </span>
        <span className="artifact-card__text">
          <span className="artifact-card__title">{title}</span>
          <small>{k.label} · tap to open</small>
        </span>
        <Icon name="chevronRight" size={16} />
      </button>
      {open && <ArtifactSheet id={id} onClose={() => setOpen(false)} />}
    </>
  );
}

/** ☰ ▸ Artifacts: everything JARVIS has made, newest first. */
export function ArtifactsPage({ open, onClose }) {
  const [items, setItems] = useState(null);
  const [openId, setOpenId] = useState(null);
  useEffect(() => {
    if (open) listArtifacts().then(setItems, () => setItems([]));
  }, [open, openId]);
  const close = () => {
    setOpenId(null);
    onClose();
  };
  if (!open) return null;
  // One sheet at a time: the artifact replaces the list, and Back returns to it.
  if (openId) return <ArtifactSheet id={openId} onClose={close} onBack={() => setOpenId(null)} />;
  if (IS_MOBILE) return <MadeList items={items} onOpen={setOpenId} onClose={close} />;
  return (
    <Sheet open title="Artifacts" sub="Pages, documents and code JARVIS made" onClose={close}>
      <div className="sp-page">
        {items?.length === 0 && (
          <p className="artifact-empty">
            Nothing yet. Ask JARVIS to make something, like “make me a tip calculator” or “write my
            photosynthesis notes up as a document”.
          </p>
        )}
        {items?.length > 0 && (
          <Group>
            {items.map((a) => (
              <ActionRow
                key={a.id}
                icon={(KIND[a.kind] ?? KIND.doc).icon}
                title={a.title}
                desc={describe(a)}
                onClick={() => setOpenId(a.id)}
              />
            ))}
          </Group>
        )}
      </div>
    </Sheet>
  );
}
