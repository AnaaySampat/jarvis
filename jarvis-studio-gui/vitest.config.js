import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    include: ["src/**/*.test.{ts,js,jsx}"],
    // Build the Rust core once, then load it in every worker (src/brain/core.ts).
    globalSetup: ["./core/vitest-global.mjs"],
    setupFiles: ["./core/vitest-setup.mjs"],
  },
});
