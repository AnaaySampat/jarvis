// Builds the Rust core (this folder) to core/pkg/jarvis_core.wasm, which
// src/brain/core.ts loads. Vite runs it before a dev server or a build, Vitest
// before a test run, so `npm run dev|build|test` never sees a stale core.
//
//   node core/build.mjs          # by hand
//
// Needs Rust (Tauri already does) plus the wasm32 target, added on first use.

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TARGET = "wasm32-unknown-unknown";
export const CORE_DIR = dirname(fileURLToPath(import.meta.url));
export const CORE_SRC = join(CORE_DIR, "src");
export const CORE_WASM = join(CORE_DIR, "pkg", "jarvis_core.wasm");
const BUILT = join(CORE_DIR, "target", TARGET, "release", "jarvis_core.wasm");

function ensureTarget() {
  const listed = spawnSync("rustup", ["target", "list", "--installed"], { encoding: "utf8" });
  // No rustup (a distro Rust): let cargo report the missing target itself.
  if (listed.status !== 0 || listed.stdout.includes(TARGET)) return;
  console.log(`[jarvis-core] adding the ${TARGET} Rust target (one time)`);
  execFileSync("rustup", ["target", "add", TARGET], { stdio: "inherit" });
}

function same(a, b) {
  return existsSync(a) && existsSync(b) && readFileSync(a).equals(readFileSync(b));
}

/** Build (incremental; a no-op build takes well under a second) and publish the .wasm. */
export function buildCore() {
  ensureTarget();
  execFileSync(
    "cargo",
    [
      "build",
      "--quiet",
      "--release",
      "--target",
      TARGET,
      "--manifest-path",
      join(CORE_DIR, "Cargo.toml"),
    ],
    { stdio: "inherit" },
  );
  if (!same(BUILT, CORE_WASM)) {
    mkdirSync(dirname(CORE_WASM), { recursive: true });
    copyFileSync(BUILT, CORE_WASM);
  }
  return CORE_WASM;
}

/** Vite plugin: build before serving or bundling; rebuild and reload on a core edit. */
export function jarvisCorePlugin() {
  return {
    name: "jarvis-core",
    buildStart() {
      buildCore();
    },
    configureServer(server) {
      server.watcher.add(CORE_SRC);
      server.watcher.on("change", (file) => {
        if (!file.startsWith(CORE_SRC)) return;
        try {
          buildCore();
          server.ws.send({ type: "full-reload" });
        } catch (err) {
          server.config.logger.error(`[jarvis-core] ${err.message}`);
        }
      });
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  console.log(buildCore());
}
