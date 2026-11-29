import { useState } from "react";

/** The introduction, replayed from Appearance. It never opens by itself: a new phone goes
 *  straight to setup, and the tour explained screens nobody could use without a key yet. */
export function useQuickStart() {
  const [open, setOpen] = useState(false);
  return { open, replay: () => setOpen(true), finish: () => setOpen(false) };
}
