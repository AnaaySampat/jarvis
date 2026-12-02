/**
 * Builders for tool declarations: `fn` (a declaration), `str` / `int` (parameter schemas).
 */

import type { ToolDeclaration, ToolParam } from "../../types";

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
