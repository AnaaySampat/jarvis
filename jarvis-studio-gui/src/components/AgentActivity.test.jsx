import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import AgentActivity from "./AgentActivity";
import { noteTool, resetProof } from "../brain/proof";
import { keepTurn } from "../brain/testCase";
const share = vi.hoisted(() => vi.fn());
vi.mock("../brain/platform", async (original) => ({ ...(await original()), artifactAction: share }));
vi.mock("./ModalPanel", () => ({ default: ({ children }) => <section>{children}</section> }));
const words = (node) => typeof node === "string" ? node : (node.children || []).map(words).join("");
const button = (view, label) => view.root.findAllByType("button").find((b) => words(b) === label);
const task = { id: "workflow:w", workflowId: "w", source: "workflow", kind: "workflow", goal: "Research and save",
  status: "suspended", canCheck: true, completed: ["Research finished"], uncertain: ["Calendar unconfirmed"], remaining: ["Check calendar"] };
it("shows recovery facts and enables continuation only after the backend permits it", async () => {
  const onCheckWorkflow = vi.fn().mockResolvedValueOnce({ canResume: false, reason: "Still uncertain" })
    .mockResolvedValueOnce({ canResume: true, token: "checked-ticket", reason: "Checked" });
  const onResumeWorkflow = vi.fn().mockResolvedValue("Remaining work completed");
  let view;
  await act(async () => { view = create(<AgentActivity tasks={[task]} onCheckWorkflow={onCheckWorkflow} onResumeWorkflow={onResumeWorkflow} />); });
  expect(words(view.toJSON())).toContain("Calendar unconfirmed");
  expect(button(view, "Continue remaining work")).toBeUndefined();
  await act(async () => { await button(view, "Check outcomes").props.onClick(); });
  expect(button(view, "Continue remaining work")).toBeUndefined();
  await act(async () => { await button(view, "Check outcomes").props.onClick(); });
  await act(async () => { await button(view, "Continue remaining work").props.onClick(); });
  expect(onResumeWorkflow).toHaveBeenCalledExactlyOnceWith(task, "checked-ticket");
  expect(words(view.toJSON())).toContain("Remaining work completed");
  expect(button(view, "Continue remaining work")).toBeUndefined();
  await act(async () => view.unmount());
});
it("displays changed-state failures and removes the consumed continuation ticket", async () => {
  const onCheckWorkflow = vi.fn().mockResolvedValue({ canResume: true, token: "ticket", reason: "Checked" });
  const onResumeWorkflow = vi.fn().mockRejectedValue(new Error("Task state changed. Check again."));
  let view;
  await act(async () => { view = create(<AgentActivity tasks={[task]} onCheckWorkflow={onCheckWorkflow} onResumeWorkflow={onResumeWorkflow} />); });
  await act(async () => { await button(view, "Check outcomes").props.onClick(); });
  await act(async () => { await button(view, "Continue remaining work").props.onClick(); });
  expect(words(view.toJSON())).toContain("Task state changed");
  expect(button(view, "Continue remaining work")).toBeUndefined();
  await act(async () => view.unmount());
});

it("lists a phone task's plan without marking steps done it can't vouch for", async () => {
  const phone = { id: "native:p", source: "phone", kind: "phone", goal: "Set an alarm", status: "running",
    currentStep: 7, outline: ["Open Clock", "Tap Alarm"], items: [] };
  let view;
  await act(async () => { view = create(<AgentActivity tasks={[phone]} />); });
  const list = view.root.findByProps({ "aria-label": "Plan" });
  expect(list.findAllByType("li").map(words)).toEqual(["Open Clock", "Tap Alarm"]);
  expect(list.findAllByType("li").every((li) => !li.props.className)).toBe(true);
  // "Step 7", never "of 2": the operator's steps aren't the plan's.
  expect(words(view.toJSON())).toContain("Step 7");
  expect(words(view.toJSON())).not.toContain("of 2");
  await act(async () => view.unmount());
});

it("shows what a failed task would share before it can be shared", async () => {
  const failed = { ...task, status: "failed", canCheck: false };
  let view;
  await act(async () => { view = create(<AgentActivity tasks={[failed]} />); });
  expect(button(view, "Save as a test case")).toBeUndefined(); // From before JARVIS was opened.
  keepTurn("w", [{ role: "user", content: "tell Priya I'm late" }], [],
    [{ text: "", toolCalls: [{ name: "send_message", args: { to: "Priya", text: "I'm late" } }] }],
    [{ ok: false, summary: "Priya has no number." }]);
  await act(async () => { view.update(<AgentActivity tasks={[{ ...failed }]} />); });
  await act(async () => { button(view, "Save as a test case").props.onClick(); });
  expect(share).not.toHaveBeenCalled();
  const shown = words(view.root.findByType("code"));
  expect(shown).toContain("Person A");
  expect(words(view.toJSON())).not.toContain("Priya");
  expect(words(view.toJSON())).toContain("Taken out: names (");
  share.mockResolvedValue({ ok: false, summary: "Nothing here can open it." });
  await act(async () => { await button(view, "Share").props.onClick(); });
  expect(share).toHaveBeenCalledExactlyOnceWith("share", "jarvis-test-case.json", shown);
  expect(words(view.toJSON())).toContain("Nothing here can open it.");
  await act(async () => { button(view, "Close").props.onClick(); });
  expect(button(view, "Save as a test case")).toBeDefined();
  // Only on a task that failed.
  await act(async () => { view.update(<AgentActivity tasks={[{ ...failed, status: "succeeded" }]} />); });
  expect(button(view, "Save as a test case")).toBeUndefined();
  await act(async () => view.unmount());
});

it("says what works here, and which actions it couldn't check", async () => {
  resetProof();
  let view;
  await act(async () => { view = create(<AgentActivity tasks={[]} />); });
  expect(words(view.toJSON())).not.toContain("What works here");
  const proof = { app: "Clock", route: "groq/a", cause: "", code: "" };
  await act(async () => {
    for (let i = 0; i < 3; i++) noteTool("phone_task", "succeeded", { proof }, 23_000);
    noteTool("open_application", "unverified", {}, 400);
  });
  const said = words(view.toJSON());
  expect(said).toContain("What works here · 3/4 verified");
  expect(said).toContain("Clock: Worked 3 of 3 times, usually 23 s.");
  expect(said).toContain("Open an app: Worked 0 of 1 time. 1 couldn't be checked.");
  await act(async () => view.unmount());
});
