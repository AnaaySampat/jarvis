/* When one verified action may be the whole answer (loop.ts ends the turn on its receipt,
 * with no second model round and no completion review). Only when the user's own words
 * name what was done: "please turn do not disturb off again" once made the model switch
 * the flashlight off, and only the review caught it (live 2026-11-29). Anything vaguer
 * ("turn it off") keeps the review.
 *
 * The logic is Rust: `core/src/language/one_step.rs`. This module is its typed face. */

import { coreCall } from "./core";

/** Does the user's own `request` name the one action (`tool` with `args`) the model chose, and
 *  ask for nothing besides it ("torch on and volume up" asks for more)? */
export function namesAction(request: string, tool: string, args: Record<string, unknown>): boolean {
  return coreCall("language.names_action", request, tool, args);
}
