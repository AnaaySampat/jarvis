/**
 * The brain's ways in besides `executeAction` and `checkWorkflow`: a chat request (with
 * its picked or mentioned agent), a command from the paired PC, WhatsApp or Telegram, and a
 * checked continuation of saved work.
 */

import { configReady } from "../config";
import { StoppedError } from "../errorClass";
import {
  FROM_PC_TOOLS,
  FROM_TELEGRAM_TOOLS,
  FROM_WHATSAPP_TOOLS,
  toolPalette,
} from "../tools/registry";
import { type AgentId, mention, pcState, routeFor } from "../agents";
import { continuationTools } from "../recovery";
import type { ChatRequestContext } from "../index";
import { makeDeps } from "./deps";
import { rememberTurn } from "./history";
import { standalone } from "./standalone";
import type { BrainContext } from "./context";
import { hasTv } from "../remote/cast";

const fromWhatsAppContext = (sender: string) =>
  `THIS REQUEST CAME ON WHATSAPP\nFrom "${sender.slice(0, 60)}", a contact the user allowed to command JARVIS; your reply goes back to that chat. It may be the user on another number, or someone they trust. Answer briefly, as a text message. You can set alarms, timers and reminders, flip the phone's switches, play music and look things up; nothing else is available here (no messages, calls or reading the phone), so say so in one sentence if it needs more.`;

const fromTelegramContext = (sender: string) =>
  `THIS REQUEST CAME ON TELEGRAM\nFrom "${sender.slice(0, 60)}", a Telegram account the user allowed to command JARVIS through its bot; your reply goes back to that chat. It may be the user, or someone they trust. Answer briefly, as a text message. You can set alarms, timers and reminders, flip the phone's switches, play music and look things up; nothing else is available here (no messages, calls or reading the phone), so say so in one sentence if it needs more.`;

const FROM_PC_CONTEXT =
  "THIS REQUEST CAME FROM THE USER'S PC\nThe paired PC sent it — said there, or sent to the PC on WhatsApp — so nobody may be looking at the phone. Do exactly what it asks with the tools you have (alarms, timers, reminders, the phone's switches, volume and music). Nothing else is available here: if it needs more, say so in one sentence. Reply in one or two short sentences saying what actually happened.";

// "@files …" in the words beats the row's pick; the chat keeps showing what was typed.
export async function askAgent(
  ctx: BrainContext,
  text: string,
  display?: string,
  images?: string[],
  agent?: AgentId,
  trace?: ChatRequestContext,
): Promise<string> {
  const { opts, getConfig } = ctx;
  const named = mention(text);
  const request = named.agent ? named.rest : text;
  const shown = display ?? (named.agent ? text : undefined);
  // A PC agent hands over only while the PC is connected; otherwise it's a phone turn.
  const route = routeFor(named.agent || agent || "auto", pcState(opts.remote));
  if (route && "pc" in route) {
    // The whole request goes to that agent on the PC, through dispatch like any
    // pc_task (remote.runTask asks for the fingerprint first).
    const result = await standalone(
      ctx,
      { type: "pc_task", goal: request, kind: route.pc, picked: true },
      makeDeps(ctx, getConfig(), undefined, trace),
    );
    const reply =
      result.summary?.trim() ||
      (result.ok ? "Done on your PC, sir." : "I couldn't finish that on your PC, sir.");
    await rememberTurn(ctx, { role: "user", content: request, display: shown }, trace);
    await rememberTurn(ctx, { role: "assistant", content: reply }, trace);
    return reply;
  }
  return (
    await ctx.turn(
      request,
      shown,
      images,
      route ? { ...route, includeConversation: true } : undefined,
      trace,
    )
  ).reply;
}

export async function askFromPc(
  ctx: BrainContext,
  text: string,
  request?: ChatRequestContext,
): Promise<{ reply: string; ok: boolean }> {
  const { reply, toolResults, status } = await ctx.turn(
    text,
    `💻 From your PC: ${text}`,
    undefined,
    {
      external: true,
      onlyTools: FROM_PC_TOOLS,
      context: FROM_PC_CONTEXT,
    },
    request,
  );
  return { reply, ok: status === "succeeded" && toolResults.length > 0 };
}

export async function askFromWhatsApp(
  ctx: BrainContext,
  text: string,
  sender: string,
  request?: ChatRequestContext,
): Promise<{ reply: string; ok: boolean }> {
  const { reply, toolResults, status } = await ctx.turn(
    text,
    `💬 WhatsApp from ${sender}: ${text}`,
    undefined,
    {
      external: true,
      onlyTools: FROM_WHATSAPP_TOOLS,
      context: fromWhatsAppContext(sender),
    },
    request,
  );
  return { reply, ok: status === "succeeded" && toolResults.length > 0 };
}

export async function askFromTelegram(
  ctx: BrainContext,
  text: string,
  sender: string,
  request?: ChatRequestContext,
): Promise<{ reply: string; ok: boolean }> {
  const { reply, toolResults, status } = await ctx.turn(
    text,
    `✈️ Telegram from ${sender}: ${text}`,
    undefined,
    {
      external: true,
      onlyTools: FROM_TELEGRAM_TOOLS,
      context: fromTelegramContext(sender),
    },
    request,
  );
  return { reply, ok: status === "succeeded" && toolResults.length > 0 };
}

export async function resumeWorkflow(
  ctx: BrainContext,
  id: string,
  token: string,
  request?: ChatRequestContext,
): Promise<string> {
  const { opts, getConfig, journal, recovery } = ctx;
  if (!configReady(getConfig()))
    throw new StoppedError("no_provider", "Set up an AI provider before continuing.");
  const run = recovery.claim(id, token);
  try {
    // Keep completed effects out of a continuation, including broad operators
    // that could repeat them under a different tool name or rewritten goal.
    const allowed = continuationTools(
      run,
      toolPalette(getConfig(), {
        pcPaired: !!opts.remote,
        pcOnline: pcState(opts.remote) === "online",
        pcTools: opts.remote?.tools?.available() ?? [],
        tvPaired: hasTv(opts),
        mcpServers: opts.mcp?.palette() ?? [],
      }).map((tool) => tool.name),
    );
    return (
      await ctx.turn(
        run.objective,
        undefined,
        undefined,
        {
          context: "Continue the checked saved task. Keep its original tool limits.",
          onlyTools: new Set(allowed),
          informationOnly: run.scope!.informationOnly,
          resumeRun: run,
        },
        request,
      )
    ).reply;
  } finally {
    if (run.state === "running") {
      run.state = "suspended";
      run.reason = "Continuation interrupted. Check its saved outcomes before retrying.";
      journal.save(run);
    }
  }
}
