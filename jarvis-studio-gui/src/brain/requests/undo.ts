/**
 * "Undo" (MASTERPLAN quick win 9): the latest switch or volume change, with what puts it
 * back. Native reads the state before the change (DirectActions.restoring); the result
 * carries it as a call (`data.undo`, platform `undoCall`), and every dispatch through a
 * brain's deps leaves the latest here. "Undo", "put it back"… (core `language.is_undo`)
 * then runs that call as a direct command, through the one dispatcher. Its own result
 * carries the way back again, so a second "undo" redoes.
 */

import type { ToolCall, ToolResult } from "../types";
import type { BrainContext } from "./context";

/** How long a change stays undoable. Later, the phone has likely changed by other hands. */
export const UNDO_WINDOW_MS = 15 * 60_000;

/** A brain's latest undoable change, if any. */
export interface UndoSlot {
  last?: { call: ToolCall; at: number };
}

/** Keep `result`'s way back when it has one (a switch or volume change that worked). */
export function noteUndo(slot: UndoSlot | undefined, result: ToolResult, now = Date.now()): void {
  const call = (result?.data as { undo?: ToolCall } | undefined)?.undo;
  if (slot && result.ok && call && typeof call.name === "string") slot.last = { call, at: now };
}

/** The call that puts back the latest change, while it is recent. */
export function undoFor(ctx: Pick<BrainContext, "undo">, now = Date.now()): ToolCall | undefined {
  const last = ctx.undo.last;
  return last && now - last.at <= UNDO_WINDOW_MS ? last.call : undefined;
}
