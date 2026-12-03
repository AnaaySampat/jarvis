/**
 * One request, start to finish: a direct path when one fits, otherwise the request context
 * (turnContext.ts) and one model turn (loop.ts `runTurn`), then the turn saved to history.
 */

import { configReady } from "../config";
import { runTurn } from "../loop";
import { directCommand } from "../directCommands";
import { traceOf } from "../conversation";
import type { ChatRequestContext } from "../index";
import { makeDeps } from "./deps";
import { rememberTurn } from "./history";
import { directCommandTurn, directImageTurn, directReadTurn } from "./directPaths";
import { buildTurnRequest } from "./turnContext";
import type { BrainContext, TurnOutput, TurnScope } from "./context";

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
  const attached = Boolean(images?.length || file);
  const direct = !scope && !attached ? directCommand(text, { tv: deps.tv != null }) : undefined;
  if (direct) {
    const done = await directCommandTurn(ctx, direct, config, deps, text, display, request);
    if (done) return done;
  }

  // Local weather and a notification read need no model, so they don't wait on a key.
  const read = !scope && !attached ? directReadTurn(ctx, deps, text, display, request) : undefined;
  if (read) return await read;

  if (!configReady(config)) {
    if (scope?.resumeRun) {
      scope.resumeRun.state = "suspended";
      scope.resumeRun.reason = "Set up an AI provider before continuing.";
      journal.save(scope.resumeRun);
    }
    return {
      reply:
        "Set up an AI provider in Settings → API Keys, then resend your request. You can read text and follow steps without a key.",
      toolResults: [],
    };
  }

  const image =
    !scope && !attached ? directImageTurn(ctx, deps, text, display, request) : undefined;
  if (image) return await image;

  const { messages, tools, fullTools } = await buildTurnRequest(
    ctx,
    config,
    deps,
    text,
    images,
    scope,
    request,
    includeConversation,
  );

  const { reply, toolResults, status } = await runTurn(
    messages,
    tools,
    deps,
    opts.onFallback,
    fullTools,
  );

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
        ? `${text} [file attached: ${file.name}]`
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
