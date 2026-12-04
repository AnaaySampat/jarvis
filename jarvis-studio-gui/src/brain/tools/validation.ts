/**
 * Tool-call validation. `parseToolArguments` is JS-engine business (JSON.parse and a
 * prototype check); the validation rules are Rust: `core/src/tools/validation.rs`.
 */
import type { ToolCall, ToolDeclaration, ToolResult } from "../types";
import { coreCall } from "../core";

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** Keep malformed wire arguments distinguishable from a valid empty object. An empty
 *  arguments string is how some OpenAI-style providers send a call with no arguments. */
export function parseToolArguments(raw: unknown): Pick<ToolCall, "args" | "argumentError"> {
  if (typeof raw === "string" && !raw.trim()) return { args: {} };
  try {
    const args: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!isObject(args)) throw new Error("not an object");
    return { args };
  } catch {
    return { args: {}, argumentError: "Arguments must be a valid JSON object." };
  }
}

/** What JSON cannot carry about a top-level argument: its `typeof` and `String(x)`. */
interface NativeValue {
  type: string;
  text: string;
}

/** `undefined`, functions, symbols, bigints, non-finite numbers and class instances
 * (Date, Map...) are not plain JSON; describe them so the core judges them as JS does. */
function nativeValue(value: unknown): NativeValue | null {
  const type = typeof value;
  const odd =
    value === undefined ||
    type === "function" ||
    type === "symbol" ||
    type === "bigint" ||
    (type === "number" && !Number.isFinite(value as number)) ||
    (type === "object" && value !== null && !Array.isArray(value) && !isObject(value));
  if (!odd) return null;
  let text: string;
  try {
    text = String(value);
  } catch {
    text = "[object Object]";
  }
  return { type, text };
}

/** Validate against the authorized full palette, including groups not yet advertised. */
export function validateToolCall(call: ToolCall, palette: ToolDeclaration[]): ToolResult | null {
  const declaration = palette.find((tool) => tool.name === call.name);
  // `Object.entries` order decides the order of the error messages.
  const entries = isObject(call.args)
    ? Object.entries(call.args).map(([key, value]) => {
        const native = nativeValue(value);
        return native ? [key, null, native] : [key, value, null];
      })
    : null;
  return coreCall(
    "tools.validate_tool_call",
    call.name,
    entries,
    call.argumentError ?? null,
    declaration
      ? {
          properties: declaration.parameters?.properties ?? {},
          required: declaration.parameters?.required ?? [],
        }
      : null,
  );
}
