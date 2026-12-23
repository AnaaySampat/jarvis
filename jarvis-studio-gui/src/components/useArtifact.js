/* useArtifact.js — one thing JARVIS made, open on screen (brain/artifacts.ts): the version
   shown, what can be done with it, and the text while it is being changed. The desktop's sheet
   (Artifacts.jsx) and the phone's page (pages/chats/MadePage.jsx) draw it their own way. */
import { useEffect, useState } from "react";
import {
  ARTIFACT_SAVED,
  deleteArtifact,
  documentHtml,
  fileName,
  getArtifact,
  restoreVersion,
  runnablePage,
  saveDraft,
  showOnScreen,
} from "../brain/artifacts";
import { artifactAction } from "../brain/platform";

export function useArtifact(id) {
  const [artifact, setArtifact] = useState(undefined); // undefined: loading, null: gone
  const [at, setAt] = useState(null); // the earlier version on screen; null: the current one
  const [note, setNote] = useState("");
  // In the editor: the text as typed, the text it started from, and the version that was.
  const [editing, setEditing] = useState(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      getArtifact(id).then(
        (a) => live && setArtifact(a ?? null),
        () => live && setArtifact(null),
      );
    load();
    // A change JARVIS makes (edit_artifact) shows here as it lands.
    const onSaved = (e) => e.detail === id && load();
    globalThis.addEventListener(ARTIFACT_SAVED, onSaved);
    return () => {
      live = false;
      globalThis.removeEventListener(ARTIFACT_SAVED, onSaved);
    };
  }, [id]);
  // What JARVIS's editor changes when the user says "fix this" without naming one.
  useEffect(() => showOnScreen(id), [id]);

  // Everything below acts on the version on screen.
  const shown = artifact && at !== null ? artifact.versions[at] : artifact;
  const count = (artifact?.versions?.length ?? 0) + 1;
  const position = at === null ? count : at + 1;
  /** Show version `n`, from 1; the last one is the current one. */
  const show = (n) => {
    setAt(n >= count ? null : Math.max(0, n - 1));
    setNote("");
  };
  const restore = async () => {
    try {
      const restored = await restoreVersion(id, at);
      if (!restored) return setNote("That version is gone.");
      setArtifact(restored);
      setAt(null);
      setNote("Restored. The version it replaced is kept as well.");
    } catch {
      setNote("Couldn't restore it.");
    }
  };
  /** "open" (the native viewer), "print" (Save as PDF) or "share". */
  const act = async (action) => {
    setNote("");
    const content =
      action === "open"
        ? runnablePage(shown.content)
        : action === "print"
          ? documentHtml(shown.title, shown.content)
          : shown.content;
    const r = await artifactAction(
      action,
      action === "share" ? fileName(shown) : shown.title,
      content,
    );
    if (!r.ok) setNote(r.summary || "That didn't work.");
  };
  const edit = () => {
    setNote("");
    setEditing({ text: artifact.content, start: artifact.content, base: artifact.updated });
  };
  const type = (text) => setEditing((ed) => ({ ...ed, text }));
  /** Leave the editor, saving what was typed; false (with the reason shown) if it couldn't. */
  const finishEdit = async () => {
    if (editing.text !== editing.start) {
      const r = await saveDraft(id, editing.text);
      if (!r.ok) {
        setNote(r.summary);
        return false;
      }
      setNote("Saved. The version before it is kept: step back to see it.");
    }
    setEditing(null);
    return true;
  };
  const discard = () => setEditing(null);
  const copy = () =>
    navigator.clipboard
      ?.writeText(shown.content)
      .then(() => setNote("Copied."))
      .catch(() => setNote("Couldn't copy it."));
  /** True once it is gone. */
  const remove = async () => {
    try {
      await deleteArtifact(id);
      return true;
    } catch {
      setNote("Couldn't delete it.");
      return false;
    }
  };

  return {
    artifact,
    shown,
    at,
    count,
    position,
    note,
    editing,
    show,
    restore,
    act,
    edit,
    type,
    finishEdit,
    discard,
    copy,
    remove,
  };
}
