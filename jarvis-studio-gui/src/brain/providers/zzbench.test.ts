// TEMPORARY benchmark (deleted before commit).
import { it } from "vitest";
import * as oldG from "./zzold_gemini";
import * as newG from "./gemini";
import { coreCall } from "../core";
import { toolPalette } from "../tools/registry";
import type { BrainConfig } from "../config";
import type { ChatMessage } from "../types";

const cfg = { tier: "gemini", keys: { gemini: ["k"] } } as unknown as BrainConfig;
const palette = toolPalette(cfg as never);
const system = "You are JARVIS. ".repeat(400); // ~6.4 KB system prompt
function history(n: number): ChatMessage[] {
  const out: ChatMessage[] = [{ role: "system", content: system }];
  for (let i = 0; i < n; i++) {
    out.push({ role: "user", content: `Please do task number ${i} and tell me how it went.` });
    out.push({
      role: "assistant",
      content: "",
      toolCalls: [{ id: `c${i}`, name: "device_control", args: { action: "volume_up", value: 2 } }],
    });
    out.push({
      role: "tool",
      toolCallId: `c${i}`,
      toolName: "device_control",
      content: JSON.stringify({ ok: true, summary: "Volume raised. ".repeat(20), data: { level: 7 } }),
    });
    out.push({ role: "assistant", content: "Done — the volume is up two steps." });
  }
  return out;
}

function time(label: string, f: () => unknown, n = 2000): number {
  for (let i = 0; i < 200; i++) f();
  const t0 = performance.now();
  for (let i = 0; i < n; i++) f();
  const us = ((performance.now() - t0) / n) * 1000;
  console.log(`${label}: ${us.toFixed(1)} µs`);
  return us;
}

it("breakdown", () => {
  const typical = history(5);
  const args = [typical.map(newG.withoutAttachmentBytes), palette, null, false];
  console.log(`args bytes ${JSON.stringify(args).length}`);
  time("JSON.stringify(args)", () => JSON.stringify(args));
  time("core.echo(args)", () => coreCall("core.echo", args));
  time("core.echo(palette)", () => coreCall("core.echo", palette));
  time("core.echo(messages)", () => coreCall("core.echo", args[0]));
  const s = JSON.stringify(args);
  time("core.echo(args as one string)", () => coreCall("core.echo", s));
  time("gemini_request raw coreCall", () => coreCall("providers.gemini_request", ...args));
}, 60000);

it.skip("bench", () => {
  const typical = history(5); // 21 messages
  const small = palette.slice(0, 12);
  const bodyBytes = JSON.stringify(oldG.buildRequest(typical, small)).length;
  console.log(`palette ${palette.length} tools; typical body ${bodyBytes} B; full-palette body ${JSON.stringify(oldG.buildRequest(typical, palette)).length} B`);
  time("old TS  buildRequest + stringify (typical, 12 tools)", () => JSON.stringify(oldG.buildRequest(typical, small)));
  time("Rust    buildRequest + stringify (typical, 12 tools)", () => JSON.stringify(newG.buildRequest(typical, small)));
  time("old TS  buildRequest + stringify (typical, full palette)", () => JSON.stringify(oldG.buildRequest(typical, palette)));
  time("Rust    buildRequest + stringify (typical, full palette)", () => JSON.stringify(newG.buildRequest(typical, palette)));
  const tiny: ChatMessage[] = [{ role: "user", content: "hi" }];
  time("old TS  tiny request", () => JSON.stringify(oldG.buildRequest(tiny, palette.slice(0, 1))));
  time("Rust    tiny request", () => JSON.stringify(newG.buildRequest(tiny, palette.slice(0, 1))));
  time("core.echo round trip (baseline)", () => coreCall("core.echo", 1));

  const image = "A".repeat(2_000_000); // a 1.5 MB JPEG as base64
  const withImage: ChatMessage[] = [...typical, { role: "user", content: "what's this?", images: [image] }];
  time("old TS  + 2 MB image", () => JSON.stringify(oldG.buildRequest(withImage, small)), 100);
  time("Rust    + 2 MB image (bytes spliced, not bridged)", () => JSON.stringify(newG.buildRequest(withImage, small)), 100);
  time("bridging the image instead (core.echo of it)", () => coreCall("core.echo", image), 100);

  const reply = { candidates: [{ content: { parts: [{ text: "Sure. ".repeat(50) }, { functionCall: { name: "reply", args: { text: "x", saysDone: true } } }] }, finishReason: "STOP" }] };
  time("old TS  parseResponse", () => oldG.parseResponse(reply));
  time("Rust    parseResponse", () => newG.parseResponse(reply));
});
