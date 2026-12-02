import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react-dom", () => ({ createPortal: (children) => children }));
vi.mock("katex/dist/katex.min.css", () => ({}));

import JarvisDocs from "./JarvisDocs";
import { DOC_ARTICLES, DOC_SECTIONS, searchDocs } from "./docsContent";
import Icon from "../Icon";

beforeEach(() => {
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal("document", { body: {} });
});
afterEach(() => vi.unstubAllGlobals());

const words = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(words).join("")
      : (node?.children || []).map(words).join("");

it("has unique article ids and related links that all lead somewhere", () => {
  const ids = DOC_ARTICLES.map((a) => a.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const a of DOC_ARTICLES) {
    for (const r of a.related ?? []) expect(ids, `${a.id} → ${r}`).toContain(r);
    expect(a.body.startsWith(`# `), a.id).toBe(true);
    expect(a.summary.length, a.id).toBeGreaterThan(10);
  }
  // Icon draws nothing for a name it doesn't know.
  for (const sec of DOC_SECTIONS) expect(Icon({ name: sec.icon }), sec.icon).not.toBeNull();
});

it("finds an article by what people would type", () => {
  expect(searchDocs("whatsapp contact")[0].id).toBe("messages");
  expect(searchDocs("latex")[0].id).toBe("math-code");
  expect(searchDocs("stop")[0].id).toBe("stop");
  expect(searchDocs("zzzz-nothing")).toEqual([]);
});

it("lists every section, searches, opens an article and asks JARVIS its example", async () => {
  const onTry = vi.fn();
  const onClose = vi.fn();
  let view;
  await act(async () => {
    view = create(<JarvisDocs open onClose={onClose} onTry={onTry} />);
  });
  const text = words(view.toJSON());
  for (const s of DOC_SECTIONS) expect(text).toContain(s.title);

  await act(async () => {
    view.root.findByType("input").props.onChange({ target: { value: "nickname mom" } });
  });
  expect(words(view.toJSON())).toContain("Messages and calls");
  expect(words(view.toJSON())).not.toContain("Hand gestures");

  const row = view.root
    .findAllByType("button")
    .find((b) => words(b.children).includes("Messages and calls"));
  await act(async () => row.props.onClick());
  expect(words(view.toJSON())).toContain("Anyone in your contacts");
  expect(words(view.toJSON())).toContain("Try it");

  const tryRow = view.root
    .findAllByType("button")
    .find((b) => words(b.children).includes("Message Mom on WhatsApp"));
  await act(async () => tryRow.props.onClick());
  expect(onClose).toHaveBeenCalledOnce();
  expect(onTry).toHaveBeenCalledWith("Message Mom on WhatsApp: on my way");
  await act(async () => view.unmount());
});

it("renders nothing while closed", async () => {
  let view;
  await act(async () => {
    view = create(<JarvisDocs open={false} onClose={() => {}} />);
  });
  expect(view.toJSON()).toBeNull();
});
