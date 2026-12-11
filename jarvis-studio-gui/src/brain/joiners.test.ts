/**
 * The words that join the parts of one request are the core's (`joiners!` and
 * `next_words!` in `core/src/language.rs`). Two places split requests without it: the
 * speech screen (`stt.ts`, which runs before the brain) and the native operator's
 * `OperatorCore.kt` (it runs while the WebView may be paused). This keeps their copies
 * word-for-word the core's.
 */

import { expect, it } from "vitest";
import kotlin from "../../src-tauri/tauri-plugin-phone/android/src/main/java/OperatorCore.kt?raw";
import { coreCall } from "./core";
import { JOINERS } from "./platform/stt";

const core = () => coreCall("language.joiners") as { joiners: string[]; next: string[] };

/** A Kotlin `private const val NAME = "a|b|c"`, as its words. */
function kotlinWords(name: string): string[] {
  const m = new RegExp(`const val ${name} = "([^"]*)"`).exec(kotlin);
  if (!m) throw new Error(`OperatorCore.kt has no ${name}`);
  return m[1]!.split("|");
}

it("the speech screen's joiners are the core's", () => {
  expect(JOINERS).toEqual(core().joiners);
});

it("the native operator's joiners are the core's", () => {
  expect(kotlinWords("JOINERS")).toEqual(core().joiners);
  expect(kotlinWords("NEXT_WORDS")).toEqual(core().next);
});
