import { describe, expect, it, vi } from "vitest";

const noted = vi.hoisted(() => vi.fn());
vi.mock("./memory/contactChoices", () => ({ noteContactSent: noted }));

import { collectDecisions } from "./decisions";
import type { DecisionView } from "./platform";

const view = (state: DecisionView["state"], ok: boolean): DecisionView => ({
  id: state,
  kind: "message",
  title: "Send to Priya Shah?",
  body: "on my way",
  state,
  answeredBy: "notification",
  expiresAt: 0,
  ok,
  summary: "",
  payload: { name: "Priya Shah" },
});

describe("decisions answered on the notification", () => {
  it("remembers the contact only for a send that went through", async () => {
    const got = await collectDecisions(async () => [
      view("done", true),
      view("failed", false),
      view("declined", false),
      view("expired", false),
    ]);
    expect(got).toHaveLength(4);
    expect(noted).toHaveBeenCalledTimes(1);
    expect(noted).toHaveBeenCalledWith("Priya Shah");
  });
});
