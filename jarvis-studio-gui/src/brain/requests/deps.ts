/**
 * The dispatcher's deps for one request: the brain's stores and callbacks, the turn's
 * scope, the chat request's observers, and `consult_agent` (an information-only helper
 * turn, at most two per request).
 */

import type { BrainConfig } from "../config";
import type { DispatchDeps } from "../tools/dispatch";
import { agentById, agentMessage, routeFor } from "../agents";
import { reviewCompletion } from "../completion";
import type { ChatRequestContext } from "../index";
import type { BrainContext, TurnScope } from "./context";
import { noteUndo } from "./undo";

export function makeDeps(
  ctx: BrainContext,
  config: BrainConfig,
  scope?: TurnScope,
  request?: ChatRequestContext,
): DispatchDeps {
  const { opts, journal, platform, memory } = ctx;
  let consultations = 0;
  return {
    maxToolRounds: scope?.maxToolRounds,
    resumeRun: scope?.resumeRun,
    verifyCompletion: (task, results, answer, observer) =>
      reviewCompletion(task, results, config, answer, observer, request?.signal),
    journal,
    informationOnly: scope?.informationOnly,
    consultAgent:
      !scope?.informationOnly && !scope?.onlyTools
        ? async (id, question, parent) => {
            if (
              ++consultations > 2 ||
              !["research", "files", "scheduling", "content"].includes(id) ||
              !question.trim()
            ) {
              return {
                ok: false,
                error: "blocked",
                summary: "No further information-only consultation is available.",
              };
            }
            const helper = agentById(id);
            const helperScope = routeFor(helper.id, "none");
            const say = (kind: "ask" | "answer", text: string) =>
              opts.onAgentEvent?.({
                event: "agent_message",
                data: {
                  ...agentMessage(
                    kind === "ask" ? "phone" : helper.id,
                    kind === "ask" ? helper.id : "phone",
                    kind,
                    text,
                  ),
                },
              });
            say("ask", question);
            const output = await ctx.turn(
              question,
              undefined,
              undefined,
              {
                ...(helperScope && !("pc" in helperScope) ? helperScope : {}),
                groups: helper.groups,
                context: `${helper.brief}\nINFORMATION-ONLY CONSULTATION: answer the question or draft text. Do not save, send, publish, schedule or change anything.`,
                informationOnly: true,
                consultation: true,
              },
              {
                ...(request ?? { userId: "", replyId: "", onToolActivity: opts.onToolActivity }),
                parentId: parent?.id ?? request?.parentId,
              },
            );
            say("answer", output.reply);
            const ok =
              output.status === "succeeded" &&
              (helper.id === "content"
                ? !!output.reply.trim()
                : output.toolResults.length > 0 && output.toolResults.every((r) => r.ok));
            return {
              ok,
              summary: output.reply,
              data: {
                findings: [
                  output.reply,
                  ...output.toolResults.flatMap((r) => r.result?.findings ?? []),
                ],
              },
            };
          }
        : undefined,
    platform,
    memory,
    config,
    location: ctx.location(config.pinnedLocation),
    remote: opts.remote ?? null,
    tv: opts.tv ?? null,
    castTv: opts.castTv ?? null,
    mcp: opts.mcp ?? null,
    onAgentEvent: opts.onAgentEvent,
    onUiCommand: opts.onUiCommand,
    onFallback: opts.onFallback,
    // This request's STOP, or the global one (overlay, Today ▸ Stop everything).
    shouldStopPhoneTask: () =>
      request?.signal?.aborted === true || opts.shouldStopPhoneTask?.() === true,
    ...(request?.signal ? { signal: request.signal } : {}),
    authorizePhoneAction: opts.authorizePhoneAction,
    askPhoneChoice: opts.askPhoneChoice,
    onDispatched: (spec, result) => {
      noteUndo(ctx.undo, result);
      try {
        opts.onDispatched?.(spec, result);
      } catch {
        /* Observer only. */
      }
      try {
        request?.onDispatched?.(spec, result);
      } catch {
        /* Observer only. */
      }
    },
    onToolActivity: (event) =>
      (request?.onToolActivity ?? opts.onToolActivity)?.({
        ...event,
        ...(request?.parentId && !event.parentId ? { parentId: request.parentId } : {}),
      }),
    getToolAvailability: platform.toolAvailability?.bind(platform),
    ...(scope?.onlyTools ? { onlyTools: scope.onlyTools } : {}),
  };
}
