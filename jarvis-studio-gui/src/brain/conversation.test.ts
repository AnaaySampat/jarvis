import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./types";
import { conversationObjective, traceOf, withToolTrace } from "./conversation";

const objective = "Open Settings and freshly read both IMEI numbers from the phone screen";
const blocked =
  "I couldn't finish. (failed) Call request_tool_access for this tool, then enable JARVIS in Android Accessibility settings. Still unconfirmed: read both IMEI numbers.";
const messages = (reply: string, followup = "Done"): ChatMessage[] => [
  { role: "user", content: objective },
  { role: "assistant", content: reply },
  { role: "user", content: followup },
];

describe("conversation objective", () => {
  it.each(["Done", "It is enabled", "The accessibility is done"])(
    "retains the unstarted request after setup acknowledgment %s",
    (followup) => {
      expect(conversationObjective(messages(blocked, followup))).toBe(objective);
    },
  );
  it("recognizes the stopped Accessibility service response", () => {
    expect(
      conversationObjective(
        messages(
          "I can't control your phone, and I haven't done anything. Turn JARVIS off and on again in Accessibility, then ask again.",
        ),
      ),
    ).toBe(objective);
  });
  it.each([
    "Both IMEI numbers were read and reported.",
    "The message may already have been sent. Enable Accessibility and check the phone before retrying. Not run again.",
    "Not run again. The outcome is unknown. Enable permission before another request.",
    "Not run again; the message was already sent. Enable Accessibility.",
    "I'm ready when you are.",
  ])("does not resume completed, uncertain or unrelated work: %s", (reply) => {
    expect(conversationObjective(messages(reply))).toBe("Done");
  });
  it("does not turn thanks or a new task into a continuation", () => {
    expect(conversationObjective(messages(blocked, "Thanks"))).toBe("Thanks");
    expect(conversationObjective(messages(blocked, "Accessibility"))).toBe("Accessibility");
    expect(conversationObjective(messages(blocked, "Now check the weather"))).toBe(
      "Now check the weather",
    );
  });
  it("uses only the supplied conversation, without searching older unrelated requests", () => {
    expect(conversationObjective([{ role: "user", content: "Done" }])).toBe("Done");
    expect(
      conversationObjective([
        ...messages(blocked),
        { role: "assistant", content: "No action ran. Enable Accessibility first." },
        { role: "user", content: "Done" },
      ]),
    ).toBe(objective);
  });
});

describe("withToolTrace", () => {
  const offered = [{ name: "device_control", description: "" }];
  const history: ChatMessage[] = [
    { role: "user", content: "I need the torch on" },
    {
      role: "assistant",
      content: "Flashlight on.",
      trace: [
        {
          name: "device_control",
          args: { action: "flashlight_on" },
          ok: true,
          summary: "Flashlight on.",
        },
      ],
    },
  ];

  it("replays a tool-backed answer as the call, its result, then the answer", () => {
    expect(withToolTrace(history, offered)).toEqual([
      { role: "user", content: "I need the torch on" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "h1_0", name: "device_control", args: { action: "flashlight_on" } }],
      },
      {
        role: "tool",
        toolCallId: "h1_0",
        toolName: "device_control",
        content: JSON.stringify({ ok: true, summary: "Flashlight on." }),
      },
      { role: "assistant", content: "Flashlight on." },
    ]);
  });

  it("leaves out calls to tools this turn doesn't offer, and the trace field itself", () => {
    expect(withToolTrace(history, [])).toEqual([
      { role: "user", content: "I need the torch on" },
      { role: "assistant", content: "Flashlight on." },
    ]);
  });

  it("replays a trace only right after a user message", () => {
    // Seen live: the 12-turn window opened on a traced answer, so Gemini's contents began
    // with a function call and it 400'd ("function call turn comes immediately after a
    // user turn"). Two answers in a row (a pending turn left out between them) likewise.
    const answer = history[1]!;
    const replayedRoles = (h: ChatMessage[]) =>
      withToolTrace(h, offered).map((m) => (m.toolCalls ? "call" : m.role));
    expect(replayedRoles([answer, { role: "user", content: "thanks" }])).toEqual([
      "assistant",
      "user",
    ]);
    expect(replayedRoles([history[0]!, answer, answer])).toEqual([
      "user",
      "call",
      "tool",
      "assistant",
      "assistant",
    ]);
    expect(withToolTrace([answer], offered)).toEqual([
      { role: "assistant", content: "Flashlight on." },
    ]);
  });

  it("keeps the last six calls with short results", () => {
    const long = "x".repeat(500);
    const results = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      ok: true,
      summary: n === 7 ? long : `r${n}`,
      call: { name: "get_time", args: { n } },
    }));
    const trace = traceOf([...results, { ok: true, summary: "no call" }])!;
    // Every step of a five- or six-step chain survives into the next turn's history.
    expect(trace.map((t) => t.args.n)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(trace[5]!.summary.length).toBe(200);
    expect(traceOf([{ ok: true, summary: "no call" }])).toBeUndefined();
    expect(traceOf(results, 3)!.map((t) => t.args.n)).toEqual([5, 6, 7]);
  });
});
