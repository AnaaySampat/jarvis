import { expect, it } from "vitest";
import { loudness, noteVoice, voiceLevel } from "./voiceLevel";

it("is nothing for the room, rises with the voice and stops at 1", () => {
  expect(loudness(0.02, 0.02)).toBe(0);
  const [soft, normal, loud] = [0.04, 0.08, 0.16].map((rms) => loudness(rms, 0.02));
  expect(soft).toBeGreaterThan(0.2);
  expect(normal).toBeGreaterThan(soft);
  expect(loud).toBeGreaterThan(normal);
  expect(loudness(1, 0.02)).toBe(1);
  expect(loudness(0, 0)).toBe(0); // a silent mic isn't a voice
});

it("says nothing once the microphone has stopped reporting", () => {
  expect(voiceLevel(0)).toBeNull();
  noteVoice(0.1, 0.01, 1000);
  expect(voiceLevel(1100)).toBeGreaterThan(0.5);
  expect(voiceLevel(1600)).toBeNull();
  noteVoice(Number.NaN, 0.01, 2000);
  expect(voiceLevel(2000)).toBeNull();
});
