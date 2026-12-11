/**
 * The model routes native code may call itself — the phone operator (OperatorCore.kt)
 * and the overnight memory digest (OvernightDigest.kt) — best first, each resolved to a
 * concrete URL + auth by its provider. Native code only shapes the request body, and
 * holds these in memory only: they carry keys.
 */

import type { BrainConfig } from "../config";
import { usableRoutes } from "../routes";
import { providerFor } from "../providers";
import type { NativeRoute } from "./controller";

/** Same ladder as a chat turn, in the "dumb" class under Auto: one small JSON reply
 *  (an operator step, a digest's facts) is mechanical work. */
export async function nativeRoutes(cfg: BrainConfig): Promise<NativeRoute[]> {
  const out: NativeRoute[] = [];
  for (const r of usableRoutes(cfg, "dumb", false)) {
    try {
      const w = await providerFor(cfg, r.provider).wire(r);
      out.push({ provider: r.provider, keyIndex: r.keyIndex, ...w });
    } catch {
      // A missing key or a failed Vertex token just drops this route.
    }
  }
  return out;
}
