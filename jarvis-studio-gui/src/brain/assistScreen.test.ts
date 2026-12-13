import { afterEach, expect, it, vi } from "vitest";
import {
  clearScreen,
  onScreenChange,
  screenFile,
  screenState,
  setScreen,
  setScreenOn,
} from "./assistScreen";
import { TEXT_CAP } from "./attachments";

afterEach(() => clearScreen());

it("hands a request what was on screen only while the chip is on", () => {
  expect(screenFile()).toBeUndefined();
  setScreen({ app: "com.whatsapp", label: "WhatsApp", text: "Mum: where are you?" });
  expect(screenState()).toEqual({ label: "WhatsApp", on: true });
  expect(screenFile()).toEqual({ name: "WhatsApp", kind: "screen", text: "Mum: where are you?" });
  setScreenOn(false);
  expect(screenFile()).toBeUndefined();
  // A new sheet starts on again.
  setScreen({ app: "com.whatsapp", label: "WhatsApp", text: "Mum: ok" });
  expect(screenFile()?.text).toBe("Mum: ok");
});

it("forgets the screen when the sheet closes, and tells the chip", () => {
  const listener = vi.fn();
  const stop = onScreenChange(listener);
  setScreen({ app: "a", label: "Notes", text: "x".repeat(TEXT_CAP + 50) });
  expect(screenFile()?.text).toHaveLength(TEXT_CAP);
  clearScreen();
  expect(screenState()).toBeNull();
  expect(screenFile()).toBeUndefined();
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
});
