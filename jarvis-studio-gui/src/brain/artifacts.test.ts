import { describe, expect, it } from "vitest";
import {
  artifactIdIn,
  cleanOutput,
  deleteArtifact,
  fileName,
  getArtifact,
  listArtifacts,
  makeArtifact,
  receiptOf,
  runnablePage,
} from "./artifacts";
import type { ChatMessage } from "./types";

const PAGE = "<!DOCTYPE html><html><head><title>t</title></head><body>hi</body></html>";
const ask = (over: Partial<Parameters<typeof makeArtifact>[0]> = {}) => ({
  kind: "page",
  title: "Tip calculator",
  request: "A tip calculator with a slider.",
  language: "",
  editId: "",
  ...over,
});

describe("make_artifact", () => {
  it("saves what the writer wrote and puts its id in the receipt and the card data", async () => {
    let sent: ChatMessage[] = [];
    const r = await makeArtifact(ask(), async (m) => {
      sent = m;
      return "Here you go:\n```html\n" + PAGE + "\n```\nEnjoy!";
    });
    expect(r.ok).toBe(true);
    const id = artifactIdIn(r.summary)!;
    expect(r.data).toEqual({ artifact: { id, title: "Tip calculator", kind: "page" } });
    expect((await getArtifact(id))?.content).toBe(PAGE);
    // The brief reaches the writer; the strong-model cue leads the request.
    expect(sent.at(-1)!.content).toMatch(/^Build a web page: "Tip calculator"[\s\S]*slider/);
  });

  it("changes an artifact in place, handing the writer the current version", async () => {
    const made = await makeArtifact(ask(), async () => PAGE, 1000);
    const id = artifactIdIn(made.summary)!;
    let sent = "";
    const changed = await makeArtifact(
      ask({ title: "", request: "Make the button blue.", editId: `artifact ${id}` }),
      async (m) => {
        sent = m.at(-1)!.content;
        return PAGE.replace("hi", "blue");
      },
      2000,
    );
    expect(changed.ok).toBe(true);
    expect(changed.summary).toMatch(/^Updated the web page "Tip calculator"/);
    // A restored chat titles its card from the receipt: this edit's call had no title.
    expect(receiptOf(changed.summary)).toEqual({ id, title: "Tip calculator" });
    expect(sent).toContain(PAGE);
    expect(await getArtifact(id)).toMatchObject({
      created: 1000,
      updated: 2000,
      title: "Tip calculator",
    });
    expect((await getArtifact(id))?.content).toContain("blue");
  });

  it("claims nothing when the writer fails, returns nothing, or the id is gone", async () => {
    const before = (await listArtifacts()).length;
    const failed = await makeArtifact(ask(), async () => {
      throw new Error("quota");
    });
    expect(failed).toMatchObject({ ok: false, error: "model_failed" });
    expect(await makeArtifact(ask(), async () => "  ")).toMatchObject({ ok: false });
    expect(await makeArtifact(ask(), async () => "no tags at all")).toMatchObject({ ok: false });
    expect(await makeArtifact(ask({ editId: "nope" }), async () => PAGE)).toMatchObject({
      ok: false,
      error: "not_found",
    });
    expect((await listArtifacts()).length).toBe(before);
  });

  it("lists newest first and deletes", async () => {
    const later = Date.now() + 60_000; // after every artifact the other tests made
    const a = artifactIdIn(
      (await makeArtifact(ask({ kind: "doc" }), async () => "# A", later)).summary,
    )!;
    const b = artifactIdIn(
      (await makeArtifact(ask({ kind: "doc" }), async () => "# B", later + 1)).summary,
    )!;
    expect((await listArtifacts()).slice(0, 2).map((x) => x.id)).toEqual([b, a]);
    await deleteArtifact(b);
    expect(await getArtifact(b)).toBeUndefined();
  });
});

describe("cleanOutput", () => {
  it("keeps a document's own code blocks but drops a fence around all of it", () => {
    const doc = "# Notes\n\n```js\nlet a = 1;\n```\n\nDone.";
    expect(cleanOutput("doc", doc)).toBe(doc);
    expect(cleanOutput("doc", "```markdown\n# Notes\n```")).toBe("# Notes");
  });

  it("takes code out of a fence and a page from its doctype", () => {
    expect(cleanOutput("code", "```python\nprint(1)\n```")).toBe("print(1)");
    expect(cleanOutput("page", "Sure! " + PAGE)).toBe(PAGE);
  });
});

describe("runnablePage", () => {
  it("puts the error bar after <head> or the doctype, never ahead of the doctype", () => {
    expect(runnablePage(PAGE)).toMatch(/^<!DOCTYPE html><html><head><script>/);
    expect(runnablePage("<!doctype html><p>x</p>")).toMatch(/^<!doctype html><script>/);
    expect(runnablePage("<p>x</p>")).toMatch(/^<script>[\s\S]*<p>x<\/p>$/);
  });
});

describe("fileName", () => {
  it("names the file after the title with the kind's extension", () => {
    expect(fileName({ title: "Tip calculator!", kind: "page" })).toBe("Tip-calculator.html");
    expect(fileName({ title: "Notes", kind: "doc" })).toBe("Notes.md");
    expect(fileName({ title: "Sort", kind: "code", language: "Python" })).toBe("Sort.py");
    expect(fileName({ title: "../../x", kind: "code", language: "brainfuck" })).toBe("x.txt");
  });
});
