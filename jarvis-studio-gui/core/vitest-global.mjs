// Vitest globalSetup: build the core once before any test file runs.
import { buildCore } from "./build.mjs";

export default function setup() {
  buildCore();
}
