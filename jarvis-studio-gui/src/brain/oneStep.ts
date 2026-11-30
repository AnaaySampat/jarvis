/* When one verified action may be the whole answer (loop.ts ends the turn on its receipt,
 * with no second model round and no completion review). Only when the user's own words
 * name what was done: "please turn do not disturb off again" once made the model switch
 * the flashlight off, and only the review caught it (live 2026-11-29). Anything vaguer
 * ("turn it off") keeps the review. */

/** device_control actions → the words that name them. */
const DEVICE: Array<[RegExp, RegExp]> = [
  [/^flashlight_/, /\b(flash ?light|torch)\b/],
  [/^dnd_/, /\b(do not disturb|dnd)\b/],
  [/^ringer_/, /\b(ringer|ringing|ring|vibrate|vibration|silent)\b/],
  [
    /^(media_|volume_|mute$)/,
    /\b(music|song|track|play|pause|resume|skip|next|previous|volume|louder|quieter|mute)\b/,
  ],
  [/^brightness$/, /\b(brightness|brighter|dimmer|dim)\b/],
  [/^auto_rotate_/, /\b(rotate|rotation|auto-rotate)\b/],
  [/^lock_screen$/, /\block\b/],
];

const TOOL: Record<string, RegExp> = {
  set_timer: /\b(timer|countdown)\b/,
  set_alarm: /\b(alarm|wake me)\b/,
  set_reminder: /\bremind/,
  play_media: /\b(play|put on|listen to)\b/,
  navigate_to: /\b(navigate|navigation|directions?|route|take me|drive me|way to)\b/,
};

const CONTACT: Record<string, RegExp> = {
  send_message: /\b(message|text|whatsapp|send|tell|reply|sms)\b/,
  call_contact: /\b(call|ring|dial|phone)\b/,
};

export function namesAction(request: string, tool: string, args: Record<string, unknown>): boolean {
  const said = ` ${request.toLowerCase()} `;
  if (tool === "device_control") {
    const action = String(args.action ?? "");
    const words = DEVICE.find(([a]) => a.test(action))?.[1];
    if (!words?.test(said)) return false;
    // A switch must also be asked the same way round: "torch off" for flashlight_off.
    const way = action.match(/_(on|off)$/)?.[1];
    return !way || new RegExp(`\\b${way}\\b`).test(said);
  }
  if (CONTACT[tool]) {
    const who = String(args.to ?? "")
      .toLowerCase()
      .trim();
    // Whole words: a contact called "Al" must not match inside "call".
    const words = said.split(/[^\p{L}\p{N}]+/u);
    const named = /\d/.test(who)
      ? said.replace(/\D/g, "").includes(who.replace(/\D/g, ""))
      : who.split(/\s+/).some((part) => part.length > 1 && words.includes(part));
    return Boolean(who) && named && CONTACT[tool].test(said);
  }
  return TOOL[tool]?.test(said) ?? false;
}
