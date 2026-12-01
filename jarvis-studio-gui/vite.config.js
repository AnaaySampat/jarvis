import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { jarvisCorePlugin } from "./core/build.mjs";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  // jarvisCorePlugin builds the Rust core (core/) to WebAssembly first.
  plugins: [jarvisCorePlugin(), react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/core/target/**"] },
  },
});
