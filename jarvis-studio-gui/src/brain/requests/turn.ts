/**
 * One request, start to finish: a direct path when one fits, otherwise the request context
 * (turnContext.ts) and one model turn (loop.ts `runTurn`), then the turn saved to history.
 */

import { configReady } from "../config";
import { runTurn } from "../loop";
import { busySafe, directChain, directCommand, directStep, isUndo } from "../directCommands";
import { CONFIRMATIONS, confirmedPhrasings, learnFrom } from "../learnedPhrasings";
import { conversationObjective, traceOf } from "../conversation";
import type { ChatRequestContext } from "../index";
import type { ToolCall } from "../types";
import { makeDeps } from "./deps";
import { undoFor } from "./undo";
import { rememberTurn } from "./history";
import {
  atlasTurn,
  directChainTurn,
  directCommandTurn,
  directImageTurn,
  directReadTurn,
} from "./directPaths";
import { atlasSkillFor, learnFromTurn } from "../memory/atlasSkills";
import { atlasEnabled } from "../memory/atlas";
import { buildTurnRequest } from "./turnContext";
import { recordIntent } from "../intentLog";
import { taskModelClass } from "../modelPolicy";
import type { BrainContext, TurnOutput, TurnScope } from "./context";
import { hasTv } from "../remote/cast";

export async function turn(
  ctx: BrainContext,
  text: string,
  display?: string,
  images?: string[],
  scope?: TurnScope,
  request?: ChatRequestContext,
): Promise<TurnOutput> {
  const { getConfig, journal, opts } = ctx;
  const config = getConfig();
  const deps = makeDeps(ctx, config, scope, request);
  const includeConversation = !scope || scope.includeConversation === true;

  const file = request?.file;
  // With a photo or a file attached the request is about that, never an instant command.
  // What was on screen (assistScreen.ts) rides along with every request from the assistant
  // sheet, so "torch on" said there stays one: it only stops a phrasing being learned.
  const attached = Boolean(images?.length || (file && file.kind !== "screen"));
  const instant = !scope && !attached;
  const tv = hasTv(deps);
  // Phrasings learned from the model's own answers (learnedPhrasings.ts): only the user's
  // own requests on the phone use them, and teach them.
  const learned = instant ? confirmedPhrasings() : [];
  // "Undo", "put it back": the latest switch or volume change, put back (undo.ts). With
  // nothing recent to put back, the request goes on like any other.
  const undo = instant && isUndo(text) ? undoFor(ctx) : undefined;
  if (undo) {
    const done = await directCommandTurn(ctx, undo, config, deps, text, display, request);
    if (done) return done;
  }
  const direct = instant ? directCommand(text, { tv, learned }) : undefined;
  if (direct) {
    const done = await directCommandTurn(ctx, direct, config, deps, text, display, request);
    if (done) return done;
  }
  // Only direct commands, joined ("turn on the torch and set volume to 40"): each in turn.
  const chain = instant && !direct ? directChain(text, { tv, learned }) : undefined;
  if (chain) {
    const done = await directChainTurn(ctx, chain, config, deps, text, display, request);
    if (done) return done;
  }

  // App Atlas (behind its switch): a request in the shape of a learned phone skill runs
  // it straight away; when it can't, the request goes on to the model and the operator.
  const skill = instant && !direct && !chain ? atlasSkillFor(text) : undefined;
  if (skill) {
    const done = await atlasTurn(ctx, skill, config, deps, text, display, request);
    if (done) return done;
  }

  // Local weather and a notification read need no model, so they don't wait on a key.
  const read = instant ? directReadTurn(ctx, deps, text, display, request) : undefined;
  if (read) return await read;

  if (!configReady(config)) {
    if (scope?.resumeRun) {
      scope.resumeRun.state = "suspended";
      scope.resumeRun.reason = "Set up an AI provider before continuing.";
      journal.save(scope.resumeRun);
    }
    return {
      reply:
        "Set up an AI provider in Settings ▸ Models and keys, then resend your request. You can read text and follow steps without a key.",
      toolResults: [],
    };
  }

  const image = instant ? directImageTurn(ctx, deps, text, display, request) : undefined;
  if (image) return await image;

  const { messages, tools, fullTools, cued, recent } = await buildTurnRequest(
    ctx,
    config,
    deps,
    text,
    images,
    scope,
    request,
    includeConversation,
  );

  const { reply, toolResults, status, intent } = await runTurn(
    messages,
    tools,
    deps,
    opts.onFallback,
    fullTools,
  );
  // The user's own requests at the phone: the word lists' read beside the model's (F5's
  // logging; it steers nothing). Not a routine's steps, nor a PC, WhatsApp or helper turn.
  if (!scope && !request?.routine) {
    const objective = conversationObjective(messages);
    recordIntent({
      words: objective,
      regexClass: taskModelClass(objective),
      cued,
      recent,
      ...(intent?.class ? { modelClass: intent.class } : {}),
      used: intent?.groups ?? [],
    });
  }
  // App Atlas: a phone task this request ran, passed by the checker, becomes a skill or
  // one more check of the skill already learned for it. Never waited on.
  if (instant && !file && atlasEnabled() && conversationObjective(messages) === text) {
    void learnFromTurn(text, toolResults).catch(() => {});
  }
  // The request itself, not a "Done" that resumed an earlier one: a phrasing to learn?
  if (instant && !file && conversationObjective(messages) === text) {
    const before = messages.filter((m) => m.role === "assistant" && m.content).at(-1);
    const noted = learnFrom(text, toolResults, before?.content ?? "");
    // The first time: offer to remember it rather than wait for a second answer.
    if (noted && noted.seen < CONFIRMATIONS && status !== "failed") {
      const { phrase, name, args, said } = noted;
      try {
        request?.onPhrasing?.({
          phrase,
          name,
          args,
          said,
          does: directStep({ id: "learned", name, args }),
        });
      } catch {
        /* The chat's chip must never fail the turn. */
      }
    }
  }

  // ponytail: the photo itself isn't kept (localStorage would fill in a few photos), so a
  // follow-up works from JARVIS's own description of it. Keep the last one in memory if
  // follow-ups about details turn out to matter.
  if (scope?.consultation) return { reply, toolResults, status };
  const external = scope?.external ? { external: true } : {};
  await rememberTurn(
    ctx,
    {
      role: "user",
      // Only a marker: the file's text isn't the user's words (the nightly digest learns
      // from those) and would be resent with every later request.
      content: file
        ? `${text} [${file.kind === "screen" ? "screen" : "file attached"}: ${file.name}]`
        : images?.length
          ? `${text} [photo attached]`
          : text,
      display,
      ...external,
    },
    request,
  );
  await rememberTurn(
    ctx,
    { role: "assistant", content: reply, trace: traceOf(toolResults), ...external },
    request,
  );
  return { reply, toolResults, status };
}

/**
 * The steps of a request that may run while another turn is still working (useChatTurns'
 * busy path): a direct command, or a chain of them, every one of which `busySafe` allows.
 * Undefined for anything else. The user's own request, so the confirmed phrasings count,
 * as in `turn`; it teaches none.
 */
export function alongsideCalls(ctx: BrainContext, text: string): ToolCall[] | undefined {
  const options = { tv: hasTv(ctx.opts), learned: confirmedPhrasings() };
  const direct = directCommand(text, options);
  if (direct) return busySafe(direct) ? [direct] : undefined;
  const chain = directChain(text, options);
  return chain?.every(busySafe) ? chain : undefined;
}

/** Runs `alongsideCalls`' steps, as `turn` runs a direct command or chain. Undefined, with
 *  nothing run or saved, when there are none or a step doesn't validate. */
export async function turnAlongside(
  ctx: BrainContext,
  text: string,
  request?: ChatRequestContext,
): Promise<TurnOutput | undefined> {
  const calls = alongsideCalls(ctx, text);
  if (!calls) return undefined;
  const config = ctx.getConfig();
  const deps = makeDeps(ctx, config, undefined, request);
  return calls.length === 1
    ? await directCommandTurn(ctx, calls[0], config, deps, text, undefined, request)
    : await directChainTurn(ctx, calls, config, deps, text, undefined, request);
}
