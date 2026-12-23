/* learnMode.js — what JARVIS does with a finished phone task, as the one choice of Learn.jsx. */

import { atlasEnabled } from "../../brain/memory/atlas";

/** The one choice the two switches make. "" when learning is on but the steps it learns from
 *  aren't kept, which only an older version could leave behind. */
export function learnMode(learning) {
  if (atlasEnabled()) return learning?.enabled ? "repeat" : "";
  return learning?.enabled ? "keep" : "forget";
}
export const LEARN_VALUE = {
  forget: "I forget it",
  keep: "I keep the steps",
  repeat: "I learn it",
  "": "Not learning",
};
