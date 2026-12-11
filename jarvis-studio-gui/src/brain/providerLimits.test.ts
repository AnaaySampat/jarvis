/**
 * The provider-limit wording is read in two places that can't share code: the Rust core
 * (`core/src/routing/errors.rs`, for chat) and the native operator's `RoutePacer.kt`
 * (it runs while the WebView may be paused, so it can't ask the core). This keeps the
 * two copies pattern-for-pattern the same.
 */

import { describe, expect, it } from "vitest";
import rust from "../../core/src/routing/errors.rs?raw";
import kotlin from "../../src-tauri/tauri-plugin-phone/android/src/main/java/RoutePacer.kt?raw";

/** A Rust `const NAME: &str = r"…";` (or `r#"…"#`), as the regex source. */
function rustConst(name: string): string {
  const m = new RegExp(`const ${name}: &str =\\s*r(#*)"([\\s\\S]*?)"\\1;`).exec(rust);
  if (!m) throw new Error(`errors.rs has no ${name}`);
  return m[2]!;
}

/** A Kotlin `val NAME = Regex("…"…)`, as the regex source (the literal unescaped). */
function kotlinRegex(name: string): string {
  const m = new RegExp(`val ${name} =\\s*Regex\\(("(?:[^"\\\\]|\\\\.)*")`).exec(kotlin);
  if (!m) throw new Error(`RoutePacer.kt has no ${name}`);
  return JSON.parse(m[1]!.replace(/\\\$/g, "$")) as string;
}

describe("provider limits are read the same way natively and in the core", () => {
  it.each([
    ["DAY_LIMIT", "DAY_RE"],
    ["MINUTE_LIMIT", "MINUTE_RE"],
    ["RETRY_DELAY", "RETRY_DELAY_RE"],
    ["RETRY_PROSE", "RETRY_PROSE_RE"],
  ])("%s matches RoutePacer's %s", (core, native) => {
    expect(kotlinRegex(native)).toBe(rustConst(core));
  });
});
