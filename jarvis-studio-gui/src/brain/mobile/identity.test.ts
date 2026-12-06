import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_IDENTITY, loadIdentity, saveIdentity } from "./identity";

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
});

describe("identity", () => {
  it("starts as JARVIS / sir", () => {
    expect(loadIdentity()).toEqual(DEFAULT_IDENTITY);
  });

  it("keeps a saved name across reads", () => {
    saveIdentity({ assistantName: "Friday", addressAs: "boss" });
    expect(loadIdentity()).toEqual({ assistantName: "Friday", addressAs: "boss" });
  });

  it("patches one field without losing the other", () => {
    saveIdentity({ assistantName: "Friday", addressAs: "boss" });
    saveIdentity({ assistantName: "Karen" });
    expect(loadIdentity()).toEqual({ assistantName: "Karen", addressAs: "boss" });
  });

  it("resets an empty field to its default", () => {
    saveIdentity({ assistantName: "Friday", addressAs: "boss" });
    saveIdentity({ assistantName: "   " });
    expect(loadIdentity().assistantName).toBe("JARVIS");
    expect(loadIdentity().addressAs).toBe("boss");
  });

  it("strips markup and control characters before they reach a prompt", () => {
    const saved = saveIdentity({ assistantName: "<b>Eve</b>\nJarvis", addressAs: "a\u0000b" });
    expect(saved.assistantName).toBe("b Eve /b Jarvis");
    expect(saved.addressAs).toBe("a b");
  });

  it("falls back to the defaults when storage holds nonsense", () => {
    localStorage.setItem("jarvis.android.identity.v1", "{not json");
    expect(loadIdentity()).toEqual(DEFAULT_IDENTITY);
  });
});
