import { describe, expect, it } from "vitest";
import { directChain, directChainReply, directCommand, directStep } from "./directCommands";
import { agentResult } from "./results";
import type { ToolResult } from "./types";

describe("unambiguous direct commands", () => {
  it.each([
    ["Set volume to 40%", "set_volume", { level: 40 }],
    ["Please change my media volume to 0 percent.", "set_volume", { level: 0 }],
    ["set a timer for 5 minutes", "set_timer", { seconds: 300 }],
    ["Start timer for 2 hours please!", "set_timer", { seconds: 7200 }],
    ["Turn on the flashlight.", "device_control", { action: "flashlight_on" }],
    ["switch the torch off", "device_control", { action: "flashlight_off" }],
    ["flash light on please", "device_control", { action: "flashlight_on" }],
    ["Open WhatsApp.", "open_application", { name: "WhatsApp" }],
    ["please launch the YouTube Music app", "open_application", { name: "YouTube Music" }],
    ["Hey Jarvis, turn on the flashlight.", "device_control", { action: "flashlight_on" }],
    ["Turn on do not disturb.", "device_control", { action: "dnd_on" }],
    ["turn DND off", "device_control", { action: "dnd_off" }],
    ["Put my phone on silent", "device_control", { action: "ringer_silent" }],
    ["put the phone on vibrate", "device_control", { action: "ringer_vibrate" }],
    ["turn off silent mode", "device_control", { action: "ringer_normal" }],
    ["Lock my phone.", "device_control", { action: "lock_screen" }],
    ["disable auto-rotate", "device_control", { action: "auto_rotate_off" }],
    ["Pause the music.", "device_control", { action: "media_pause" }],
    ["skip this song", "device_control", { action: "media_next" }],
    ["previous track", "device_control", { action: "media_previous" }],
    ["turn the volume up", "device_control", { action: "volume_up" }],
    ["Set an alarm for 7:30 a.m.", "set_alarm", { hour: 7, minute: 30 }],
    ["wake me up at 6 pm", "set_alarm", { hour: 18, minute: 0 }],
    ["set an alarm for 12 am", "set_alarm", { hour: 0, minute: 0 }],
    ["What time is it?", "get_time", {}],
    ["what’s today’s date", "get_day", {}],
    ["Call Mum.", "call_contact", { to: "Mum", app: "phone" }],
    ["call my mom on WhatsApp", "call_contact", { to: "mom", app: "whatsapp" }],
    ["please switch on the torch for me", "device_control", { action: "flashlight_on" }],
    ["Can you turn off the torch for me please?", "device_control", { action: "flashlight_off" }],
    ["could you call Mum?", "call_contact", { to: "Mum", app: "phone" }],
    // Read from its words, not matched against a sentence: any word order and filler.
    ["increase the volume", "device_control", { action: "volume_up" }],
    ["a bit louder please", "device_control", { action: "volume_up" }],
    ["I want the torch on", "device_control", { action: "flashlight_on" }],
    ["turn on the flashlight on my phone now", "device_control", { action: "flashlight_on" }],
    ["set a 5 minute timer", "set_timer", { seconds: 300 }],
    ["timer for five minutes", "set_timer", { seconds: 300 }],
    ["set a timer for 1.5 hours", "set_timer", { seconds: 5400 }],
    ["set a timer for 1 hour 20 minutes", "set_timer", { seconds: 4800 }],
    ["set a timer for half an hour", "set_timer", { seconds: 1800 }],
    ["wake me at seven thirty in the morning", "set_alarm", { hour: 7, minute: 30 }],
    ["set an alarm for 19:30", "set_alarm", { hour: 19, minute: 30 }],
    ["open up Spotify", "open_application", { name: "Spotify" }],
    ["tell me the time", "get_time", {}],
    ["volume to forty percent", "set_volume", { level: 40 }],
  ])("parses %s", (input, name, args) =>
    expect(directCommand(input as string)).toMatchObject({ name, args }),
  );
  it.each([
    "set volume to 101",
    "set volume to -5",
    "set volume to 4.5",
    "set volume to 40 and start music",
    "set volume to 40 on the TV",
    'say "set volume to 40"',
    "how do I set volume to 40",
    "set a timer for 0 minutes",
    "set a timer for 9999999 hours",
    "set a timer for 5 minutes tomorrow",
    "set a timer for 5 minutes and call Mom",
    "cancel my timer",
    "set alarm for 7",
    "set volume to 40?",
    "open it",
    "open the door",
    "open wifi settings",
    "open youtube.com",
    "open Spotify and play lofi",
    "open netflix on the TV",
    "how do I turn on the flashlight",
    "turn on the flashlight in 5 minutes",
    "turn on the light",
    "call me later",
    "call it a day",
    "call mom later",
    "call an uber",
    "call mom and tell her I'm late",
    "set an alarm for 13:30 pm",
    "set an alarm for 7:75 am",
    "set an alarm for 7 am tomorrow",
    "lock it",
    "what time is it in Tokyo",
    "pause",
    "next",
    "turn on silent mode for an hour",
    "phone settings",
    "call of duty",
    "ring the bell",
    "can you call me later?",
    "could you tell me what time it is in Tokyo?",
    "can you turn on the flashlight in 5 minutes?",
    "don't turn on the torch",
    "turn on the torch when I get home",
    "is the torch on?",
    "turn it up",
    "set an alarm for 7:30",
  ])("leaves ambiguous or compound input to the model: %s", (input) =>
    expect(directCommand(input)).toBeUndefined(),
  );
  it("leaves music words to the model while a TV is paired (they may mean the TV)", () => {
    expect(directCommand("pause the music", { tv: true })).toBeUndefined();
    expect(directCommand("turn the volume up", { tv: true })).toBeUndefined();
    expect(directCommand("lock my phone", { tv: true })).toMatchObject({
      args: { action: "lock_screen" },
    });
  });
});

describe("chains of direct commands", () => {
  const steps = (text: string, tv = false) =>
    directChain(text, { tv })?.map(({ name, args }) => [name, args]);

  it.each([
    [
      "Turn on the torch and set volume to 40.",
      [
        ["device_control", { action: "flashlight_on" }],
        ["set_volume", { level: 40 }],
      ],
    ],
    [
      "open Spotify and turn the volume up",
      [
        ["open_application", { name: "Spotify" }],
        ["device_control", { action: "volume_up" }],
      ],
    ],
    [
      "turn on the torch and do not disturb",
      [
        ["device_control", { action: "flashlight_on" }],
        ["device_control", { action: "dnd_on" }],
      ],
    ],
    [
      "turn off dnd and the flashlight",
      [
        ["device_control", { action: "dnd_off" }],
        ["device_control", { action: "flashlight_off" }],
      ],
    ],
    [
      "turn the torch on then off",
      [
        ["device_control", { action: "flashlight_on" }],
        ["device_control", { action: "flashlight_off" }],
      ],
    ],
    [
      "set an alarm for 7am, then call Mum",
      [
        ["set_alarm", { hour: 7, minute: 0 }],
        ["call_contact", { to: "Mum", app: "phone" }],
      ],
    ],
    [
      "torch on aur dnd bhi",
      [
        ["device_control", { action: "flashlight_on" }],
        ["device_control", { action: "dnd_on" }],
      ],
    ],
    [
      "volume up and volume up",
      [
        ["device_control", { action: "volume_up" }],
        ["device_control", { action: "volume_up" }],
      ],
    ],
  ])("runs %s step by step", (input, expected) => expect(steps(input)).toEqual(expected));

  it.each([
    "turn on the torch",
    "turn on the torch and play lofi",
    "call mum and dad",
    "call mum and turn on the torch",
    "rock and roll",
    "torch on, dnd on, volume up, volume down, lock my phone, what time is it and what's the date",
  ])("leaves %s to a lone command or the model", (input) =>
    expect(directChain(input)).toBeUndefined(),
  );

  it("leaves music words to the model while a TV is paired", () => {
    expect(steps("pause the music and turn on the torch", true)).toBeUndefined();
    expect(steps("pause the music and turn on the torch")).toHaveLength(2);
  });

  it("says each step in words", () => {
    expect(directStep({ id: "direct", name: "set_alarm", args: { hour: 19, minute: 5 } })).toBe(
      "set an alarm for 7:05 PM",
    );
    expect(directStep({ id: "direct", name: "device_control", args: { action: "dnd_on" } })).toBe(
      "turn Do Not Disturb on",
    );
  });

  const ran = (ok: boolean, summary: string): ToolResult => {
    const result: ToolResult = { ok, summary };
    return { ...result, result: agentResult(result, "step", "device_control") };
  };

  it("answers in the receipts' own words, labelled like the model path when one isn't done", () => {
    expect(directChainReply([ran(true, "Flashlight on."), ran(true, "Volume up.")], [])).toEqual({
      reply: "Flashlight on. Volume up.",
      status: "succeeded",
    });
    const alarm: ToolResult = {
      ok: true,
      summary: "Sent the 07:00 alarm request to your Clock app.",
      verification: { status: "unverified", method: "android_clock_intent_accepted" },
    };
    alarm.result = agentResult(alarm, "alarm", "set_alarm");
    // standalone's view: the receipt decides ok.
    alarm.ok = alarm.result.ok;
    expect(directChainReply([alarm, ran(true, "Do Not Disturb on.")], [])).toEqual({
      reply:
        "Here's where that stands, sir: (unconfirmed) Sent the 07:00 alarm request to your Clock app. — Do Not Disturb on.",
      status: "unverified",
    });
    expect(directChainReply([ran(false, "No flashlight."), ran(true, "Volume up.")], [])).toEqual({
      reply:
        "I couldn't finish all of that, sir. Here's what I did get: (failed) No flashlight. — Volume up.",
      status: "failed",
    });
  });

  it("names the steps STOP kept from running", () => {
    const notRun = [{ id: "direct", name: "device_control", args: { action: "dnd_on" } }];
    expect(directChainReply([ran(true, "Flashlight on.")], notRun)).toEqual({
      reply:
        "I couldn't finish all of that, sir. Here's what I did get: Flashlight on. Stopped, so this didn't run: turn Do Not Disturb on.",
      status: "partial",
    });
    expect(directChainReply([], notRun)).toEqual({
      reply: "Stopped. None of that ran.",
      status: "failed",
    });
  });
});
