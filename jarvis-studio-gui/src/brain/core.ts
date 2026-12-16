/**
 * The bridge to the Rust core (`core/`, docs/ARCHITECTURE.md §10).
 *
 * The brain's pure decisions — classifying requests and provider errors, matching
 * commands, validating tool calls — live in Rust, compiled to WebAssembly. This
 * module loads it and is the ONLY way into it: `coreCall("<domain>.<name>", ...args)`.
 * The TypeScript modules that used to hold that logic keep their exports and types
 * and call through here, so callers never know which language answered.
 *
 * Calls are synchronous: the module is loaded once at startup (`initCore()` in
 * main.jsx, before React renders; `initCoreSync()` in the Vitest setup). Nothing may
 * call into the core while modules are still being evaluated.
 *
 * Wire format: a JSON request in, `{"ok": value}` or `{"err": "message"}` out, through
 * two reusable buffers the module owns (see core/src/wasm.rs).
 */

interface CoreExports {
  memory: WebAssembly.Memory;
  jc_input(len: number): number;
  jc_call(len: number): number;
  jc_output(): number;
}

/** The loaded core. Kept on `globalThis` rather than in module variables so a test that
 * resets the module registry (`vi.resetModules()`) and re-imports the brain still finds
 * the core its worker loaded; in the app there is one copy of this module anyway. */
interface Loaded {
  compiled: WebAssembly.Module | null;
  exports: CoreExports | null;
  restarting: Promise<void> | null;
  /** The startup load's error message, when it failed. */
  failure?: string | null;
}
const SHARED = Symbol.for("jarvis-core.loaded");
const loaded: Loaded = ((globalThis as Record<symbol, Loaded | undefined>)[SHARED] ??= {
  compiled: null,
  exports: null,
  restarting: null,
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Where the bundler put the built core (Vite emits it as an asset). */
const WASM_URL = new URL("../../core/pkg/jarvis_core.wasm", import.meta.url);

function adopt(instance: WebAssembly.Instance): void {
  loaded.exports = instance.exports as unknown as CoreExports;
}

/** Load the core. Idempotent; call once before anything uses the brain. A failure is
 *  remembered (`coreLoadFailure`) so the app, which renders anyway, can say so. */
export async function initCore(bytes?: BufferSource): Promise<void> {
  if (loaded.exports) return;
  try {
    const source = bytes ?? (await (await fetch(WASM_URL)).arrayBuffer());
    loaded.compiled = await WebAssembly.compile(source);
    adopt(await WebAssembly.instantiate(loaded.compiled));
    loaded.failure = null;
  } catch (err) {
    loaded.failure = String((err as Error)?.message ?? err) || "unknown error";
    throw err;
  }
}

/** Why the startup load failed, or null when it didn't (or hasn't run). */
export function coreLoadFailure(): string | null {
  return loaded.failure ?? null;
}

/** Synchronous load for environments that allow it (Node/Vitest). */
export function initCoreSync(bytes: BufferSource): void {
  if (loaded.exports) return;
  loaded.compiled = new WebAssembly.Module(bytes);
  adopt(new WebAssembly.Instance(loaded.compiled));
}

/** True once the core is loaded. */
export function coreReady(): boolean {
  return loaded.exports !== null;
}

/** Test seam: unload the core (returning a function that puts it back), to prove no
 * module calls into it while being imported (src/main.test.js). */
export function unloadCoreForTest(): () => void {
  const saved = loaded.exports;
  const failure = loaded.failure;
  loaded.exports = null;
  return () => {
    loaded.exports = saved;
    loaded.failure = failure;
  };
}

/** A failure reported by the core itself (bad arguments, unknown operation). */
export class CoreError extends Error {
  constructor(
    readonly op: string,
    message: string,
  ) {
    super(`jarvis-core ${op}: ${message}`);
    this.name = "CoreError";
  }
}

// JSON.stringify escapes a lone UTF-16 surrogate (half an emoji, e.g. from a slice)
// as "\udXXX", which Rust strings can't hold; send U+FFFD in its place. Only lone
// surrogates are ever escaped, and an even run of backslashes before one means the
// "\u" is real, not an escaped backslash followed by text.
const LONE_SURROGATE = /(?<!\\)((?:\\\\)*)\\u(d[89a-f][0-9a-f]{2})/gi;

function encodeRequest(op: string, args: unknown[]): Uint8Array {
  let json = JSON.stringify({ op, args });
  if (/\\ud[89a-f]/i.test(json)) json = json.replace(LONE_SURROGATE, "$1\\ufffd");
  return encoder.encode(json);
}

/** A trap (a Rust panic) can leave the instance's state inconsistent. The core is
 * stateless between calls, so a fresh instance loses nothing; until it's ready,
 * calls fail loudly rather than run on a damaged one. */
function restart(): void {
  const module = loaded.compiled;
  loaded.exports = null;
  if (!module || loaded.restarting) return;
  loaded.restarting = WebAssembly.instantiate(module)
    .then(adopt)
    .finally(() => {
      loaded.restarting = null;
    });
}

/**
 * Call one core operation. Arguments travel as JSON, so pass plain data: `undefined`
 * fields vanish, Maps and Sets must be converted, numbers must be finite.
 */
export function coreCall<T>(op: string, ...args: unknown[]): T {
  const core = loaded.exports;
  if (!core) {
    throw new CoreError(op, loaded.restarting ? "restarting after a failure" : "not loaded");
  }
  const request = encodeRequest(op, args);
  let reply: string;
  try {
    const at = core.jc_input(request.length);
    new Uint8Array(core.memory.buffer, at, request.length).set(request);
    const length = core.jc_call(request.length);
    // Re-read memory.buffer: the call may have grown (and detached) it.
    reply = decoder.decode(new Uint8Array(core.memory.buffer, core.jc_output(), length));
  } catch (err) {
    restart();
    throw new CoreError(op, `crashed (${(err as Error)?.message ?? err})`);
  }
  const parsed = JSON.parse(reply) as { ok?: T; err?: string };
  if (parsed.err !== undefined) throw new CoreError(op, parsed.err);
  return parsed.ok as T;
}
