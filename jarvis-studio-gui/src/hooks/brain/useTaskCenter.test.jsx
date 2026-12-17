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
const decisionEdit = vi.hoisted(() =>
  vi.fn(async (_id, text) => ({ ok: true, summary: "", decision: { payload: { text } } })),
);
vi.mock("../../brain/platform", () => ({
  androidPlatform: {
    phone: {},
    direct: { decisions: { status: decisionStatus, edit: decisionEdit } },
  },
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

  it("holds its wait while the words are edited, then gives a fresh 90 s", async () => {
    const asked = await ask();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(80_000);
      center.holdPhoneApproval(true);
      // Device run 2026-12-17: the card parked mid-edit and the edit was lost.
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(asked.decision).toBeUndefined();
    await act(async () => {
      center.holdPhoneApproval(false);
      await vi.advanceTimersByTimeAsync(89_000);
    });
    expect(asked.decision).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(asked.decision).toBe("unanswered");
  });

  it("never waits forever on an edit left open", async () => {
    const asked = await ask();
    await act(async () => {
      center.holdPhoneApproval(true);
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 500);
    });
    expect(asked.decision).toBe("unanswered");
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

describe("Edit on a message's card", () => {
  it("is offered only where a native row holds the words, and changes them there", async () => {
    await ask();
    expect(center.phoneApproval.editable).toBe(false);
    await act(async () => center.resolvePhoneApproval("deny"));

    decisionStatus.mockResolvedValue({ state: "open" });
    const asked = {};
    await act(async () => {
      center
        .authorizePhoneAction({ ...REQUEST, decisionId: "d2" })
        .then((d) => (asked.decision = d));
    });
    expect(center.phoneApproval.editable).toBe(true);
    let res;
    await act(async () => {
      res = await center.editPhoneApproval("hi, running late");
    });
    expect(res.ok).toBe(true);
    expect(decisionEdit).toHaveBeenCalledWith("d2", "hi, running late");
    expect(center.phoneApproval.text).toBe("hi, running late");
    // Editing sends nothing: the card still waits for Send.
    expect(asked.decision).toBeUndefined();
    await act(async () => center.resolvePhoneApproval("allow"));
    expect(asked.decision).toBe("allow");
  });

  it("shows words changed on the notification", async () => {
    decisionStatus.mockResolvedValue({ state: "open", payload: { text: "edited there" } });
    await act(async () => {
      center.authorizePhoneAction({ ...REQUEST, decisionId: "d3" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(center.phoneApproval.text).toBe("edited there");
    await act(async () => center.resolvePhoneApproval("deny"));
    decisionStatus.mockResolvedValue({ state: "open" });
  });
});

describe("the which-one prompt (“Which Priya?”)", () => {
  const CHOICE = {
    question: "Which Priya?",
    options: ["Priya Shah", "Priya Mehta"],
    detail: "Message: “hi”",
  };
  async function choose(request = CHOICE) {
    const asked = {};
    await act(async () => {
      center.askPhoneChoice(request).then((a) => (asked.answer = a));
    });
    return asked;
  }

  it("takes the person picked, by position, and anything else as a cancel", async () => {
    const picked = await choose();
    expect(center.phoneChoice).toEqual(CHOICE);
    await act(async () => center.resolvePhoneChoice(1));
    expect(picked.answer).toEqual({ pick: 1 });
    expect(center.phoneChoice).toBeNull();

    const cancelled = await choose();
    await act(async () => center.resolvePhoneChoice("cancel"));
    expect(cancelled.answer).toBe("cancel");
  });

  it("comes back unanswered after 90 s, never a guess", async () => {
    const asked = await choose();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_500);
    });
    expect(asked.answer).toBe("unanswered");
    expect(center.phoneChoice).toBeNull();
  });

  it("closes once its notification is answered first", async () => {
    decisionStatus.mockResolvedValue({ state: "open" });
    const asked = await choose({ ...CHOICE, decisionId: "q1" });
    decisionStatus.mockResolvedValue({ state: "answered", choice: "Priya Shah" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(decisionStatus).toHaveBeenCalledWith("q1");
    expect(asked.answer).toBe("elsewhere");
  });

  it("isn't shown over an open approval", async () => {
    await ask();
    const asked = await choose();
    expect(asked.answer).toBe("unanswered");
  });
});
