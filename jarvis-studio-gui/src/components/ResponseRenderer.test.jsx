import { act, create } from "react-test-renderer";
import { beforeAll, expect, it, vi } from "vitest";

const opened = [];
vi.mock("../brain/platform", () => ({
  artifactAction: vi.fn(async (action, name, content) => {
    opened.push({ action, name, content });
    return { ok: true, summary: "Opened." };
  }),
}));
vi.mock("katex/dist/katex.min.css", () => ({}));

import ResponseRenderer from "./ResponseRenderer";
import { ChatFixContext } from "./chatFix";

// Markdown.jsx loads KaTeX lazily. Load it here first: in a full parallel run the first
// load of its ~270 kB took longer than the math tests' 50 ms wait, and they saw the raw TeX.
beforeAll(() => import("./MathTex"));

const words = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(words).join("")
      : (node?.children || []).map(words).join("");

it("shows an HTML block as code with a Preview that runs it in the native viewer", async () => {
  let view;
  const reply =
    "Here's your page:\n```html\n<h1>Hello</h1>\n```\n```css\nh1 { color: red }\n```\nEnjoy.";
  await act(async () => {
    view = create(<ResponseRenderer text={reply} />);
  });
  const blocks = view.root.findAll((n) => n.props.className === "code-block");
  expect(blocks).toHaveLength(2);
  const buttons = (b) => b.findAllByType("button").map((x) => words(x.children));
  expect(buttons(blocks[0])).toEqual(["Preview", "Copy"]);
  expect(buttons(blocks[1])).toEqual(["Copy"]);
  expect(words(view.toJSON())).not.toContain("```");
  await act(async () => {
    await blocks[0].findAllByType("button")[0].props.onClick();
  });
  expect(opened).toHaveLength(1);
  expect(opened[0].action).toBe("open");
  // The reply's CSS rides along, and the viewer's error bar is in front.
  expect(opened[0].content).toContain("<style>\nh1 { color: red }\n</style><h1>Hello</h1>");
  expect(opened[0].content).toContain("<script>");
  await act(async () => view.unmount());
});

it("draws TeX as math instead of showing the dollars and backslashes", async () => {
  let view;
  await act(async () => {
    view = create(
      <ResponseRenderer text={"The integral of $\\frac{1}{x^9}$ is $$-\\frac{1}{8x^8} + C$$"} />,
    );
  });
  // KaTeX loads on demand: wait for the lazy chunk.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  const maths = view.root.findAll(
    (n) => typeof n.props.className === "string" && n.props.className.startsWith("math"),
  );
  expect(maths.map((m) => m.props.className)).toEqual(["math", "math math--display"]);
  expect(maths[0].props.dangerouslySetInnerHTML.__html).toContain('class="katex"');
  expect(maths[0].props.dangerouslySetInnerHTML.__html).toContain("mfrac");
  await act(async () => view.unmount());
});

it("shows TeX KaTeX can't read as written, and never runs markup in it", async () => {
  let view;
  await act(async () => {
    view = create(
      <ResponseRenderer
        text={
          "Bad: $\\frac{1}{$ and $\\href{javascript:alert(1)}{x}$ and $<img src=x onerror=alert(1)>$"
        }
      />,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  const html = view.root
    .findAll((n) => n.props.dangerouslySetInnerHTML)
    .map((n) => n.props.dangerouslySetInnerHTML.__html)
    .join("");
  // Refused or escaped: no element, link or handler of the model's making.
  expect(html).not.toContain("<img");
  expect(html).not.toMatch(/<a[\s>]/);
  expect(html).not.toContain("href=");
  // The model's "<img …>" is there only as escaped text.
  expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  const raw = view.root.findAll((n) => n.props.className === "math-raw");
  expect(raw.map((n) => words(n.children))).toEqual(["$\\frac{1}{$"]);
  await act(async () => view.unmount());
});

it("draws a failed reply's one fix as a button that hands the fix to the app", async () => {
  const fixes = [];
  const actions = [{ type: "fix", fix: "retry", retry: { text: "weather in Pune" } }];
  let view;
  await act(async () => {
    view = create(
      <ChatFixContext.Provider value={(card) => fixes.push(card)}>
        <ResponseRenderer
          text="The AI models didn't answer just now. Try again in a moment."
          actions={actions}
        />
      </ChatFixContext.Provider>,
    );
  });
  const button = view.root.findByProps({ className: "chat-fix" });
  expect(words(button)).toBe("Try again");
  // Not an action card: nothing claims it ran or failed.
  expect(view.root.findAll((n) => n.props.className === "action-cards")).toEqual([]);
  await act(async () => button.props.onClick());
  expect(fixes).toEqual(actions);
  await act(async () => view.unmount());

  // Where nothing can act on it, no button.
  await act(async () => {
    view = create(<ResponseRenderer text="x" actions={actions} />);
  });
  expect(view.root.findAll((n) => n.props.className === "chat-fix")).toEqual([]);
  await act(async () => view.unmount());
});

it("offers to remember a phrasing the first time, and remembers it on a tap", async () => {
  const { learnFrom, confirmedPhrasings, forgetAllPhrasings } =
    await import("../brain/learnedPhrasings");
  forgetAllPhrasings();
  const noted = learnFrom("kill the torch", [
    {
      ok: true,
      summary: "Done.",
      call: { name: "device_control", args: { action: "flashlight_off" } },
    },
  ]);
  const card = { type: "learn", ...noted, does: "turn the flashlight off" };
  let view;
  await act(async () => {
    view = create(<ResponseRenderer text="Flashlight off." actions={[card]} />);
  });
  expect(words(view.root.findByProps({ className: "chat-learn" }))).toContain(
    "“kill the torch” can turn the flashlight off straight away",
  );
  expect(view.root.findAll((n) => n.props.className === "action-cards")).toEqual([]);
  await act(async () => view.root.findByProps({ className: "chat-fix" }).props.onClick());
  expect(confirmedPhrasings()).toMatchObject([{ phrase: noted.phrase }]);
  expect(words(view.root.findByProps({ className: "chat-learn" }))).toContain("Remembered");
  await act(async () => view.unmount());
  forgetAllPhrasings();
});
