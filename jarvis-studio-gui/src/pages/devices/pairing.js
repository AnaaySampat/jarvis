/* pairing.js — the code the PC shows, read. It carries who the PC is and a claim that expires,
   never the PIN: that is typed from the PC's screen, so a photo of the code pairs nothing. */

/** `{pair}` to finish with the PIN, or `{problem}` in words for the user. */
export function readPairingCode(text, now) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: "That isn’t JARVIS’s code. Use the one its window on the PC shows." };
  }
  const p = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : parsed;
  if (p?.kind !== "aura.pairing")
    return { problem: "That isn’t JARVIS’s code. Use the one its window on the PC shows." };
  const hostId = p.host_id || p.hostId;
  const hostFingerprint = p.host_fingerprint || p.hostFingerprint;
  const hostPublicKey = p.host_public_key || p.hostPublicKey;
  const challengeId = p.challenge_id || p.pairingChallengeId;
  const expiresAt = Number(p.expires_at || p.expiresAt || 0);
  const scopes = Array.isArray(p.scopes) ? p.scopes : [];
  if (
    !p.host ||
    !hostId ||
    !hostFingerprint ||
    !hostPublicKey ||
    !challengeId ||
    !Number.isSafeInteger(expiresAt) ||
    !scopes.includes("tasks")
  )
    return { problem: "Something is missing from that code. Make a new one on the PC." };
  if (expiresAt * 1000 <= now)
    return { problem: "That code has run out. Make a new one on the PC." };
  return {
    pair: {
      host: String(p.host),
      altHost: p.altHost ? String(p.altHost) : "",
      port: p.port ? String(p.port) : "8765",
      secure: Boolean(p.secure),
      hostId: String(hostId),
      hostFingerprint: String(hostFingerprint),
      hostPublicKey: String(hostPublicKey),
      pairingChallengeId: String(challengeId),
      deviceName: "Aura Android",
    },
  };
}
