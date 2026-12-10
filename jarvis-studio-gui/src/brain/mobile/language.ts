/**
 * The language JARVIS answers and speaks in, on this phone only.
 *
 * `auto` follows the phone: an Italian device gets Italian, anything else English (the
 * app's UI ships in those two). The choice carries three things that must agree, or the
 * assistant answers Italian in an English voice: the prompt, the speech recogniser
 * (Whisper/Chirp) and the TTS voice.
 *
 * Not covered here: the wake word. "Hey Jarvis" is a fixed on-device model; an Italian
 * saying it works, a different phrase would need a different model.
 */

export type LanguageChoice = "auto" | "en" | "it";
export type Language = "en" | "it";

const KEY = "jarvis.android.language.v1";

export const LANGUAGE_CHOICES: readonly LanguageChoice[] = ["auto", "en", "it"];

/** Labels for the Settings picker (each in its own language). */
export const LANGUAGE_LABELS: Record<LanguageChoice, string> = {
  auto: "Automatic",
  en: "English",
  it: "Italiano",
};

export function isLanguageChoice(value: unknown): value is LanguageChoice {
  return typeof value === "string" && (LANGUAGE_CHOICES as readonly string[]).includes(value);
}

function deviceTag(): string {
  try {
    return globalThis.navigator?.language || "en-US";
  } catch {
    return "en-US";
  }
}

export function loadLanguageChoice(): LanguageChoice {
  try {
    const raw = localStorage.getItem(KEY);
    return isLanguageChoice(raw) ? raw : "auto";
  } catch {
    return "auto";
  }
}

export function saveLanguageChoice(value: unknown): LanguageChoice {
  const next: LanguageChoice = isLanguageChoice(value) ? value : "auto";
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Private mode or full quota: the choice still applies to this session.
  }
  return next;
}

/** The language the phone itself is set to, as far as this app cares (it/en). */
export function deviceLanguage(): Language {
  return deviceTag().toLowerCase().startsWith("it") ? "it" : "en";
}

/** What JARVIS should answer in: the explicit choice, or the phone's language. */
export function resolvedLanguage(choice: LanguageChoice = loadLanguageChoice()): Language {
  return choice === "auto" ? deviceLanguage() : choice;
}

/**
 * The BCP-47 tag for a TTS voice and Cloud STT. Italian always asks for `it-IT`: Chirp/
 * Whisper list that locale, while the phone may report a variant (`it-CH`) they reject.
 * English in automatic keeps the phone's own tag, so `en-GB` still gets a British voice.
 */
export function speechLocale(choice: LanguageChoice = loadLanguageChoice()): string {
  if (choice === "it") return "it-IT";
  if (choice === "en") return "en-US";
  if (resolvedLanguage(choice) === "it") return "it-IT";
  const tag = deviceTag();
  return tag.toLowerCase().startsWith("en") ? tag : "en-US";
}

/** Whisper's `language` field: the ISO-639-1 code. */
export function whisperLanguage(choice: LanguageChoice = loadLanguageChoice()): "en" | "it" {
  return resolvedLanguage(choice);
}
