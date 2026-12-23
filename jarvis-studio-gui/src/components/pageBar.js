// pageBar.js — what the bar at the bottom of every phone page does: ask and talk both lead
// back to the home, where the answer is. `say(text)` puts words in its bar, to send or change
// first. App provides it; without one there is no bar.
import { createContext } from "react";

/** @type {import("react").Context<{ask: () => void, listen: () => void, say: (text: string) => void} | null>} */
export const PageBarContext = createContext(null);
