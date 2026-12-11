/**
 * Saving a turn to the chat history (memory/store.ts), under the UI's own message ids
 * when the request came from the chat.
 */

import type { ChatMessage } from "../types";
import type { ChatRequestContext } from "../index";
import type { BrainContext } from "./context";

export async function rememberTurn(
  ctx: BrainContext,
  message: ChatMessage,
  request?: ChatRequestContext,
): Promise<void> {
  const { memory } = ctx;
  if (request && memory.updateChatTurn) {
    // The UI saved exactly what the user entered before execution began.
    if (message.role === "user") return;
    await memory.updateChatTurn({
      ...message,
      uiId: request.replyId,
    });
  } else
    await memory.appendTurn({
      ...message,
      ...(request ? { uiId: message.role === "user" ? request.userId : request.replyId } : {}),
      ...(message.role === "user" && request?.routine ? { routine: request.routine } : {}),
    });
}
