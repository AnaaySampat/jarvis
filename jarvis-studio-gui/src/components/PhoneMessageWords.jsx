import { useEffect, useState } from "react";
import { Acts } from "./page";

// The exact words of a message waiting for Send, looking the way they will arrive. They can be
// changed where they live in a native decision row (F4). Saving changes the words only; nothing
// goes until the user taps Send, and Send isn't there while they are being changed.
export default function PhoneMessageWords({ text, editable, onEdit, onEditingChange }) {
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const editing = draft !== null;
  // A card that closes mid-edit must not leave Send switched off for the next one.
  useEffect(() => () => onEditingChange?.(false), [onEditingChange]);
  const setEditing = (value) => {
    setDraft(value);
    onEditingChange?.(value !== null);
  };

  if (!editing) {
    return (
      <>
        {text && <p className="pg-bubble pq-words">{text}</p>}
        {editable && onEdit && (
          <button
            type="button"
            className="pg-link"
            onClick={() => {
              setError("");
              setEditing(text ?? "");
            }}
          >
            Change the words
          </button>
        )}
      </>
    );
  }

  const save = async () => {
    const words = draft.trim();
    if (!words || saving) return;
    setSaving(true);
    setError("");
    const res = await onEdit(words).catch(() => null);
    setSaving(false);
    if (res?.ok) setEditing(null);
    else setError(res?.summary || "Couldn't change the words.");
  };

  return (
    <>
      <textarea
        className="pg-bubble pq-words"
        value={draft}
        maxLength={2000}
        rows={4}
        autoFocus
        aria-label="Message words"
        onChange={(event) => setDraft(event.target.value)}
      />
      {error && (
        <p className="pq-bad" role="alert">
          {error}
        </p>
      )}
      <Acts>
        <button type="button" className="pg-main" disabled={saving || !draft.trim()} onClick={save}>
          {saving ? "Saving…" : "Save words"}
        </button>
        <button type="button" className="pg-second" onClick={() => setEditing(null)}>
          Keep the old words
        </button>
      </Acts>
    </>
  );
}
