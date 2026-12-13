/**
 * The model routes the phone operator (OperatorCore.kt) calls while JARVIS is open, best
 * first, each resolved to a concrete URL + auth by its provider. Native code only shapes
 * the request body, and holds these in memory only: they carry keys. Work that runs with
 * JARVIS closed uses the keyless model plan instead (modelPlan.ts, MASTERPLAN F1).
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
