/** Trigger phrases as they are typed: one line, a comma between them. */
export const splitTriggers = (text) =>
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
