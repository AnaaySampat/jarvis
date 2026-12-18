import { describe, expect, it } from "vitest";
import {
  artifactIdIn,
  cleanOutput,
  deleteArtifact,
  editArtifact,
  fileName,
  getArtifact,
  listArtifacts,
  makeArtifact,
  MAX_VERSIONS,
  receiptOf,
  READ_CAP,
  restoreVersion,
  saveDraft,
  showOnScreen,
  documentHtml,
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
    expect(failed).toMatchObject({
      ok: false,
      error: "model_failed",
      summary: "I couldn't write it: quota.",
    });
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

describe("versions", () => {
  it("keeps what an edit replaced, and restoring one keeps the version it replaces", async () => {
    const id = artifactIdIn((await makeArtifact(ask(), async () => PAGE, 1000)).summary)!;
    const blue = PAGE.replace("hi", "blue");
    await makeArtifact(ask({ editId: id, request: "blue" }), async () => blue, 2000);
    expect((await getArtifact(id))?.versions).toEqual([
      { title: "Tip calculator", kind: "page", content: PAGE, updated: 1000 },
    ]);

    const restored = await restoreVersion(id, 0, 3000);
    expect(restored).toMatchObject({ id, content: PAGE, created: 1000, updated: 3000 });
    expect(restored?.versions?.map((v) => v.content)).toEqual([PAGE, blue]);
    expect(await getArtifact(id)).toEqual(restored);
    expect(await restoreVersion(id, 5)).toBeUndefined();
  });

  it("keeps the last MAX_VERSIONS", async () => {
    const id = artifactIdIn((await makeArtifact(ask({ kind: "doc" }), async () => "v0")).summary)!;
    for (let i = 1; i <= MAX_VERSIONS + 2; i++)
      await makeArtifact(ask({ kind: "doc", editId: id, request: "next" }), async () => `v${i}`);
    const a = (await getArtifact(id))!;
    expect(a.content).toBe(`v${MAX_VERSIONS + 2}`);
    expect(a.versions).toHaveLength(MAX_VERSIONS);
    expect(a.versions![0]!.content).toBe("v2");
  });
});

describe("the editor (edit_artifact)", () => {
  const edit = (over: Partial<Parameters<typeof editArtifact>[0]> = {}) => ({
    action: "change",
    id: "",
    find: "",
    text: "",
    from: 0,
    ...over,
  });
  const doc = async (content: string) => {
    const r = await makeArtifact(ask({ kind: "doc", title: "Notes" }), async () => content, 1000);
    return artifactIdIn(r.summary)!;
  };

  it("reads the text, a capped part at a time", async () => {
    const id = await doc("# Notes\n\n" + "x".repeat(READ_CAP + 50));
    const first = await editArtifact(edit({ action: "read", id }));
    expect(first.ok).toBe(true);
    expect((first.data as { content: string }).content).toHaveLength(READ_CAP);
    expect(first.summary).toContain(`from=${READ_CAP}`);
    // A read isn't a receipt: no card for it.
    expect(receiptOf(first.summary)).toBeUndefined();
    const rest = await editArtifact(edit({ action: "read", id, from: READ_CAP }));
    expect((rest.data as { content: string }).content).toHaveLength(59);
    expect(rest.summary).not.toContain("from=");
  });

  it("changes one exact part as a new version and claims nothing it didn't do", async () => {
    const id = await doc("# Notes\n\nCells make food.\nCells use light.");
    const changed = await editArtifact(
      edit({ id: `artifact ${id}`, find: "make food", text: "make sugar" }),
      2000,
    );
    expect(changed.ok).toBe(true);
    expect(receiptOf(changed.summary)).toEqual({ id, title: "Notes" });
    expect(await getArtifact(id)).toMatchObject({
      content: "# Notes\n\nCells make sugar.\nCells use light.",
      updated: 2000,
      versions: [{ content: "# Notes\n\nCells make food.\nCells use light." }],
    });
    for (const find of ["Cells", "make food"]) {
      const r = await editArtifact(edit({ id, find, text: "x" }));
      expect(r.ok).toBe(false);
    }
    expect((await getArtifact(id))?.versions).toHaveLength(1);
    expect((await editArtifact(edit({ id: "gone123", find: "a", text: "b" }))).ok).toBe(false);
  });

  it("works on the one open on screen when given no id", async () => {
    expect((await editArtifact(edit({ text: "More." }))).error).toBe("invalid_args");
    const id = await doc("# Notes");
    const hide = showOnScreen(id);
    expect((await editArtifact(edit({ text: "More." }))).ok).toBe(true);
    expect((await getArtifact(id))?.content).toBe("# Notes\n\nMore.");
    hide();
    expect((await editArtifact(edit({ text: "More." }))).ok).toBe(false);
  });

  it("saves the user's own edit over the latest version, keeping that one", async () => {
    const id = await doc("one");
    await editArtifact(edit({ id, find: "one", text: "two" }), 2000); // JARVIS, meanwhile
    expect((await saveDraft(id, "mine", 3000)).ok).toBe(true);
    const a = await getArtifact(id);
    expect(a?.content).toBe("mine");
    expect(a?.versions?.map((v) => v.content)).toEqual(["one", "two"]);
    expect((await saveDraft(id, "mine")).ok).toBe(false); // nothing changed
    expect((await saveDraft(id, "  ")).ok).toBe(false);
  });
});

describe("documentHtml", () => {
  it("prints the document's blocks with every bit of text escaped", () => {
    const html = documentHtml(
      'Notes <b>"x"</b>',
      "# Title & more\n\n**Bold** <script>alert(1)</script>\n\n- a\n\n| k | v |\n|---|---|\n| <i> | 1 |\n\n```\nif (a < b) {}\n```",
    );
    expect(html).toContain("<title>Notes &lt;b&gt;&quot;x&quot;&lt;/b&gt;</title>");
    expect(html).toContain("<h1>Title &amp; more</h1>");
    expect(html).toContain("<p><strong>Bold</strong> &lt;script&gt;alert(1)&lt;/script&gt;</p>");
    expect(html).toContain("<ul><li>a</li></ul>");
    expect(html).toContain("<td>&lt;i&gt;</td>");
    expect(html).toContain("<pre>if (a &lt; b) {}</pre>");
    expect(html).not.toMatch(/<script>|<i>|<b>/);
  });

  it("lets no hostile Markdown become a tag, an attribute or a link", () => {
    const ALLOWED = new Set(
      "p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre hr table thead tbody tr th td strong em body html".split(
        " ",
      ),
    );
    const hostile = [
      "<script>alert(1)</script>",
      "</script><script>alert(1)</script>",
      "# <img src=x onerror=alert(1)>",
      "**<b onclick=x>bold</b>**",
      "***<script>***",
      "- <iframe src=javascript:alert(1)>",
      "1. <a href=javascript:alert(1)>x</a>",
      "> <svg/onload=alert(1)>",
      "```\n</pre><script>alert(1)</script>\n```",
      '| <script> | "><script> |\n|---|---|\n| <x> | " onmouseover="alert(1) |',
      "[click](javascript:alert(1)) ![x](javascript:alert(1)) <javascript:alert(1)>",
      '"><script>alert(1)</script>',
      "'><img src=x onerror=alert(1)>",
      "&lt;script&gt; &#60;script&#62; &amp;",
      "<!-- x --><![CDATA[<script>]]>",
      "a\u0000<script> <style>body{display:none}</style>",
      "<<script>script>alert(1)<</script>/script>",
    ];
    for (const md of hostile) {
      const html = documentHtml('"></title><script>alert(1)</script>', md);
      const body = html.split("</style></head><body>")[1] ?? "";
      const tags = [...body.matchAll(/<\/?([a-zA-Z0-9]*)/g)].map((m) => m[1]!.toLowerCase());
      for (const tag of tags)
        expect(ALLOWED.has(tag), `<${tag}> from ${JSON.stringify(md)}`).toBe(true);
      // No attribute anywhere: every tag this module writes is bare.
      expect(body, md).not.toMatch(/<[a-z0-9]+\s/i);
      expect(html.match(/<script/gi), md).toBeNull();
      expect(html, md).toContain("<title>&quot;&gt;&lt;/title&gt;&lt;script&gt;");
    }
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

  it("keeps only letters and digits of a hostile title", () => {
    for (const title of [
      "../../etc/passwd",
      "..\\..\\x",
      'a/b\\c:d*e?f"g<h>i|j',
      "$(rm -rf ~)`x`",
      "x\u0000y\nz",
      "</script><img onerror=1>",
      "javascript:alert(1)",
      "‮exe.txt",
    ])
      expect(fileName({ title, kind: "doc" }), title).toMatch(
        /^[\p{L}\p{N}]+(-[\p{L}\p{N}]+)*\.md$/u,
      );
    expect(fileName({ title: "...", kind: "page" })).toBe("jarvis.html");
    expect(fileName({ title: "Café 日本", kind: "doc" })).toBe("Café-日本.md");
  });
});

describe("receiptOf", () => {
  it("reads a receipt back, and nothing from text that only looks like one", () => {
    expect(
      receiptOf('Made the web page "A "quoted" one" (artifact abc12). It\'s in the chat.'),
    ).toEqual({ id: "abc12", title: 'A "quoted" one' });
    expect(receiptOf('"x" (artifact ABC)')).toBeUndefined();
    expect(receiptOf('"x" (artifact ../1)')).toBeUndefined();
    // A title never spans lines: "." stops at a line break, as in JavaScript.
    expect(receiptOf('"a\nb" (artifact a1)')).toBeUndefined();
    expect(receiptOf('"a" "b\u2028c" (artifact a1)')).toBeUndefined();
    expect(receiptOf("")).toBeUndefined();
  });
});
