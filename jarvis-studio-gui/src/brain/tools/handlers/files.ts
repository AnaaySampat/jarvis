/** Handlers for reading the phone's files: open a saved file, read one, list a folder. */

import type { Handler } from "./shared";

export const openFile: Handler = (spec, { platform }) =>
  platform.apps.openSavedFile(String(spec.target ?? ""));
export const readFile: Handler = (spec, { platform }) =>
  platform.files.read(String(spec.path ?? ""));
export const listDir: Handler = (spec, { platform }) =>
  platform.files.list(String(spec.path ?? ""));
