import { useEffect, useState } from "react";

// The exact words of a message waiting for Send, with Edit where the words live in a native
// decision row (F4). Saving changes the words only; nothing goes until the user taps Send.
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
        {text && <div className="perm-quote">“{text}”</div>}
        {editable && onEdit && (
          <button
            type="button"
            className="perm-edit"
            onClick={() => {
              setError("");
              setEditing(text ?? "");
            }}
          >
            Edit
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
    <div className="perm-edit-box">
      <textarea
        className="perm-quote perm-edit-input"
        value={draft}
        maxLength={2000}
        rows={4}
        autoFocus
        aria-label="Message words"
        onChange={(event) => setDraft(event.target.value)}
      />
      {error && <div className="perm-edit-error">{error}</div>}
      <div className="perm-edit-actions">
        <button type="button" className="perm-edit" onClick={() => setEditing(null)}>
          Keep the old words
        </button>
        <button
          type="button"
          className="perm-edit"
          disabled={saving || !draft.trim()}
          onClick={save}
        >
          {saving ? "Saving…" : "Save words"}
        </button>
      </div>
    </div>
  );
}
