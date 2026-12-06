/**
 * What this phone calls its assistant, and what the assistant calls the user.
 *
 * A name is presentation, not identity: the wake word ("Hey Jarvis"), the Android app
 * label and every tool keep their names. What changes is how the home screen introduces
 * it and how the model speaks (systemPrompt.ts), which is what a custom name is for.
 *
 * Stored beside the screen config in localStorage, so it survives a restart and needs
 * no native bridge. A value that fails validation falls back to the default rather than
 * reaching the prompt or the HUD.
 */

export interface Identity {
  /** What the assistant is called on this phone. */
  assistantName: string;
  /** How it addresses the user: "sir", a first name, a nickname. */
  addressAs: string;
}

const KEY = "jarvis.android.identity.v1";

export const DEFAULT_IDENTITY: Identity = { assistantName: "JARVIS", addressAs: "sir" };

/** One line of printable text: no control characters or markup, collapsed spaces. */
function clean(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function loadIdentity(): Identity {
  let stored: Partial<Identity> = {};
  try {
    const raw = localStorage.getItem(KEY);
    stored = raw ? (JSON.parse(raw) as Partial<Identity>) : {};
  } catch {
    // No storage (a browser preview in private mode, a test) → the defaults.
    stored = {};
  }
  return {
    assistantName: clean(stored.assistantName, 24) || DEFAULT_IDENTITY.assistantName,
    addressAs: clean(stored.addressAs, 32) || DEFAULT_IDENTITY.addressAs,
  };
}

/** Save the fields given; an omitted one keeps its stored value, an empty one resets it. */
export function saveIdentity(patch: Partial<Identity>): Identity {
  const prev = loadIdentity();
  const next: Identity = {
    assistantName:
      patch.assistantName === undefined
        ? prev.assistantName
        : clean(patch.assistantName, 24) || DEFAULT_IDENTITY.assistantName,
    addressAs:
      patch.addressAs === undefined
        ? prev.addressAs
        : clean(patch.addressAs, 32) || DEFAULT_IDENTITY.addressAs,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Quota or private mode: the name still applies to this session.
  }
  return next;
}
