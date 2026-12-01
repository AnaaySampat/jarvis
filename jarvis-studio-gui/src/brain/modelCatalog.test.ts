import { describe, expect, it } from "vitest";
import * as catalog from "./modelCatalog";

// The table lives in core/src/routing/catalog.rs (catalog behaviour is tested there
// and in modelRanker.test.ts). SNAPSHOT is exported here as a plain constant because
// the core can't be called while modules load — so check the two copies agree.
describe("model catalog facade", () => {
  it("dates benchmark scores with the same snapshot the TypeScript exports", () => {
    expect(catalog.lookup("gemini-3.8-flash")).toEqual({
      score: 41,
      tier: "flagship",
      basis: `AA 41 (${catalog.SNAPSHOT})`,
    });
  });

  it("answers for any number, even ones JSON can't carry", () => {
    expect(catalog.tierFor("acme", Infinity)).toBe("flagship");
    expect(catalog.tierFor("acme", NaN)).toBe("mid");
    expect(catalog.anchors(0)).toBe("");
    expect(catalog.anchors(Infinity).split("\n").length).toBeGreaterThan(40);
  });
});
