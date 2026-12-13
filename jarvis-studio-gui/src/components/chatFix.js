/* The fix button under a failed request's reply (brain/chatFailure.ts): App provides what
 * each fix does, ResponseRenderer draws the button. A context, so the chat views between
 * them don't each pass it on. */
import { createContext } from "react";

/** `(card) => void`, card being `{ fix, retry? }`; null where nothing can act on it. */
export const ChatFixContext = createContext(null);

/** The button's words for each fix. */
export const FIX_LABELS = {
  keys: "Open API keys",
  routing: "Open Routing & Quota",
  tasks: "Open Tasks",
  retry: "Try again",
};
