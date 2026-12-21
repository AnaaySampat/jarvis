import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { jarvisCorePlugin } from "./core/build.mjs";

const host = process.env.TAURI_DEV_HOST;

// KaTeX's stylesheet lists every font three times (woff2, woff, ttf). The WebView only
// ever loads woff2, so the other two would be ~900 kB of the APK nobody reads.
function katexWoff2Only() {
  return {
    name: "katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]katex[\\/]dist[\\/]katex(\.min)?\.css(\?|$)/.test(id)) return null;
      return code.replace(
        /,\s*url\([^)]*\.woff\) format\("woff"\)|,\s*url\([^)]*\.ttf\) format\("truetype"\)/g,
        "",
      );
    },
  };
}

/**
 * Whether this is a lab build: one whose requests all go to the lab's stand-in server on the
 * laptop, keys and all (LabNet.kt is the Kotlin half). Only a debug build may be one, so
 * asking for it in any other stops the build instead of quietly leaving it out.
 */
export function labBuild(env) {
  if (!env.JARVIS_LAB) return false;
  // The Tauri CLI sets TAURI_ENV_DEBUG for `build --debug` and for nothing else.
  if (env.TAURI_ENV_DEBUG !== "true") {
    throw new Error("JARVIS_LAB is set, and only a debug build may use the lab. Unset it.");
  }
  return env.JARVIS_LAB === "1";
}

export default defineConfig({
  define: { __JARVIS_LAB__: labBuild(process.env) },
  // jarvisCorePlugin builds the Rust core (core/) to WebAssembly first.
  plugins: [jarvisCorePlugin(), katexWoff2Only(), react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/core/target/**"] },
  },
});
