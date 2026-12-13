/* The approval prompt's deadline (MASTERPLAN quick win 7): a prompt nobody answered in
 * 90 s used to come back as "deny", and the reply said "you didn't approve it". It comes
 * back as "unanswered" now, which nothing runs on but nothing reports as a refusal. The
 * journal, the native bridge and the platform are stand-ins. */
import { useEffect } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../brain/workflow", () => ({
  WorkflowJournal: class {
    list() {
      return [];
    }
  },
  subscribeWorkflows: () => () => {},
}));
const decisionStatus = vi.hoisted(() => vi.fn(async () => ({ state: "open" })));
vi.mock("../../brain/platform", () => ({
  androidPlatform: { phone: {}, direct: { decisions: { status: decisionStatus } } },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("../../brain/tools/httpClient", () => ({ inTauri: () => false }));

const { useTaskCenter } = await import("./useTaskCenter");

let center;
let renderer;
function App() {
  const value = useTaskCenter();
  useEffect(() => {
    center = value;
  });
  return null;
}

const REQUEST = {
  taskId: "message_1",
  risk: "R2",
  action: "message",
  target: "Mum on WhatsApp",
  reason: "send “hi” to Mum on WhatsApp",
  text: "hi",
  untrustedScreenText: "",
};

beforeEach(async () => {
  vi.useFakeTimers();
  await act(async () => {
    renderer = create(<App />);
  });
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  vi.useRealTimers();
});

/** Opens the prompt; the decision, once there is one, in `.decision`. */
async function ask() {
  const asked = {};
  await act(async () => {
    center.authorizePhoneAction(REQUEST).then((d) => (asked.decision = d));
  });
  return asked;
}

describe("the approval prompt", () => {
  it("comes back unanswered, not denied, when nobody answers in 90 s", async () => {
    const asked = await ask();
    expect(center.phoneApproval).toMatchObject({ action: "message", text: "hi" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(89_000);
    });
    expect(asked.decision).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(asked.decision).toBe("unanswered");
    expect(center.phoneApproval).toBeNull();
  });

  it("takes the user's answer, and a dismissal as a no", async () => {
    const allowed = await ask();
    await act(async () => center.resolvePhoneApproval("allow"));
    expect(allowed.decision).toBe("allow");

    const dismissed = await ask();
    await act(async () => center.resolvePhoneApproval(undefined));
    expect(dismissed.decision).toBe("deny");
    // The deadline of an answered prompt changes nothing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(allowed.decision).toBe("allow");
    expect(dismissed.decision).toBe("deny");
  });

  it("closes as answered elsewhere once its notification is answered first", async () => {
    const asked = {};
    await act(async () => {
      center
        .authorizePhoneAction({ ...REQUEST, decisionId: "d1" })
        .then((d) => (asked.decision = d));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(decisionStatus).toHaveBeenCalledWith("d1");
    expect(asked.decision).toBeUndefined();
    decisionStatus.mockResolvedValue({ state: "done" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(asked.decision).toBe("elsewhere");
    expect(center.phoneApproval).toBeNull();
  });
});
