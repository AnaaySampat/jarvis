// TEMPORARY differential check (not committed): old TypeScript vs the Rust core.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as oldDirect from "./directCommands";
import * as oldOne from "./oneStep";
import * as oldConv from "./conversation";
import * as oldRem from "./reminderTime";
import * as oldTask from "./taskGuidance";
import * as oldAgents from "./agents";
import * as oldReply from "./replyChecks";
import * as newDirect from "../directCommands";
import * as newOne from "../oneStep";
import * as newConv from "../conversation";
import * as newRem from "../schedule/reminderTime";
import * as newTask from "../taskGuidance";
import * as newAgents from "../agents";
import * as newReply from "../replyChecks";
import type { ChatMessage } from "../types";

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) {
      if (f !== "zzold") walk(p, out);
    } else if (/\.(test\.ts|test\.js|json)$/.test(f)) out.push(p);
  }
  return out;
}

const corpus = new Set<string>();
for (const file of walk(join(__dirname, "..", ".."))) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/"((?:[^"\\\n]|\\.){1,300})"|'((?:[^'\\\n]|\\.){1,300})'|`([^`$\\\n]{1,300})`/g)) {
    const s = m[1] ?? m[2] ?? m[3];
    try {
      corpus.add(m[1] !== undefined ? JSON.parse(`"${s}"`) : s);
    } catch {
      corpus.add(s);
    }
  }
}
const extra = [
  "", " ", "Hey Jarvis, set volume to 40", "jarvis: please, call my mom on whatsapp!",
  "could you please set an alarm for 7.30pm?", "will you lock the screen", "volume up please",
  "turn up the volume for me", "dial +44 7700 900123", "call Jean-Luc", "call O'Brien",
  "call José María", "call 😀", "call  mum", "call my mum dad bro sis", "Open Google Maps app.",
  "launch the play store", "what is the time right now?", "what day is today today?",
  "set a timer for 1 second", "start the timer for 7 hours", "switch my dnd mode on",
  "enable vibration mode", "disable the screen rotation", "set my phone to normal mode",
  "put the phone back on ring", "previous song", "go back a track", "unpause the playback",
  "wake me at 7 a.m", "make my alarm at 11:59 p.m.", "set an alarm for 0 am",
  "Okay? Which?", "okay.", "Sure thing — done", "Got it — routing you", "understood?",
  "i’ve sent it", "It’s now on", "ok", "ok ok?", "certainly", "Alright, all set",
  "my phone", "in the YouTube Music app", "in the a app", "check my wi-fi", "my wifi",
  "any missed calls", "the TV", "my television", "remind me at 25:00", "at 12pm", "at 12am",
  "in 3h", "in 90 mins and 30 secs", "15:75", "at 7", "at 7:5", "7pm tomorrow", "in 0 minutes",
  "remind me in 5 about it", "10:30 pm", "12:00", "0:00", "23:59", "at 24", "13pm", "0pm",
  "@files", "@FILES list", "hi @browser, open x", "email a@b.com @phone hi", "@pc: shut down",
  "Ask the files agent to list it", "get your calendar agent: what's on", "browser agent",
  "use my web agent to search", "@constructorx hi", "travel agent, hi",
  "ſ", "K", "İstanbul", "ΑΣ", "a b", "tab\there", "﻿call mum",
];
for (const e of extra) corpus.add(e);
const texts = [...corpus];
// Variations: case, punctuation, prefixes.
for (const t of texts.slice()) {
  if (t.length < 80) {
    corpus.add(t.toUpperCase());
    corpus.add(`hey jarvis, ${t}`);
    corpus.add(`can you ${t}?`);
    corpus.add(`${t}.`);
    corpus.add(`please ${t} for me`);
  }
}
const all = [...corpus];
const short = all.filter((t) => t.length < 120);

describe("parity", () => {
  it(`corpus size ${all.length}`, () => expect(all.length).toBeGreaterThan(1000));

  it("directCommand", () => {
    for (const t of all)
      for (const tv of [false, true])
        expect(newDirect.directCommand(t, { tv }), t).toEqual(oldDirect.directCommand(t, { tv }));
  });

  it("namesAction", () => {
    const combos: [string, Record<string, unknown>][] = [
      ["device_control", { action: "flashlight_on" }],
      ["device_control", { action: "flashlight_off" }],
      ["device_control", { action: "dnd_off" }],
      ["device_control", { action: "ringer_silent" }],
      ["device_control", { action: "media_pause" }],
      ["device_control", { action: "mute" }],
      ["device_control", { action: "brightness", level: 3 }],
      ["device_control", { action: "auto_rotate_on" }],
      ["device_control", { action: "lock_screen" }],
      ["device_control", { action: ["flashlight_on"] }],
      ["device_control", {}],
      ["send_message", { to: "Mum", text: "hi" }],
      ["send_message", { to: "+44 7700", text: "hi" }],
      ["send_message", { to: "" }],
      ["call_contact", { to: "Papa" }],
      ["call_contact", { to: "jean luc" }],
      ["call_contact", { to: 7700 }],
      ["set_timer", { seconds: 5 }],
      ["set_alarm", {}],
      ["set_reminder", {}],
      ["play_media", {}],
      ["navigate_to", {}],
      ["open_application", { name: "x" }],
    ];
    for (const t of short)
      for (const [tool, args] of combos)
        expect(newOne.namesAction(t, tool, args), `${t} ${tool}`).toBe(
          oldOne.namesAction(t, tool, args),
        );
  });

  it("taskGuidance and mention", () => {
    for (const t of all) {
      expect(newTask.taskGuidanceKind(t), t).toBe(oldTask.taskGuidanceKind(t));
      expect(newTask.taskGuidanceFor(t), t).toBe(oldTask.taskGuidanceFor(t));
      expect(newAgents.mention(t), t).toEqual(oldAgents.mention(t));
    }
  });

  it("reminder times", () => {
    const nows = [
      new Date(2026, 0, 1, 10, 0, 0),
      new Date(2026, 2, 8, 1, 30, 0), // US spring forward day
      new Date(2026, 2, 29, 0, 45, 12), // EU spring forward day
      new Date(2026, 10, 1, 1, 10, 0), // US fall back day
      new Date(2026, 9, 25, 2, 30, 0),
      new Date(2026, 11, 31, 23, 59, 59),
    ];
    for (const t of all)
      for (const now of nows) {
        expect(newRem.parseReminderDetail(t, now), t).toEqual(oldRem.parseReminderDetail(t, now));
        expect(newRem.parseReminderWhen(t, now), t).toBe(oldRem.parseReminderWhen(t, now));
      }
  });

  it("reply checks", () => {
    const replies = short.filter((_, i) => i % 3 === 0);
    const users = short.filter((_, i) => i % 5 === 0);
    for (const u of users) {
      for (const ran of [false, true]) {
        expect(newReply.answeredPhoneWithoutLooking(u, ran), u).toBe(
          oldReply.answeredPhoneWithoutLooking(u, ran),
        );
        expect(newReply.answeredTvWithoutLooking(u, ran), u).toBe(
          oldReply.answeredTvWithoutLooking(u, ran),
        );
      }
      for (const r of replies)
        expect(newReply.claimedWithoutActing(u, r, false), `${u} | ${r}`).toBe(
          oldReply.claimedWithoutActing(u, r, false),
        );
    }
    for (const r of all) {
      expect(newReply.claimedWithoutActing("set a timer", r, false), r).toBe(
        oldReply.claimedWithoutActing("set a timer", r, false),
      );
      expect(newReply.claimedWithoutActing("draft a table", r, false), r).toBe(
        oldReply.claimedWithoutActing("draft a table", r, false),
      );
    }
    const summaries = short.filter((_, i) => i % 7 === 0);
    const tool = (summary: unknown): ChatMessage => ({
      role: "tool",
      content: JSON.stringify({ ok: true, summary }),
    });
    const history: ChatMessage[] = [
      ...summaries.map(tool),
      tool(12345),
      tool(null),
      tool([1, "a"]),
      { role: "tool", content: "nope" },
      { role: "tool", content: "null" },
      { role: "tool", content: '"str"' },
      { role: "tool", content: JSON.stringify({ ok: 1, summary: "x".repeat(198) + "😀" }).replace("\\ud83d\\ude00", "") },
      { role: "tool", content: JSON.stringify({ summary: "Sent 😀 to Mum ok" }) },
      { role: "tool", content: JSON.stringify({ summary: `cut ${"😀".slice(0, 1)} here and there` }) },
      { role: "user", content: "x" },
      tool("after the request"),
    ];
    const pastOld = oldReply.pastResults(history);
    const pastNew = newReply.pastResults(history);
    // Lone surrogates come back as U+FFFD from Rust; compare after the same mapping.
    expect(pastNew).toEqual(pastOld.map((s) => s.toWellFormed()));
    expect(newReply.pastResults(history.slice(0, 5))).toEqual(oldReply.pastResults(history.slice(0, 5)));
    for (const r of replies)
      for (const ran of [false, true])
        expect(newReply.restatesPastResult(r, pastOld, ran), r).toBe(
          oldReply.restatesPastResult(r, pastOld, ran),
        );
    const results = summaries.map((summary, i) => ({ ok: i % 2 === 0, summary: i % 4 ? summary : `${summary}${"y".repeat(900)}` }));
    for (let n = 0; n < results.length; n += 3)
      expect(newReply.partialReply(results.slice(n, n + 5))).toBe(
        oldReply.partialReply(results.slice(n, n + 5)),
      );
    expect(newReply.partialReply([])).toBe(oldReply.partialReply([]));
  });

  it("conversation", () => {
    const blocked =
      "I couldn't finish. (failed) Call request_tool_access for this tool, then enable JARVIS in Android Accessibility settings.";
    for (const u of short.filter((_, i) => i % 2 === 0)) {
      const msgs: ChatMessage[] = [
        { role: "user", content: "the original" },
        { role: "assistant", content: blocked },
        { role: "user", content: u },
      ];
      expect(newConv.conversationObjective(msgs), u).toBe(oldConv.conversationObjective(msgs));
      const msgs2: ChatMessage[] = [
        { role: "user", content: "the original" },
        { role: "assistant", content: u },
        { role: "user", content: "Done" },
      ];
      expect(newConv.conversationObjective(msgs2), u).toBe(oldConv.conversationObjective(msgs2));
    }
    const results = short.slice(0, 50).map((s, i) => ({
      ok: i % 2 === 0,
      summary: i % 3 ? s : s.repeat(30),
      ...(i % 4 ? { call: { name: `t${i}`, args: { a: s.repeat(i % 5 ? 1 : 40), n: i, o: { x: [1] } } } } : {}),
    }));
    for (let n = 0; n < results.length; n++)
      expect(newConv.traceOf(results.slice(n, n + 6))).toEqual(oldConv.traceOf(results.slice(n, n + 6)));
    const history: ChatMessage[] = results.map((r, i) => ({
      role: (["user", "assistant", "tool", "system"] as const)[i % 4],
      content: r.summary,
      ...(i % 3 ? { trace: oldConv.traceOf(results.slice(i, i + 4)) } : {}),
      ...(i % 5 === 0 ? { display: "d", external: false, uiId: "u", uiPending: true, images: ["x"] } : {}),
      ...(i % 7 === 0 ? { toolCalls: [{ id: "c", name: "n", args: { z: 1, a: 2 }, thoughtSignature: "sig" }] } : {}),
    }));
    for (const offered of [[], ["t1", "t2", "t5", "t6", "t9", "t13"], results.map((_, i) => `t${i}`)]) {
      const decl = offered.map((name) => ({ name, description: "" }));
      expect(newConv.withToolTrace(history, decl)).toEqual(oldConv.withToolTrace(history, decl));
    }
  });
});
