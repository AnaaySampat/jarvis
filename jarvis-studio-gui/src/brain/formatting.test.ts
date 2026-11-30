import { describe, expect, it } from "vitest";
import {
  documentBlocks,
  inlineMarkdownSegments,
  splitMarkdownTables,
  stripMarkdownForSpeech,
} from "./formatting";

describe("reply formatting", () => {
  it("turns paired Markdown emphasis into plain speech", () => {
    expect(stripMarkdownForSpeech("That is **very important**, sir.")).toBe(
      "That is very important, sir.",
    );
    expect(stripMarkdownForSpeech("***Absolutely*** ready.")).toBe("Absolutely ready.");
  });

  it("keeps the readable words while removing other common Markdown decoration", () => {
    expect(stripMarkdownForSpeech("# Status\n- Read the [report](https://example.com)")).toBe(
      "Status\nRead the report",
    );
  });

  it("drops star bullets but keeps star emphasis paired", () => {
    expect(stripMarkdownForSpeech("Picks:\n* **Clarkson's Farm** – funny\n  * *Heartland*")).toBe(
      "Picks:\nClarkson's Farm – funny\n  Heartland",
    );
    expect(stripMarkdownForSpeech("3 * 4 is 12")).toBe("3 * 4 is 12");
  });

  it("splits Markdown pipe tables out of a reply", () => {
    const reply =
      "Here you go:\n\n| Phone | Price |\n|:---|---:|\n| **Pixel** | $499 |\n| Galaxy \\| S | $799 | extra |\n| Nokia |\n\nCheapest is the Pixel.";
    expect(splitMarkdownTables(reply)).toEqual([
      { kind: "text", content: "Here you go:" },
      {
        kind: "table",
        header: ["Phone", "Price"],
        rows: [
          ["**Pixel**", "$499"],
          ["Galaxy | S", "$799"],
          ["Nokia", ""],
        ],
      },
      { kind: "text", content: "Cheapest is the Pixel." },
    ]);
    // A lone pipe or a rule is not a table.
    expect(splitMarkdownTables("a | b\nnext line")).toEqual([
      { kind: "text", content: "a | b\nnext line" },
    ]);
    expect(splitMarkdownTables("Intro\n---\nmore")[0]!.kind).toBe("text");
  });

  it("reads a table aloud row by row, without pipes", () => {
    expect(stripMarkdownForSpeech("| Day | Temp |\n|---|---|\n| Mon | 20 |")).toBe(
      "Day, Temp.\nMon, 20",
    );
  });

  it("exposes bold segments for the safe React renderer", () => {
    expect(inlineMarkdownSegments("Use **this** setting.")).toEqual([
      { kind: "text", content: "Use " },
      { kind: "bold", content: "this" },
      { kind: "text", content: " setting." },
    ]);
  });
});

describe("documentBlocks", () => {
  it("reads a document artifact's Markdown as blocks, in order", () => {
    const doc = [
      "# Photosynthesis",
      "Plants make **food**",
      "from light.",
      "",
      "- light",
      "- water",
      "Then:",
      "1. absorb",
      "2) convert",
      "> Quote one",
      "> and two",
      "---",
      "```",
      "# not a heading",
      "```",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
    ].join("\n");
    expect(documentBlocks(doc)).toEqual([
      { kind: "heading", level: 1, content: "Photosynthesis" },
      { kind: "text", content: "Plants make **food**\nfrom light." },
      { kind: "list", ordered: false, items: ["light", "water"] },
      { kind: "text", content: "Then:" },
      { kind: "list", ordered: true, items: ["absorb", "convert"] },
      { kind: "quote", content: "Quote one\nand two" },
      { kind: "rule" },
      { kind: "code", content: "# not a heading" },
      { kind: "table", header: ["a", "b"], rows: [["1", "2"]] },
    ]);
  });
});
