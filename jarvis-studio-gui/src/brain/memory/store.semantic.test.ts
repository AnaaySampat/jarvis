/** Semantic recall as the fact store uses it (memory/vectorStore.ts mocked: no network). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const vectors = vi.hoisted(() => ({
  records: [] as Array<{ id: string; text: string; vector: number[]; timestamp: number }>,
  embed: undefined as undefined | ((text: string) => Promise<number[]>),
}));
vi.mock("./vectorStore", () => ({
  generateEmbedding: vi.fn((text: string) => vectors.embed!(text)),
  loadVectors: vi.fn(() => [...vectors.records]),
  searchTopK: vi.fn(() => vectors.records.slice(0, 3)),
  addVectorRecord: vi.fn((id: string, text: string, vector: number[]) => {
    vectors.records.push({ id, text, vector, timestamp: 0 });
  }),
  deleteVectorRecordByText: vi.fn((text: string) => {
    vectors.records = vectors.records.filter((r) => r.text !== text);
  }),
  clearVectors: vi.fn(() => {
    vectors.records = [];
  }),
}));

import * as vectorStore from "./vectorStore";
import { PersistentStore, makeKV } from "./store";

const SA = '{"client_email":"x","private_key":"y","project_id":"p"}';

describe("semantic recall around the fact store", () => {
  beforeEach(() => {
    vectors.records = [];
    vectors.embed = async () => [1, 0];
    vi.clearAllMocks();
  });

  it("answers remember once the fact is saved, and indexes it after", async () => {
    let finish!: (v: number[]) => void;
    vectors.embed = () => new Promise((resolve) => (finish = resolve));
    const store = new PersistentStore(makeKV());
    const reply = await store.remember("My sister is Asha", SA);
    expect(reply.ok).toBe(true);
    expect(await store.listFacts()).toEqual([
      expect.objectContaining({ text: "My sister is Asha" }),
    ]);
    await vi.waitFor(() => expect(vectorStore.generateEmbedding).toHaveBeenCalled());
    expect(vectors.records).toEqual([]); // the embedding is still out
    finish([0.5, 0.5]);
    await vi.waitFor(() =>
      expect(vectors.records.map((r) => r.text)).toEqual(["My sister is Asha"]),
    );
  });

  it("doesn't index a fact forgotten while its embedding was out", async () => {
    let finish!: (v: number[]) => void;
    vectors.embed = () => new Promise((resolve) => (finish = resolve));
    const store = new PersistentStore(makeKV());
    await store.remember("I work at Acme", SA);
    await vi.waitFor(() => expect(vectorStore.generateEmbedding).toHaveBeenCalledTimes(1));
    await store.forget("acme");
    finish([1, 0]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vectors.records).toEqual([]);
  });

  it("embeds a burst of facts one at a time, in order", async () => {
    const order: string[] = [];
    let inFlight = 0;
    vectors.embed = async (text) => {
      inFlight++;
      expect(inFlight).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 1));
      order.push(text);
      inFlight--;
      return [1, 0];
    };
    const store = new PersistentStore(makeKV());
    for (const fact of ["one", "two", "three"]) await store.remember(fact, SA);
    await vi.waitFor(() => expect(order).toEqual(["one", "two", "three"]));
    expect(vectors.records.map((r) => r.text)).toEqual(["one", "two", "three"]);
  });

  it("with nothing embedded, recalls by keywords without an embedding round trip", async () => {
    const store = new PersistentStore(makeKV());
    for (const fact of ["likes tea", "lives in Pune", "has a cat", "drives a Swift", "works late"])
      await store.remember(fact); // no credential: no vectors
    expect(await store.facts("what car do I drive", SA)).toContain("drives a Swift");
    expect(vectorStore.generateEmbedding).not.toHaveBeenCalled();
  });

  it("with vectors stored, still asks the embedding for semantic recall", async () => {
    const store = new PersistentStore(makeKV());
    for (const fact of ["likes tea", "lives in Pune", "has a cat", "drives a Swift", "works late"])
      await store.remember(fact);
    vectors.records = [{ id: "1", text: "has a cat", vector: [1, 0], timestamp: 0 }];
    expect(await store.facts("any pets?", SA)).toEqual(["has a cat"]);
    expect(vectorStore.generateEmbedding).toHaveBeenCalledWith("any pets?", SA);
  });
});
