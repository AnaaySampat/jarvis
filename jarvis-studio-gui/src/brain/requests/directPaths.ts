/**
 * Requests that run without a model turn (ARCHITECTURE §3 "Direct paths"): complete
 * direct commands, plain notification reads, local weather and image creation. Each still
 * goes through validation, the single dispatcher and the journal (`standalone`), and is
 * saved to the history like any turn.
 */

import type { BrainConfig } from "../config";
import type { ToolCall } from "../types";
import { toolPalette, toSpec } from "../tools/registry";
import type { DispatchDeps } from "../tools/dispatch";
import { validateToolCall } from "../tools/validation";
import {
  isComplexTask,
  isDirectNotificationRequest,
  isDirectWeatherRequest,
  isImageGenerationRequest,
} from "../modelPolicy";
import { traceOf } from "../conversation";
import type { ChatRequestContext } from "../index";
import { rememberTurn } from "./history";
import { standalone } from "./standalone";
import type { BrainContext, TurnOutput } from "./context";

/** A matched direct command (directCommands.ts), run if the palette allows it. Undefined
 *  means it didn't validate and the request goes on to a model turn. */
export async function directCommandTurn(
  ctx: BrainContext,
  direct: ToolCall,
  config: BrainConfig,
  deps: DispatchDeps,
  text: string,
  display: string | undefined,
  request: ChatRequestContext | undefined,
): Promise<TurnOutput | undefined> {
  const available = toolPalette(config, { availability: await ctx.platform.toolAvailability?.() });
  if (!validateToolCall(direct, available)) {
    const result = await standalone(ctx, toSpec(direct.name, direct.args), deps, text, direct.name);
    await rememberTurn(ctx, { role: "user", content: text, display }, request);
    result.call = { name: direct.name, args: direct.args ?? {} };
    await rememberTurn(
      ctx,
      { role: "assistant", content: result.summary, trace: traceOf([result]) },
      request,
    );
    return { reply: result.summary, toolResults: [result], status: result.result?.status };
  }
  return undefined;
}

/** A plain notification read or local weather, answered by its tool alone; undefined for
 *  anything else. Neither asks a model, so it runs with no AI key set up too. */
export function directReadTurn(
  ctx: BrainContext,
  deps: DispatchDeps,
  text: string,
  display: string | undefined,
  request: ChatRequestContext | undefined,
): Promise<TurnOutput> | undefined {
  // A plain notification read uses the existing permission-checked reader and
  // its code-redacted display text. A fallback model had twice answered without
  // calling it, ending in a false action-claim warning despite valid access.
  if (isDirectNotificationRequest(text))
    return notificationsTurn(ctx, deps, text, display, request);

  // Local weather is already phrased by the verified HTTP tool. Asking a model
  // to restate it and another to review that wording delayed chat by 30s after
  // the action log had the answer. Keep the same dispatcher/journal/memory path.
  if (isDirectWeatherRequest(text)) return weatherTurn(ctx, deps, text, display, request);
  return undefined;
}

/** A picture request, answered by the image model alone; undefined for anything else. */
export function directImageTurn(
  ctx: BrainContext,
  deps: DispatchDeps,
  text: string,
  display: string | undefined,
  request: ChatRequestContext | undefined,
): Promise<TurnOutput> | undefined {
  // Image creation never needs a text model to deliberate about a tool call.
  // Route it directly to the image-only path, which also ensures an image
  // request cannot accidentally consume a dumb/smart/very-smart chat route.
  if (isImageGenerationRequest(text) && !isComplexTask(text))
    return imageTurn(ctx, deps, text, display, request);
  return undefined;
}

async function notificationsTurn(
  ctx: BrainContext,
  deps: DispatchDeps,
  text: string,
  display: string | undefined,
  request: ChatRequestContext | undefined,
): Promise<TurnOutput> {
  const notices = await standalone(ctx, { type: "notifications" }, deps, text);
  await rememberTurn(ctx, { role: "user", content: text, display }, request);
  notices.call = { name: "read_notifications", args: {} };
  await rememberTurn(
    ctx,
    { role: "assistant", content: notices.summary, trace: traceOf([notices]) },
    request,
  );
  return { reply: notices.summary, toolResults: [notices], status: notices.result?.status };
}

async function weatherTurn(
  ctx: BrainContext,
  deps: DispatchDeps,
  text: string,
  display: string | undefined,
  request: ChatRequestContext | undefined,
): Promise<TurnOutput> {
  const weather = await standalone(ctx, { type: "weather" }, deps, text);
  await rememberTurn(ctx, { role: "user", content: text, display }, request);
  weather.call = { name: "get_weather", args: {} };
  await rememberTurn(
    ctx,
    { role: "assistant", content: weather.summary, trace: traceOf([weather]) },
    request,
  );
  return { reply: weather.summary, toolResults: [weather], status: weather.result?.status };
}

async function imageTurn(
  ctx: BrainContext,
  deps: DispatchDeps,
  text: string,
  display: string | undefined,
  request: ChatRequestContext | undefined,
): Promise<TurnOutput> {
  const image = await standalone(ctx, { type: "generate_image", prompt: text }, deps);
  await rememberTurn(ctx, { role: "user", content: text, display }, request);
  await rememberTurn(ctx, { role: "assistant", content: image.summary }, request);
  return { reply: image.summary, toolResults: [image], status: image.result?.status };
}
