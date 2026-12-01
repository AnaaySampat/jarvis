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

let compiled: WebAssembly.Module | null = null;
let exports: CoreExports | null = null;
let restarting: Promise<void> | null = null;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Where the bundler put the built core (Vite emits it as an asset). */
const WASM_URL = new URL("../../core/pkg/jarvis_core.wasm", import.meta.url);

function adopt(instance: WebAssembly.Instance): void {
  exports = instance.exports as unknown as CoreExports;
}

/** Load the core. Idempotent; call once before anything uses the brain. */
export async function initCore(bytes?: BufferSource): Promise<void> {
  if (exports) return;
  const source = bytes ?? (await (await fetch(WASM_URL)).arrayBuffer());
  compiled = await WebAssembly.compile(source);
  adopt(await WebAssembly.instantiate(compiled));
}

/** Synchronous load for environments that allow it (Node/Vitest). */
export function initCoreSync(bytes: BufferSource): void {
  if (exports) return;
  compiled = new WebAssembly.Module(bytes);
  adopt(new WebAssembly.Instance(compiled));
}

/** True once the core is loaded. */
export function coreReady(): boolean {
  return exports !== null;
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
  const module = compiled;
  exports = null;
  if (!module || restarting) return;
  restarting = WebAssembly.instantiate(module)
    .then(adopt)
    .finally(() => {
      restarting = null;
    });
}

/**
 * Call one core operation. Arguments travel as JSON, so pass plain data: `undefined`
 * fields vanish, Maps and Sets must be converted, numbers must be finite.
 */
export function coreCall<T>(op: string, ...args: unknown[]): T {
  const core = exports;
  if (!core) {
    throw new CoreError(op, restarting ? "restarting after a failure" : "not loaded");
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
