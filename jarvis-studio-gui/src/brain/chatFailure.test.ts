import { describe, expect, it } from "vitest";
import { chatFailure } from "./chatFailure";
import { ExhaustedError } from "./ask";
import { ProviderError, StoppedError } from "./errorClass";

const QUOTA =
  "I've used up the free quota on every model I can reach, sir. It should free up in about 20 minutes.";
const calm = { online: true, acted: false };

describe("chatFailure", () => {
  it("shows the ladder's own sentence when the quota is spent, with the keys as the fix", () => {
    const spent = new ExhaustedError(QUOTA, new ProviderError("groq 429", { status: 429 }));
    expect(chatFailure(spent, calm)).toEqual({ text: QUOTA, fix: "keys" });
  });

  it("names a refused key and a busy provider plainly", () => {
    const refused = new ExhaustedError(QUOTA, new ProviderError("gemini 401", { status: 401 }));
    expect(chatFailure(refused, calm)).toEqual({
      text: "An API key was refused, so no AI model could answer. Check your keys.",
      fix: "keys",
    });
    const expired = new ProviderError("Gemini 400", {
      status: 400,
      detail: '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}',
    });
    expect(chatFailure(new ExhaustedError(QUOTA, expired), calm)).toEqual(
      chatFailure(refused, calm),
    );
    const busy = new ExhaustedError(QUOTA, new ProviderError("groq 503", { status: 503 }));
    expect(chatFailure(busy, calm).fix).toBe("retry");
  });

  it("keeps a stopped request's words and never quotes any other error", () => {
    const noProvider = new StoppedError("no_provider", "Set up an AI provider before continuing.");
    expect(chatFailure(noProvider, calm)).toEqual({
      text: "Set up an AI provider before continuing.",
      fix: "keys",
    });
    const bug = new TypeError("Cannot read properties of undefined (reading 'key: gsk_secret')");
    expect(chatFailure(bug, calm)).toEqual({
      text: "Something went wrong before I could answer.",
      fix: "retry",
    });
  });

  it("sends a request that had started to Tasks, offline or not", () => {
    const busy = new ExhaustedError(QUOTA, new ProviderError("groq 503", { status: 503 }));
    expect(chatFailure(busy, { online: true, acted: true }).fix).toBe("tasks");
    expect(chatFailure(new Error("x"), { online: false, acted: false })).toEqual({
      text: "You're offline, so I couldn't reach an AI model. Try again once you're connected.",
      fix: "retry",
    });
  });
});
