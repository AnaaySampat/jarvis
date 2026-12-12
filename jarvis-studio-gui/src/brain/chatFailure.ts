/**
 * What the chat says when a request ends on an error instead of an answer, and the one
 * thing that fixes it: a button for Settings ▸ API Keys, Settings ▸ Routing & Quota, the
 * Tasks sheet, or sending the request again. Never "try again" once a step of the
 * request started, since that could do it twice.
 *
 * The logic is Rust: `core/src/routing/failure.rs`. This module reads the error.
 */

import { coreCall } from "./core";
import { factsOf } from "./errorClass";

export type FailureFix = "keys" | "routing" | "tasks" | "retry";

export interface ChatFailure {
  text: string;
  fix: FailureFix | null;
}

/** `online`: `navigator.onLine`. `acted`: a step of the request started (its reply has a
 *  tool activity row); when unknown, say true. */
export function chatFailure(
  error: unknown,
  { online, acted }: { online: boolean; acted: boolean },
): ChatFailure {
  // By name, not instanceof: a thrown value can come from another module instance.
  const e = error as { name?: unknown; code?: unknown; message?: unknown; lastError?: unknown };
  const kind =
    e?.name === "StoppedError" ? "stopped" : e?.name === "ExhaustedError" ? "exhausted" : "other";
  const last = kind === "exhausted" && e.lastError != null ? factsOf(e.lastError) : null;
  return coreCall("routing.chat_failure", {
    kind,
    code: typeof e?.code === "string" ? e.code : null,
    message: kind === "other" ? "" : String(e?.message ?? ""),
    last,
    online,
    acted,
  });
}
