/** Handlers for the brain's own stores: facts (remember/forget) and playbooks. */

import { addPlaybook, describePlaybooks, removePlaybook } from "../../memory/playbooks";
import type { Handler } from "./shared";

// Pass the service-account JSON so the embedding actually gets written. The
// read side (brain/index.ts:89 memory.facts) always passes it, so omitting it
// here left the vector store permanently empty while every turn still paid an
// embedding round-trip to search it.
export const remember: Handler = (spec, { memory, config }) =>
  memory.remember(String(spec.text ?? ""), config.vertexServiceAccountJson);

export const forget: Handler = (spec, { memory }) => memory.forget(String(spec.text ?? ""));

// Playbooks — raw model/user prose is a disabled reference only. Promotion
// is available solely to trusted deterministic receipt producers, never this tool.
export const playbook: Handler = (spec) => {
  const doAction = String(spec.do ?? "list").toLowerCase();
  if (doAction === "add") {
    return addPlaybook(
      String(spec.name ?? ""),
      String(spec.steps ?? ""),
      Array.isArray(spec.triggers)
        ? spec.triggers.filter((t): t is string => typeof t === "string")
        : [],
    );
  }
  if (doAction === "remove") {
    return removePlaybook(String(spec.name ?? spec.query ?? ""));
  }
  return describePlaybooks();
};
