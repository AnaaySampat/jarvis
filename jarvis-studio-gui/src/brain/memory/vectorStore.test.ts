import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// A real localStorage stand-in, in place before the module makes its storage.
const storage = vi.hoisted(() => {
  const entries = new Map<string, string>();
  const ls = {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => void entries.set(k, String(v)),
    removeItem: (k: string) => void entries.delete(k),
  };
  (globalThis as { localStorage?: unknown }).localStorage = ls;
  return { entries, ls };
});
vi.mock("../providers/vertexAuth", () => ({
  getAccessToken: async () => "token",
  extractProjectId: () => "project",
}));
vi.mock("../tools/httpClient", () => ({ platformFetch: () => vi.fn() }));

import { addVectorRecord, deleteVectorRecordByText, loadVectors, searchTopK } from "./vectorStore";

const KEY = "jarvis.android.embeddings.v1";
afterAll(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("vector store (semantic recall's records)", () => {
  beforeEach(() => storage.entries.clear());

  it("reads back what was saved, and each caller gets its own array", () => {
    addVectorRecord("1", "likes tea", [1, 0]);
    addVectorRecord("2", "lives in Pune", [0, 1]);
    const first = loadVectors();
    first.pop();
    expect(loadVectors().map((r) => r.text)).toEqual(["likes tea", "lives in Pune"]);
    expect(searchTopK([0, 1], 1).map((r) => r.text)).toEqual(["lives in Pune"]);
  });

  it("follows a write it didn't make instead of answering from a stale copy", () => {
    addVectorRecord("1", "likes tea", [1, 0]);
    expect(loadVectors()).toHaveLength(1);
    storage.ls.setItem(
      KEY,
      JSON.stringify([{ id: "9", text: "from elsewhere", vector: [1, 1], timestamp: 0 }]),
    );
    expect(loadVectors().map((r) => r.text)).toEqual(["from elsewhere"]);
    storage.ls.removeItem(KEY);
    expect(loadVectors()).toEqual([]);
  });

  it("a write that fails leaves the records as stored", () => {
    addVectorRecord("1", "likes tea", [1, 0]);
    const setItem = storage.ls.setItem;
    storage.ls.setItem = () => {
      throw new Error("quota");
    };
    try {
      addVectorRecord("2", "lives in Pune", [0, 1]);
      deleteVectorRecordByText("likes tea");
    } finally {
      storage.ls.setItem = setItem;
    }
    expect(loadVectors().map((r) => r.text)).toEqual(["likes tea"]);
  });
});
