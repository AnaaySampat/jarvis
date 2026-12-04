/**
 * Runtime tool availability (platform.toolAvailability): a missing permission or capability,
 * keyed by tool name. The palette (registry.toolPalette) and the dispatcher read the same map,
 * so the model and the HUD's own buttons meet the same gate.
 */
import type { ActionSpec, ToolAvailability } from "../types";
import { activityToolName } from "../toolActivity";
import { TOOLS } from "./registry";

export type AvailabilityMap = Record<string, ToolAvailability>;

/** The tools that need the Android app (`ToolDef.native`): a browser preview has none. */
export const NATIVE_TOOLS: readonly string[] = TOOLS.filter((tool) => tool.native).map(
  (tool) => tool.name,
);

/** Both the model loop and trusted direct actions use the same capability gate. A spec is
 *  looked up under the tool it belongs to (the core's one spec → tool table). */
export function availabilityForSpec(
  spec: ActionSpec,
  availability: AvailabilityMap,
): ToolAvailability | undefined {
  const tool = activityToolName(spec);
  return Object.hasOwn(availability, tool) ? availability[tool] : undefined;
}
