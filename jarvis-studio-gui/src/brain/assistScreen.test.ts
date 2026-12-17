import { afterEach, expect, it, vi } from "vitest";
import {
  KEEP_COUNT,
  KEEP_MS,
  clearScreen,
  earlierScreen,
  earlierScreenNote,
  forgetScreens,
  onScreenChange,
  screenFile,
  screenForThis,
  screenState,
  setScreen,
  setScreenOn,
} from "./assistScreen";
import { TEXT_CAP } from "./attachments";

afterEach(() => {
  clearScreen();
  forgetScreens();
});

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

it("keeps a screen a request carried after its sheet closes, for a request that points back", () => {
  const t0 = 1_000_000;
  setScreen({
    app: "com.google.android.gm",
    label: "Gmail",
    text: "Rohan: the meeting moved to 5",
  });
  screenFile(t0);
  clearScreen();
  // Nothing on screen now, and the request points back at what was read.
  const found = earlierScreen("now send that summary to Rohan", undefined, t0 + 4 * 60_000);
  expect(found?.screen.label).toBe("Gmail");
  expect(found?.minutes).toBe(4);
  const note = earlierScreenNote("reply to that email", undefined, t0 + 60_000)!;
  expect(note).toMatch(/^EARLIER ON SCREEN: the words of Gmail, read 1 minute ago/);
  expect(note).toContain("Rohan: the meeting moved to 5");
  // A request that doesn't point back gets nothing.
  expect(earlierScreen("turn the torch on", undefined, t0 + 60_000)).toBeUndefined();
  // The same words on screen again aren't "earlier".
  expect(earlierScreen("that email", "Rohan: the meeting moved to 5", t0)).toBeUndefined();
  // Past KEEP_MS it's gone.
  expect(earlierScreen("that email", undefined, t0 + KEEP_MS)).toBeUndefined();
  expect(earlierScreen("that email", undefined, t0 + 60_000)).toBeUndefined();
});

it("keeps only screens that were read, newest first, and picks the one named", () => {
  // The chip was off: never read, never kept.
  setScreen({ app: "a", label: "Notes", text: "secret plan" });
  setScreenOn(false);
  screenFile(1);
  clearScreen();
  expect(earlierScreen("that note", undefined, 2)).toBeUndefined();

  for (let i = 0; i <= KEEP_COUNT; i++) {
    setScreen({ app: `p${i}`, label: `App${i}`, text: `words ${i}` });
    screenFile(10 + i);
  }
  // A new sheet keeps the last one too.
  setScreen(null);
  expect(earlierScreen("that message", undefined, 100)?.screen.label).toBe(`App${KEEP_COUNT}`);
  expect(earlierScreen("that message from App2", undefined, 100)?.screen.label).toBe("App2");
  // The oldest fell off.
  expect(earlierScreen("that message from App0", undefined, 100)?.screen.label).toBe(
    `App${KEEP_COUNT}`,
  );
});

it("gives 'this' the live screen, else the newest screen a request read", () => {
  expect(screenForThis()).toBeUndefined();
  setScreen({ app: "com.android.chrome", label: "Chrome", text: "watch https://a.b/v.mp4" });
  expect(screenForThis()).toEqual({ label: "Chrome", text: "watch https://a.b/v.mp4" });
  // Chip off: the live screen isn't offered, and nothing was read yet.
  setScreenOn(false);
  expect(screenForThis()).toBeUndefined();
  setScreenOn(true);
  const at = Date.now();
  screenFile(at); // a request carried it: kept after the sheet closes
  clearScreen();
  expect(screenForThis(at + 1000)).toEqual({ label: "Chrome", text: "watch https://a.b/v.mp4" });
  expect(screenForThis(at + KEEP_MS + 1)).toBeUndefined();
});
