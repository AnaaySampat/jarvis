// Artifacts.jsx — the pages, documents and code JARVIS makes (make_artifact,
// brain/artifacts.ts): the card in the chat, the artifact opened full screen, and the
// Artifacts page in the ☰ menu. A page never runs here: Run hands it to the native viewer
// (ArtifactViewer.kt), a WebView with no way back into JARVIS.
import { useEffect, useState } from "react";
import Sheet, { ActionRow, Group, HeaderButton } from "./Sheet";
import Icon from "./Icon";
import { DocumentView } from "./Markdown";
import {
  deleteArtifact,
  fileName,
  getArtifact,
  listArtifacts,
  runnablePage,
} from "../brain/artifacts";
import { artifactAction } from "../brain/platform";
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
  return `${kind} · ${day}`;
}

/** One artifact, full screen: run, read or copy it, share it, delete it. */
function ArtifactSheet({ id, onClose, onBack }) {
  const [artifact, setArtifact] = useState(undefined); // undefined: loading, null: gone
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    let live = true;
    getArtifact(id).then(
      (a) => live && setArtifact(a ?? null),
      () => live && setArtifact(null),
    );
    return () => {
      live = false;
    };
  }, [id]);

  const act = async (action) => {
    setNote("");
    const r = await artifactAction(
      action,
      action === "share" ? fileName(artifact) : artifact.title,
      action === "open" ? runnablePage(artifact.content) : artifact.content,
    );
    if (!r.ok) setNote(r.summary || "That didn't work.");
  };
  const copy = () =>
    navigator.clipboard
      ?.writeText(artifact.content)
      .then(() => setNote("Copied."))
      .catch(() => setNote("Couldn't copy it."));
  const remove = async () => {
    if (!confirming) return setConfirming(true);
    try {
      await deleteArtifact(id);
      (onBack ?? onClose)();
    } catch {
      setNote("Couldn't delete it.");
    }
  };

  return (
    <Sheet
      open
      title={artifact?.title || "Artifact"}
      sub={artifact ? describe(artifact) : undefined}
      onClose={onClose}
      onBack={onBack}
      backLabel={artifact?.title}
      className="artifact-sheet"
      actions={artifact && <HeaderButton icon="share" label="Share" onClick={() => act("share")} />}
      footer={
        artifact && (
          <button type="button" className="artifact-delete" onClick={remove}>
            {confirming ? "Tap again to delete" : "Delete"}
          </button>
        )
      }
    >
      <div className="sp-page">
        {artifact === null && <p className="artifact-note">This artifact was deleted.</p>}
        {artifact?.kind === "page" && (
          <button type="button" className="artifact-run" onClick={() => act("open")}>
            <Icon name="play" size={18} />
            Run
          </button>
        )}
        {note && (
          <p className="artifact-note" role="status">
            {note}
          </p>
        )}
        {artifact?.kind === "doc" && <DocumentView text={artifact.content} />}
        {artifact && artifact.kind !== "doc" && (
          <div className="artifact-code">
            <button type="button" className="artifact-copy" onClick={copy}>
              <Icon name="copy" size={15} />
              Copy
            </button>
            <pre>
              <code>{artifact.content}</code>
            </pre>
          </div>
        )}
      </div>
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
