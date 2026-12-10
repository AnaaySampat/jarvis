import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deviceLanguage,
  isLanguageChoice,
  loadLanguageChoice,
  resolvedLanguage,
  saveLanguageChoice,
  speechLocale,
  whisperLanguage,
} from "./language";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage() as unknown as Storage,
    configurable: true,
  });
  vi.stubGlobal("navigator", { language: "en-US" });
});

afterEach(() => vi.unstubAllGlobals());

describe("language", () => {
  it("starts automatic", () => {
    expect(loadLanguageChoice()).toBe("auto");
    expect(resolvedLanguage()).toBe("en");
    expect(speechLocale()).toBe("en-US");
    expect(whisperLanguage()).toBe("en");
  });

  it("follows an Italian phone when automatic — voice and recogniser together", () => {
    vi.stubGlobal("navigator", { language: "it-IT" });
    expect(deviceLanguage()).toBe("it");
    expect(resolvedLanguage()).toBe("it");
    expect(speechLocale()).toBe("it-IT");
    expect(whisperLanguage()).toBe("it");
  });

  it("keeps an explicit choice even when the phone is set the other way", () => {
    vi.stubGlobal("navigator", { language: "it-IT" });
    saveLanguageChoice("en");
    expect(resolvedLanguage()).toBe("en");
    expect(speechLocale()).toBe("en-US");
    expect(whisperLanguage()).toBe("en");
  });

  it("speaks Italian on an English phone once Italian is chosen", () => {
    saveLanguageChoice("it");
    expect(resolvedLanguage()).toBe("it");
    expect(speechLocale()).toBe("it-IT");
    expect(whisperLanguage()).toBe("it");
  });

  it("uses it-IT even from a regional Italian phone, a locale the recognisers list", () => {
    vi.stubGlobal("navigator", { language: "it-CH" });
    expect(speechLocale()).toBe("it-IT");
  });

  it("accepts only the three choices and falls back to automatic", () => {
    expect(isLanguageChoice("it")).toBe(true);
    expect(isLanguageChoice("de")).toBe(false);
    expect(saveLanguageChoice("de")).toBe("auto");
    expect(loadLanguageChoice()).toBe("auto");
    localStorage.setItem("jarvis.android.language.v1", "{not json");
    expect(loadLanguageChoice()).toBe("auto");
  });
});
