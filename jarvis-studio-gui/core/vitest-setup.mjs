// Vitest setupFiles: load the built core into each test worker before tests import
// the brain (the app does the same asynchronously in main.jsx, before rendering).
import { readFileSync } from "node:fs";
import { initCoreSync } from "../src/brain/core";
import { CORE_WASM } from "./build.mjs";

initCoreSync(readFileSync(CORE_WASM));
