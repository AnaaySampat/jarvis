/**
 * What one brain (index.ts `createBrain`) holds for every request: its options, config,
 * memory store, platform and workflow journal. One object per brain, passed to each part.
 */

import { type BrainConfig, DEFAULT_CONFIG } from "../config";
import { createStore, type MemoryStore } from "../memory/store";
import { androidPlatform, type Platform } from "../platform";
import type { ToolResult } from "../types";
import type { ResultStatus } from "../results";
import { WorkflowJournal, type Workflow } from "../workflow";
import { WorkflowRecovery } from "../recovery";
import type { BrainOptions, ChatRequestContext } from "../index";

/** Shapes one turn: limits it (askFromPc) or focuses it (a picked agent, agents.ts). */
export interface TurnScope {
  consultation?: boolean;
  /** A user-picked local agent stays in the visible chat. Helpers and incoming
   *  requests receive only their isolated task package. */
  includeConversation?: boolean;
  maxToolRounds?: number;
  informationOnly?: boolean;
  /** Not the user's own words: the turn is kept out of later history (ChatMessage.external). */
  external?: boolean;
  /** Only these tools may run. */
  onlyTools?: ReadonlySet<string>;
  /** Tool groups loaded whatever the words say. */
  groups?: string[];
  /** Added to the system prompt for this turn. */
  context: string;
  resumeRun?: Workflow;
}

/** What a turn hands back to its caller. */
export interface TurnOutput {
  reply: string;
  toolResults: ToolResult[];
  status?: ResultStatus;
}

export type TurnFn = (
  text: string,
  display?: string,
  images?: string[],
  scope?: TurnScope,
  request?: ChatRequestContext,
) => Promise<TurnOutput>;

export interface BrainContext {
  opts: BrainOptions;
  getConfig: () => BrainConfig;
  memory: MemoryStore;
  platform: Platform;
  journal: WorkflowJournal;
  recovery: WorkflowRecovery;
  /** requests/turn.ts `turn`, bound to this brain (a consultation runs one). */
  turn: TurnFn;
}

/** The brain's stores, and a notice for every task an interrupted run left suspended. */
export function openBrain(opts: BrainOptions): Omit<BrainContext, "turn"> {
  const getConfig = opts.getConfig ?? (() => DEFAULT_CONFIG);
  const memory = opts.memory ?? createStore();
  const platform = opts.platform ?? androidPlatform;
  const journal = new WorkflowJournal();
  const recovery = new WorkflowRecovery(journal, platform);
  try {
    for (const run of journal.recover()) {
      opts.onFallback?.(
        `An interrupted task is suspended: ${run.objective}. Check its result before retrying.`,
      );
    }
  } catch {
    opts.onFallback?.(
      "Workflow recovery could not read storage. Check saved tasks before running actions.",
    );
  }
  return { opts, getConfig, memory, platform, journal, recovery };
}
