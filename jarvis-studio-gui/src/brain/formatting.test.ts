import { describe, expect, it } from "vitest";
import {
  documentBlocks,
  inlineMarkdownSegments,
  isPreviewableCode,
  mathToSpeech,
  previewPage,
  splitCodeFences,
  splitMarkdownTables,
  speechText,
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

  it("never says a chart, table, flowchart or schedule block", () => {
    const chart = '[CHART type="bar"]{"title":"Fruit","labels":["A|B"],"values":[3]}[/CHART]';
    expect(stripMarkdownForSpeech(`Here's the **fruit** chart.\n${chart}\nApples lead.`)).toBe(
      "Here's the fruit chart.\n\nApples lead.",
    );
    for (const block of [
      chart,
      '[TABLE]{"columns":["Fruit"],"rows":[["Apples"]]}[/TABLE]',
      '[FLOWCHART]{"nodes":[{"id":"a","label":"Start"}],"edges":[]}[/FLOWCHART]',
      '[SCHEDULE]{"items":[{"time":"09:00","task":"Run"}]}[/SCHEDULE]',
      // Cut off at the output limit: the screen can't draw it, but nobody wants it read out.
      '[TABLE]{"columns":["Fruit"],"rows":[["App',
    ]) {
      expect(stripMarkdownForSpeech(block), block).toBe("");
      expect(stripMarkdownForSpeech(`Done.\n\n${block}`), block).toBe("Done.");
    }
    // Two in a reply: what stands between them is still said.
    expect(stripMarkdownForSpeech(`${chart}\nAnd by price:\n${chart}`)).toBe("And by price:");
    // Words in square brackets aren't a block.
    expect(stripMarkdownForSpeech("See [TABLE] 4, sir.")).toBe("See [TABLE] 4, sir.");
  });

  it("says where the answer is when there is nothing of it to say aloud", () => {
    expect(speechText('[TABLE]{"columns":["A"],"rows":[["1"]]}[/TABLE]')).toBe("It's on screen.");
    expect(speechText("```js\nconst a = 1;\n```")).toBe("It's on screen.");
    expect(speechText("**Done.**")).toBe("Done.");
    for (const none of ["", "  \n"]) expect(speechText(none)).toBe("");
  });

  it("exposes bold segments for the safe React renderer", () => {
    expect(inlineMarkdownSegments("Use **this** setting.")).toEqual([
      { kind: "text", content: "Use " },
      { kind: "bold", content: "this" },
      { kind: "text", content: " setting." },
    ]);
  });

  it("splits inline code out, literal, before emphasis and math", () => {
    expect(inlineMarkdownSegments("Pack the `carry-on` now")).toEqual([
      { kind: "text", content: "Pack the " },
      { kind: "code", content: "carry-on" },
      { kind: "text", content: " now" },
    ]);
    // Underscores and dollars inside code are neither bold nor math.
    expect(inlineMarkdownSegments("call `__init__` with `$HOME/$USER`")).toEqual([
      { kind: "text", content: "call " },
      { kind: "code", content: "__init__" },
      { kind: "text", content: " with " },
      { kind: "code", content: "$HOME/$USER" },
    ]);
    // A double-backtick span may hold a backtick; one space each side is padding.
    expect(inlineMarkdownSegments("type `` `x` `` here")).toEqual([
      { kind: "text", content: "type " },
      { kind: "code", content: "`x`" },
      { kind: "text", content: " here" },
    ]);
    expect(inlineMarkdownSegments("**run `ls` first**")).toEqual([
      { kind: "bold", content: "run " },
      { kind: "code", content: "ls" },
      { kind: "bold", content: " first" },
    ]);
    expect(inlineMarkdownSegments("costs $x$ and `y`")).toEqual([
      { kind: "text", content: "costs " },
      { kind: "math", content: "x", display: false, source: "$x$" },
      { kind: "text", content: " and " },
      { kind: "code", content: "y" },
    ]);
  });

  it("leaves unpaired backticks as text", () => {
    for (const text of ["it`s", "a ` b", "``x`"]) {
      expect(inlineMarkdownSegments(text)).toEqual([{ kind: "text", content: text }]);
    }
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

// A real reply (2026-12-02): the chat showed this as raw TeX and the phone read it out
// as "dollar backslash frac".
const INTEGRAL =
  "The integral of $\\frac{1}{x^9}$ (or $x^{-9}$) with respect to $x$ is:\n\n" +
  "$$\\int x^{-9} \\, dx = \\frac{x^{-8}}{-8} + C = -\\frac{1}{8x^8} + C$$\n\n" +
  "where $C$ is the constant of integration.";

describe("math in replies", () => {
  it("finds inline and display TeX", () => {
    const parts = inlineMarkdownSegments(INTEGRAL);
    expect(parts.filter((p) => p.kind === "math")).toEqual([
      { kind: "math", content: "\\frac{1}{x^9}", display: false, source: "$\\frac{1}{x^9}$" },
      { kind: "math", content: "x^{-9}", display: false, source: "$x^{-9}$" },
      { kind: "math", content: "x", display: false, source: "$x$" },
      {
        kind: "math",
        content: "\\int x^{-9} \\, dx = \\frac{x^{-8}}{-8} + C = -\\frac{1}{8x^8} + C",
        display: true,
        source: expect.stringMatching(/^\$\$.*\$\$$/),
      },
      { kind: "math", content: "C", display: false, source: "$C$" },
    ]);
    expect(parts[0]).toEqual({ kind: "text", content: "The integral of " });
  });

  it("reads \\( \\) and \\[ \\] too", () => {
    expect(inlineMarkdownSegments("so \\(a+b\\) and \\[c\\]")).toEqual([
      { kind: "text", content: "so " },
      { kind: "math", content: "a+b", display: false, source: "\\(a+b\\)" },
      { kind: "text", content: " and " },
      { kind: "math", content: "c", display: true, source: "\\[c\\]" },
    ]);
  });

  it("leaves prices and escaped dollars alone", () => {
    for (const text of ["It costs $5 and $10.", "From $5-$10 a month", "a \\$5 fee and \\$6"]) {
      expect(inlineMarkdownSegments(text)).toEqual([{ kind: "text", content: text }]);
    }
  });

  it("keeps bold around math, and TeX underscores out of the emphasis parse", () => {
    expect(inlineMarkdownSegments("**so $x$ is**")).toEqual([
      { kind: "bold", content: "so " },
      { kind: "math", content: "x", display: false, source: "$x$" },
      { kind: "bold", content: " is" },
    ]);
    expect(inlineMarkdownSegments("$a__1 + b__2$")).toEqual([
      { kind: "math", content: "a__1 + b__2", display: false, source: "$a__1 + b__2$" },
    ]);
  });

  it("speaks math as words", () => {
    expect(stripMarkdownForSpeech(INTEGRAL)).toBe(
      "The integral of 1 over x to the power of 9 (or x to the power of minus 9) with respect to x is:\n\n" +
        "the integral of x to the power of minus 9 dx equals x to the power of minus 8 over minus 8 plus C " +
        "equals minus 1 over 8x to the power of 8 plus C\n\nwhere C is the constant of integration.",
    );
    expect(mathToSpeech("\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}")).toBe(
      "the sum from i equals 1 to n of i equals n(n plus 1) over 2",
    );
    expect(mathToSpeech("\\sqrt[3]{27} = 3")).toBe("the cube root of 27 equals 3");
    expect(mathToSpeech("\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1")).toBe(
      "the limit as x to 0 of sine x over x equals 1",
    );
    expect(mathToSpeech("e^{i\\pi} + 1 = 0")).toBe("e to the power of i pi plus 1 equals 0");
    expect(mathToSpeech("a^2 + b^2 = c^2")).toBe("a squared plus b squared equals c squared");
    expect(stripMarkdownForSpeech("It costs $5 and $10.")).toBe("It costs $5 and $10.");
  });
});

describe("code blocks in replies", () => {
  it("splits fenced blocks out with their language", () => {
    expect(
      splitCodeFences("Here:\n```HTML\n<h1>Hi</h1>\n```\nand ```inline``` text\n~~~\nx\n~~~"),
    ).toEqual([
      { kind: "text", content: "Here:" },
      { kind: "code", lang: "html", content: "<h1>Hi</h1>" },
      { kind: "text", content: "and ```inline``` text" },
      { kind: "code", lang: "", content: "x" },
    ]);
    // Never closed: runs to the end.
    expect(splitCodeFences("```js\nlet a = 1;")).toEqual([
      { kind: "code", lang: "js", content: "let a = 1;" },
    ]);
  });

  it("doesn't read code aloud", () => {
    expect(stripMarkdownForSpeech("Here's your page:\n```html\n<h1>Hi</h1>\n```\nEnjoy.")).toBe(
      "Here's your page:\nEnjoy.",
    );
  });

  it("offers a preview for HTML and SVG only", () => {
    expect(isPreviewableCode("html", "<p>x</p>")).toBe(true);
    expect(isPreviewableCode("svg", "<svg></svg>")).toBe(true);
    expect(isPreviewableCode("", "<!DOCTYPE html><html></html>")).toBe(true);
    expect(isPreviewableCode("", "  <svg viewBox='0 0 1 1'></svg>")).toBe(true);
    expect(isPreviewableCode("python", "print('<html>')")).toBe(false);
    expect(isPreviewableCode("", "const a = '<html>'")).toBe(false);
  });

  it("previews an HTML block with the CSS and JS written beside it", () => {
    const blocks = splitCodeFences(
      "```html\n<html><head></head><body><p>Hi</p></body></html>\n```\n" +
        "```css\np { color: red }\n```\n```javascript\nconsole.log('</script>')\n```",
    );
    const page = previewPage("<html><head></head><body><p>Hi</p></body></html>", blocks);
    expect(page).toBe(
      "<html><head><style>\np { color: red }\n</style></head><body><p>Hi</p>" +
        "<script>\nconsole.log('<\\/script>')\n</script></body></html>",
    );
    expect(previewPage("<p>Hi</p>")).toBe("<p>Hi</p>");
  });

  it("documents keep a code block's language", () => {
    expect(documentBlocks("```html\n<p>x</p>\n```")).toEqual([
      { kind: "code", content: "<p>x</p>", lang: "html" },
    ]);
  });
});
