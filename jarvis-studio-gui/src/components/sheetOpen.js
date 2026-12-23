/* How many sheets (Sheet.jsx) are open: the home under them stops drawing. */
import { useSyncExternalStore } from "react";

let open = 0;
const watchers = new Set();

export function countSheet(by) {
  open += by;
  watchers.forEach((tell) => tell());
}
const watch = (tell) => {
  watchers.add(tell);
  return () => watchers.delete(tell);
};
const anyOpen = () => open > 0;

export const useSheetOpen = () => useSyncExternalStore(watch, anyOpen, anyOpen);
