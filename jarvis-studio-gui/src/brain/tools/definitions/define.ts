/**
 * A tool, defined once (ARCHITECTURE §3): what the model is told (name, description,
 * parameters), how its call lowers to the one ActionSpec the dispatcher runs, and what the
 * palette needs to know (its group, whether it needs the Android app, when it is offered).
 *
 * Not here, on purpose: what the tool DOES is the handler for its spec type
 * (`../dispatch.ts` ROUTES; the HUD's buttons dispatch spec types too), and how its effect
 * is classified (a read or a change, repeatable, parallel) is a decision of the Rust core
 * (`core/src/tools/`). `../registry.test.ts` checks every definition against both.
 *
 * Also the builders: `fn` (a declaration), `str` / `int` / `bool` / `list` (parameter
 * schemas).
 */

import type { ActionSpec, Capabilities, ToolDeclaration, ToolParam } from "../../types";
import type { ToolGroup } from "../registry";
import type { PcTool } from "../../remote/pcTools";
import type { McpPaletteServer } from "../../remote/mcp";

/** A tool call's arguments, as validated against the declaration. */
export type ToolArgs = Record<string, unknown>;

/** What this install can offer, worked out once per palette (registry.toolPalette). */
export interface PaletteFacts {
  /** The credentials present: web search, place lookups. */
  cap: Capabilities;
  /** A Gemini key: the image model. */
  geminiKey: boolean;
  /** A route this turn can take sends pixels to the model. */
  imagesAvailable: boolean;
  /** A Windows PC is paired. */
  pcPaired: boolean;
  /** That PC is connected now, so a task sent to it can run. */
  pcOnline: boolean;
  /** The PC's read-only tools the user turned on and its signed listing gave
   *  (remote/pcTools.ts); empty when off or not fetched. */
  pcTools: readonly PcTool[];
  /** An Android TV is set up. */
  tvPaired: boolean;
  /** The user's MCP servers that are turned on (remote/mcp.ts), with their tools once
   *  listed; empty when none is. */
  mcpServers: readonly McpPaletteServer[];
}

export interface ToolDef {
  name: string;
  /** What the model reads. A function when the wording depends on this install. */
  description: string | ((facts: PaletteFacts) => string);
  params?: Record<string, ToolParam>;
  required?: string[];
  /** The call → the one ActionSpec dispatch runs. Missing arguments get their defaults
   *  here; the spec's shape is hashed into saved workflow journals, so keep it stable. */
  lower: (args: ToolArgs) => ActionSpec;
  /** Advertised only on a turn that loads this group (registry TOOL_GROUPS). Omitted: a
   *  core tool, on every turn. */
  group?: ToolGroup;
  /** Needs the Android app (the Kotlin plugin): a browser preview marks it unavailable. */
  native?: true;
  /** Offered only when this holds (a paired PC, a key...). Omitted: always. */
  offered?: (facts: PaletteFacts) => boolean;
}

/** The declaration a provider is sent: a fresh object each call, nothing shared with the
 *  definition, so a caller can't change the next turn's palette. */
export function declare(tool: ToolDef, facts: PaletteFacts): ToolDeclaration {
  const description =
    typeof tool.description === "function" ? tool.description(facts) : tool.description;
  return fn(
    tool.name,
    description,
    tool.params && structuredClone(tool.params),
    tool.required && [...tool.required],
  );
}

export const fn = (
  name: string,
  description: string,
  properties?: Record<string, ToolParam>,
  required?: string[],
): ToolDeclaration => {
  const decl: ToolDeclaration = { name, description };
  if (properties) {
    // Assigning to the typed property contextually types `type: "object"` to the
    // literal, so strict mode doesn't widen it to `string`.
    decl.parameters = { type: "object", properties, required: required ?? [] };
  }
  return decl;
};

export const str = (description: string, en?: string[]) => ({
  type: "string" as const,
  description,
  ...(en ? { enum: en } : {}),
});
export const int = (description: string, minimum = -2_147_483_648, maximum = 2_147_483_647) => ({
  type: "integer" as const,
  description,
  minimum,
  maximum,
});
export const bool = (description: string) => ({ type: "boolean" as const, description });
/** A list of strings: the model hands over separate values, so nothing has to split a
 *  sentence apart again. With `en`, each value is one of those. */
export const list = (description: string, maxItems: number, en?: string[]) => ({
  type: "array" as const,
  description,
  items: { type: "string" as const, ...(en ? { enum: en } : {}) },
  maxItems,
});
export { DAY_NAMES, WEEKDAYS } from "../../schedule/weekdays";
