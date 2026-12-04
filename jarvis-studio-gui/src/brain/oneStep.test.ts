import { describe, expect, it } from "vitest";
import { namesAction } from "./oneStep";

describe("namesAction", () => {
  it("accepts an action the request names, the same way round", () => {
    expect(
      namesAction("please switch on the torch for me", "device_control", {
        action: "flashlight_on",
      }),
    ).toBe(true);
    expect(
      namesAction("please turn on do not disturb for me", "device_control", { action: "dnd_on" }),
    ).toBe(true);
    expect(
      namesAction("message Papa on WhatsApp saying hello", "send_message", {
        to: "Papa",
        text: "hello",
      }),
    ).toBe(true);
    expect(namesAction("call mum", "call_contact", { to: "Mum" })).toBe(true);
    expect(namesAction("set a 5 minute timer", "set_timer", { seconds: 300 })).toBe(true);
    expect(namesAction("take me to the airport", "navigate_to", { destination: "airport" })).toBe(
      true,
    );
  });

  it("sends anything else to the completion review", () => {
    // The live mix-up: asked for Do Not Disturb, the flashlight changed.
    expect(
      namesAction("please turn do not disturb off again", "device_control", {
        action: "flashlight_off",
      }),
    ).toBe(false);
    expect(namesAction("turn the torch off", "device_control", { action: "flashlight_on" })).toBe(
      false,
    );
    expect(namesAction("turn it off", "device_control", { action: "dnd_off" })).toBe(false);
    expect(namesAction("call Papa", "send_message", { to: "Papa", text: "hi" })).toBe(false);
    expect(namesAction("message Papa", "send_message", { to: "Mum", text: "hi" })).toBe(false);
    expect(namesAction("set an alarm for seven", "set_timer", { seconds: 25200 })).toBe(false);
    expect(namesAction("call mal", "call_contact", { to: "Al" })).toBe(false);
    expect(namesAction("open the clock", "open_application", { name: "Clock" })).toBe(false);
  });

  it("is false when the request asks for more than that one action", () => {
    const torch = { action: "flashlight_on" };
    expect(namesAction("turn on the torch and do not disturb", "device_control", torch)).toBe(
      false,
    );
    expect(namesAction("torch on, set an alarm for 7am", "device_control", torch)).toBe(false);
    expect(namesAction("turn the torch on then off", "device_control", torch)).toBe(false);
    // A greeting, "please" or a reason isn't a second request.
    expect(namesAction("Jarvis, turn on the torch please", "device_control", torch)).toBe(true);
    expect(namesAction("turn on the torch, it's too dark", "device_control", torch)).toBe(true);
    // Nor are joins inside the message itself.
    expect(
      namesAction("message mum saying I'm late and hungry", "send_message", {
        to: "Mum",
        text: "I'm late and hungry",
      }),
    ).toBe(true);
  });
});
