import { describe, expect, it, vi } from "vitest";
import {
  BARGE_WINDOW,
  bargeInOnset,
  handsFreeFallback,
  handsFreeNow,
  handsFreePolicy,
  onHandsFreeChange,
  setHandsFreeNow,
  type AudioRouteSnapshot,
} from "./handsFree";

const route = (type: string, name = "", carMode = false): AudioRouteSnapshot => ({
  seq: 1,
  output: { type, name },
  input: { type: "builtin_mic", name: "" },
  carMode,
});
const ON = { handsFree: true, conversationMode: false };
const OFF = { handsFree: false, conversationMode: false };

describe("the hands-free policy (core voice.hands_free)", () => {
  it("lets the user cut in on earbuds, and listens longer after a reply", () => {
    const hf = handsFreePolicy(route("bluetooth_a2dp", "Galaxy Buds2"), ON);
    expect(hf).toEqual({
      route: { kind: "earbuds", name: "Galaxy Buds2", label: "Galaxy Buds2" },
      active: true,
      bargeIn: true,
      followUp: true,
      followUpMs: 8000,
      driving: false,
    });
    expect(handsFreePolicy(route("wired_headset", "SM-E156B"), ON).route).toEqual({
      kind: "wired",
      name: "",
      label: "Wired headset",
    });
  });

  it("never on the loudspeaker or in the car, where the mic hears JARVIS", () => {
    const phone = handsFreePolicy(route("builtin_speaker"), ON);
    expect(phone.route.label).toBe("Phone speaker");
    expect(phone.bargeIn || phone.active || phone.followUp).toBe(false);
    const car = handsFreePolicy(route("bluetooth_a2dp", "MY VW"), ON);
    expect(car).toMatchObject({ driving: true, bargeIn: false, active: true, followUpMs: 8000 });
    expect(car.route.label).toBe("Car: MY VW");
    // Android Auto's car mode, over the phone's own speaker.
    expect(handsFreePolicy(route("builtin_speaker", "", true), ON).driving).toBe(true);
  });

  it("changes nothing with the switch off, or with no route read", () => {
    for (const hf of [
      handsFreePolicy(route("bluetooth_a2dp", "Galaxy Buds2"), OFF),
      handsFreePolicy(null, ON),
    ]) {
      expect(hf).toMatchObject({ active: false, bargeIn: false, driving: false, followUp: false });
      expect(hf.followUpMs).toBe(5000);
    }
    // Conversation mode keeps its 5 s window as before.
    const convo = handsFreePolicy(null, { handsFree: false, conversationMode: true });
    expect(convo).toEqual(handsFreeFallback(true));
  });
});

describe("the barge-in onset (core voice.barge_in)", () => {
  const ticks = (room: number, quiet: number, voice: number, talking: number) => [
    ...Array<number>(quiet).fill(room),
    ...Array<number>(talking).fill(voice),
  ];

  it("hears 300 ms of a voice over the room, not less", () => {
    expect(bargeInOnset(ticks(0.004, 20, 0.08, 2))).toBe(false);
    expect(bargeInOnset(ticks(0.004, 20, 0.08, 3))).toBe(true);
    expect(bargeInOnset(ticks(0.03, 40, 0.03, 0))).toBe(false);
  });

  it("sends only the newest window, and never a number JSON can't carry", () => {
    // A long reply: the first minute was loud (another conversation), then a room went
    // quiet; the window is all quiet room, so the old noise can't raise it.
    const long = [...ticks(0.2, 600, 0.004, 57), 0.08, 0.08, 0.08];
    expect(long.slice(-BARGE_WINDOW).every((v) => v < 0.1)).toBe(true);
    expect(bargeInOnset(long)).toBe(true);
    // A broken analyser tick would fail the whole call as JSON's null: it counts as zero.
    expect(bargeInOnset([...ticks(0.004, 20, 0, 0), NaN, Infinity, 0.08, 0.08, 0.08])).toBe(true);
  });
});

describe("what the route indicator reads", () => {
  it("is the decision while the switch is on, and tells its listeners", () => {
    const listener = vi.fn();
    const off = onHandsFreeChange(listener);
    const hf = handsFreePolicy(route("bluetooth_a2dp", "Galaxy Buds2"), ON);
    setHandsFreeNow(hf);
    expect(handsFreeNow()).toBe(hf);
    setHandsFreeNow(hf); // the same: nobody is told again
    setHandsFreeNow(null);
    expect(handsFreeNow()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    setHandsFreeNow(hf);
    expect(listener).toHaveBeenCalledTimes(2);
    setHandsFreeNow(null);
  });
});
