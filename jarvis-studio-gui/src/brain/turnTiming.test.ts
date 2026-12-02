import { describe, expect, it } from "vitest";
import { newMetrics } from "./toolMetrics";
import { timingLine } from "./turnTiming";

describe("timingLine", () => {
  it("splits a spoken request from the moment the user stopped talking", () => {
    const metrics = {
      ...newMetrics(),
      choosing_ms: 1600,
      executing_ms: 300,
      verifying_ms: 900,
      model_requests: 3,
    };
    const line = timingLine(
      {
        text: "message mum saying hi",
        heardAt: 10_000,
        transcribedAt: 10_500,
        silenceMs: 1400,
        sentAt: 10_510,
        answeredAt: 13_510,
        speakingAt: 13_600,
      },
      metrics,
    );
    // 8.6 s stop-talking → 13.6 s voice = 5.0 s; answer 3.0 s, of which 2.8 s accounted for.
    expect(line).toBe(
      "“message mum saying hi” 5.0 s — silence 1.4 · speech-to-text 0.5 · model 1.6 (3 calls) · tools 0.3 · review 0.9 · other 0.2 · voice 0.1",
    );
  });

  it("names the fallbacks and hedges that slowed the model", () => {
    const metrics = {
      ...newMetrics(),
      choosing_ms: 23_100,
      model_requests: 3,
      fallbacks: 2,
      hedges: 1,
    };
    expect(timingLine({ text: "torch on", sentAt: 0, answeredAt: 23_600 }, metrics)).toBe(
      "“torch on” 23.6 s — model 23.1 (3 calls, 2 fallbacks, 1 hedge) · other 0.5",
    );
  });

  it("measures a typed request from send to answer", () => {
    expect(timingLine({ text: "what time is it", sentAt: 0, answeredAt: 40 })).toBe(
      "“what time is it” 0.0 s — other 0.0",
    );
  });
});
