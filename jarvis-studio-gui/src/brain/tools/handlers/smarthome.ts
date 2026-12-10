/**
 * Handler for the `smart_home` spec: the LAN controller does the work (resolution,
 * request, read-back); this only hands it the call's arguments. Dispatch is the only
 * caller (CLAUDE.md rule 1).
 */

import { controlSmartHome } from "../../smartHome/controller";
import type { Handler } from "./shared";

export const smartHome: Handler = (spec) =>
  controlSmartHome({
    action: String(spec.do ?? "list"),
    device: String(spec.device ?? ""),
  });
