/* Tiny values more than one brain hook needs. */

/** An id unique enough for a warning, a HUD command or a chat bubble. */
export const uid = () => `${Date.now()}_${Math.floor(performance.now() * 1000) % 100000}`;

// How long a command from the PC waits for a turn in progress (the PC gives up at 45 s).
// WhatsApp commands on the phone wait the same.
export const PC_COMMAND_WAIT_MS = 30_000;
