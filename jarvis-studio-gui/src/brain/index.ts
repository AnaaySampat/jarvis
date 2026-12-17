/**
 * JARVIS brain — public entry point for the React HUD (Android edition).
 *
 * The HUD imports `createBrain` and calls `brain.ask(text)` (or, in Phase 1, wires
 * `brain.listen()` → STT → `ask` → TTS). This replaces the WebSocket the Windows
 * HUD uses to talk to the Python backend — on Android the brain is in-process.
 *
 * Orchestration ported from `reference/python-backend-spec/main.py`: assemble the
 * conversation (system prompt + memory + history + the new turn), pick the provider
 * for the tier, advertise the tier-tailored tool palette, run one turn, persist it.
 *
 * The parts live in `requests/`: context (the brain's stores, recovery notices), deps
 * (the dispatcher's deps, consultations), standalone (one action without a model),
 * directPaths (direct commands and reads), turnContext + systemPrompt (what a model
 * turn is sent), turn (one request start to finish, saved via history) and entryPoints
 * (ask, askFromPc, askFromWhatsApp, askFromTelegram, resumeWorkflow).
 */

import type { BrainConfig } from "./config";
import type { DispatchDeps } from "./tools/dispatch";
import type { MemoryStore } from "./memory/store";
import type { Platform } from "./platform";
import type { AgentId } from "./agents";
import type { ToolResult } from "./types";
import type { RecoveryReport } from "./recovery";
import type { ActionSpec } from "./types";
import type { AttachedFile } from "./attachments";
import { openBrain, type BrainContext } from "./requests/context";
import { makeDeps } from "./requests/deps";
import { standalone } from "./requests/standalone";
import { alongsideCalls, turn, turnAlongside } from "./requests/turn";
import {
  askAgent,
  askFromPc,
  askFromTelegram,
  askFromWhatsApp,
  resumeWorkflow,
} from "./requests/entryPoints";

export { buildSystemPrompt } from "./requests/systemPrompt";

export interface Brain {
  /** `display` is the chat's text for the turn when it differs (see ChatMessage);
   *  `images` are base64 JPEGs the user attached, for the model to look at. */
  ask(
    text: string,
    display?: string,
    images?: string[],
    agent?: AgentId,
    request?: ChatRequestContext,
  ): Promise<string>;
  /** Whether a request may run while another turn is still working: a direct command, or
   *  a chain of them, that leaves the screen alone (torch, volume, Do Not Disturb…:
   *  directCommands.ts `busySafe`). Nothing is run. */
  runsAlongside(text: string): boolean;
  /** Runs such a request: its reply, or undefined (nothing ran) when it isn't one after
   *  all or a step isn't available. */
  askAlongside(text: string, request?: ChatRequestContext): Promise<string | undefined>;
  /** A command the paired PC sent (desktop phone_link.py): a turn limited to
   *  FROM_PC_TOOLS. `ok` requires executed tools and verified task completion —
   *  never just the reply's words. */
  askFromPc(text: string, request?: ChatRequestContext): Promise<{ reply: string; ok: boolean }>;
  /** A WhatsApp command from a listed contact, answered on the phone (WhatsAppInbox):
   *  a turn limited to FROM_WHATSAPP_TOOLS. */
  askFromWhatsApp(
    text: string,
    sender: string,
    request?: ChatRequestContext,
  ): Promise<{ reply: string; ok: boolean }>;
  /** A message to JARVIS's Telegram bot from an allowed account (TelegramBot.kt): a
   *  turn limited to FROM_TELEGRAM_TOOLS. */
  askFromTelegram(
    text: string,
    sender: string,
    request?: ChatRequestContext,
  ): Promise<{ reply: string; ok: boolean }>;
  checkWorkflow(id: string): Promise<RecoveryReport>;
  resumeWorkflow(id: string, token: string, request?: ChatRequestContext): Promise<string>;
  executeAction(spec: ActionSpec, request?: ChatRequestContext): Promise<ToolResult>;
  get config(): BrainConfig;
}

export interface ChatRequestContext {
  userId: string;
  replyId: string;
  parentId?: string;
  onToolActivity?: DispatchDeps["onToolActivity"];
  onDispatched?: DispatchDeps["onDispatched"];
  /** Said aloud (mic, wake word, assistant sheet): the reply is heard, so it stays short. */
  spoken?: boolean;
  /** The user is driving (hands-free with earbuds, a car's audio: handsFree.ts): the reply
   *  is short and asks for nothing on screen. */
  driving?: boolean;
  /** A file the user attached (attachments.ts): read beside the request, never as it. */
  file?: AttachedFile;
  /** This request runs the user's saved routine of this name: its text is the routine's
   *  steps, not the user's words (standing reminders, the memory digest). */
  routine?: string;
  /** A phrasing this request's answer taught, not yet run directly (learnedPhrasings.ts):
   *  the chat offers to remember it. `does` is its command in words. */
  onPhrasing?: (p: {
    phrase: string;
    name: string;
    args: Record<string, unknown>;
    said: string;
    does: string;
  }) => void;
  /** STOP for this request alone: aborts its model calls, and the turn runs nothing new
   *  once it fires. Per request, so a later turn clearing the shared phone-STOP flag can
   *  never revive a stopped one. */
  signal?: AbortSignal;
}

export interface BrainOptions {
  getConfig?: () => BrainConfig;
  platform?: Platform;
  memory?: MemoryStore;
  remote?: DispatchDeps["remote"];
  tv?: DispatchDeps["tv"];
  castTv?: DispatchDeps["castTv"];
  mcp?: DispatchDeps["mcp"];
  onAgentEvent?: DispatchDeps["onAgentEvent"];
  onUiCommand?: DispatchDeps["onUiCommand"];
  onFallback?: DispatchDeps["onFallback"];
  shouldStopPhoneTask?: DispatchDeps["shouldStopPhoneTask"];
  authorizePhoneAction?: DispatchDeps["authorizePhoneAction"];
  askPhoneChoice?: DispatchDeps["askPhoneChoice"];
  /** Fires after every action the brain dispatches — the HUD uses it to log the
   *  activity and re-render anything the action changed. */
  onDispatched?: DispatchDeps["onDispatched"];
  onToolActivity?: DispatchDeps["onToolActivity"];
}

/**
 * Build a ready-to-use brain. Defaults to all-stub platform + in-memory store so it
 * runs in a plain browser during development; Phase 1 injects the real ones.
 */
export function createBrain(opts: BrainOptions = {}): Brain {
  // One context per brain; its `turn` is bound to it so a consultation can run one.
  const ctx: BrainContext = {
    ...openBrain(opts),
    turn: (text, display, images, scope, request) =>
      turn(ctx, text, display, images, scope, request),
  };

  return {
    checkWorkflow: (id) => ctx.recovery.check(id),
    executeAction: (spec, request) =>
      standalone(ctx, spec, makeDeps(ctx, ctx.getConfig(), undefined, request)),
    resumeWorkflow: (id, token, request) => resumeWorkflow(ctx, id, token, request),
    ask: (text, display, images, agent, trace) =>
      askAgent(ctx, text, display, images, agent, trace),
    runsAlongside: (text) => alongsideCalls(ctx, text) !== undefined,
    askAlongside: async (text, request) => (await turnAlongside(ctx, text, request))?.reply,
    askFromPc: (text, request) => askFromPc(ctx, text, request),
    askFromWhatsApp: (text, sender, request) => askFromWhatsApp(ctx, text, sender, request),
    askFromTelegram: (text, sender, request) => askFromTelegram(ctx, text, sender, request),
    get config() {
      return ctx.getConfig();
    },
  };
}
