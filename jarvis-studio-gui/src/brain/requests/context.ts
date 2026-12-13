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
import { LocationService } from "../tools/location";
import type { BrainOptions, ChatRequestContext } from "../index";
import type { UndoSlot } from "./undo";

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
  /** Where the user is, for a request with this pinned place (config.pinnedLocation). */
  location: (pinned: string | undefined) => LocationService;
  /** requests/turn.ts `turn`, bound to this brain (a consultation runs one). */
  turn: TurnFn;
  /** The latest switch or volume change and what puts it back (requests/undo.ts). */
  undo: UndoSlot;
}

/** How long one location fix serves later requests. Without a pin it is an IP lookup that
 *  should follow the phone when it travels; the home panel refreshes on a similar clock. */
export const LOCATION_REUSE_MS = 10 * 60_000;

/**
 * One LocationService across requests, so the fix it caches (a pinned place's geocode, or
 * the GPS-then-IP lookup) is looked up once, not before every weather, places or web
 * search call: it used to be a new service, and so a new lookup, per request. A new one
 * after LOCATION_REUSE_MS, when the configured pin changes, or when set_my_location
 * changed the pin on it: that pin lasts for its own request only, as it always has.
 */
export function locationSource(
  now: () => number = Date.now,
): (pinned: string | undefined) => LocationService {
  let held: { service: LocationService; pin: string | null; at: number } | undefined;
  return (pinned) => {
    const pin = (pinned ?? "").trim() || null;
    if (
      !held ||
      held.pin !== pin ||
      held.service.pinnedPlace !== pin ||
      now() - held.at > LOCATION_REUSE_MS
    )
      held = { service: new LocationService(pinned), pin, at: now() };
    return held.service;
  };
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
  return {
    opts,
    getConfig,
    memory,
    platform,
    journal,
    recovery,
    location: locationSource(),
    undo: {},
  };
}
