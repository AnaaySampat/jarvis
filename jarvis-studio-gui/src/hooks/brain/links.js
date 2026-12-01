/* Plain helpers shared by the PC and TV links: marking the home network, telling a LAN
 * address from a remote one, and the fingerprint gate in front of PC control. */

import { authenticate, checkStatus } from "@tauri-apps/plugin-biometric";
import { homeNetwork } from "../../brain/platform";

// "When I get home" (ArrivalWatcher.kt): the TV or PC answering on its home address
// means the phone's Wi-Fi is home. Told at most every 10 minutes; idempotent natively.
let homeMarkedAt = 0;
export function markHomeNetwork() {
  if (Date.now() - homeMarkedAt < 10 * 60_000) return;
  homeMarkedAt = Date.now();
  void homeNetwork("mark");
}

// True for a same-LAN address (RFC-1918 private range or loopback). Tailscale's
// 100.64.0.0/10 CGNAT range, public IPs and hostnames all read as "remote" — used to
// pick a lighter WebRTC screen stream off-LAN so it doesn't flicker (see startScreen).
export function isPrivateLanHost(host) {
  const h = (host || "").trim().toLowerCase();
  if (h === "localhost" || h.startsWith("127.")) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false; // hostname / IPv6 / non-dotted → treat as remote
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  return false; // includes 100.64/10 (Tailscale) and all public IPs
}

// ── Fingerprint gate for PC control (security audit — Part A) ──────────────
// Sending a task to the PC or arming direct mouse/keyboard control are the phone's
// most powerful actions, so require the device fingerprint first — a borrowed or
// unlocked phone then still can't drive the PC. Graceful by design: if no
// fingerprint/lock is enrolled, or the plugin isn't present (web/desktop build),
// it returns true rather than locking the user out. A cancelled/failed prompt
// returns false (action denied).
export async function requireBiometric(reason) {
  try {
    // No fingerprint/lock enrolled → graceful bypass (don't lock the user out).
    if (!(await checkStatus())?.isAvailable) return false;
  } catch {
    return false;
  }
  try {
    await authenticate(reason, {
      allowDeviceCredential: true, // fall back to the phone's PIN/pattern
      title: "Verify it's you",
      confirmationRequired: false,
    });
    return true; // resolved = authenticated
  } catch {
    return false; // cancelled or failed → deny the action
  }
}
