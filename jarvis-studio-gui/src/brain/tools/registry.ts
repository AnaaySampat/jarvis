/**
 * Tool registry — every tool JARVIS has, the palette advertised to the model, and the
 * lowering of a tool call to the one ActionSpec the dispatcher runs.
 *
 * Each tool is defined once, in ./definitions/ (`ToolDef`: declaration, lowering, group,
 * whether it needs the Android app, when it is offered); `TOOLS` lists them in the order
 * providers see. What a tool does is its spec type's handler (dispatch.ts); how its effect
 * is classified is the Rust core's (core/src/tools/). registry.test.ts holds the three together.
 *
 * Port of `reference/python-backend-spec/llm/live_tools.py`:
 *   - `toolPalette()`      ← `function_declarations()`
 *   - `toSpec()`           ← `to_spec()` / `_SPEC`
 *   - `capabilitiesFor()`  ← `_capabilities()`
 *   - `toGeminiTools()`    ← the native Gemini `functionDeclarations` shape
 *   - `toOpenAITools()`    ← `openai_tools()` (lower-cased JSON-Schema types)
 *
 * Android changes vs desktop (see ../README.md "Phone tools versus desktop"): desktop
 * automation tools (browser and computer control) are dropped on-device and return only
 * through `pc_task`; on-phone control is `phone_task`.
 */

import type { ActionSpec, Capabilities, ChatMessage, ToolDeclaration } from "../types";
import type { BrainConfig as Cfg } from "../config";
import type { AvailabilityMap } from "./availability";
import type { PcTool } from "../remote/pcTools";
import type { McpPaletteServer } from "../remote/mcp";
import {
  bool,
  declare,
  fn,
  str,
  type PaletteFacts,
  type ToolArgs,
  type ToolDef,
} from "./definitions/define";
import { ASK_FOR_ACCESS, WORKFLOW_TOOLS } from "./definitions/workflow";
import { DEVICE_ACTIONS, PHONE_CONTROL_TOOLS, PHONE_TOOLS } from "./definitions/phone";
import { INFO_TOOLS } from "./definitions/info";
import { BRAIN_TOOLS } from "./definitions/brain";
import { DEVICE_TOOLS } from "./definitions/devices";
import { MCP_TOOLS, PC_TOOLS, TV_ACTIONS, TV_TOOLS } from "./definitions/remote";

export { DEVICE_ACTIONS, TV_ACTIONS };
export type { ToolDef };

/** Every tool, in the order providers see them. */
export const TOOLS: readonly ToolDef[] = [
  ...WORKFLOW_TOOLS,
  ...PHONE_TOOLS,
  ...INFO_TOOLS,
  ...BRAIN_TOOLS,
  ...PHONE_CONTROL_TOOLS,
  ...PC_TOOLS,
  ...TV_TOOLS,
  ...DEVICE_TOOLS,
  ...MCP_TOOLS,
];

/** Looked up with `.get`, so a name like "constructor" can't reach a prototype key. */
const BY_NAME: ReadonlyMap<string, ToolDef> = new Map(TOOLS.map((tool) => [tool.name, tool]));

/**
 * What this install can actually DO — derived from the credentials present, not
 * from whichever tier happens to be generating text.
 *
 * This was keyed on `tier` alone, which was the "JARVIS can't web search" bug.
 * `webSearch()` in tools/http.ts grounds through `config.keys.gemini[0]` and works
 * regardless of which model is answering — but resolveBrainConfig() returns tier
 * "groq" whenever a Groq key exists (including when BOTH keys are set), and
 * capabilitiesFor("groq") reported webOk:false. So a user with a Gemini key sitting
 * right there was never offered `web_search` at all: the tool wasn't in the palette,
 * so the model couldn't call it and just answered from memory instead.
 *
 * Capability = "is the credential this tool needs present", which is a different
 * question from "who is generating the tokens".
 */
export function capabilitiesFor(cfg: Pick<Cfg, "tier" | "keys">): Capabilities {
  // The implemented search paths use Developer API grounding, Tavily, or Keenable — not Vertex auth.
  const webOk = Boolean(
    cfg.keys?.gemini?.length || cfg.keys?.tavily?.length || cfg.keys?.keenable?.length,
  );
  // The current implementation is category lookup through OpenStreetMap on every tier.
  // No Vertex-specific brand lookup is implemented; do not advertise one.
  const placesOk = false;
  return { placesOk, webOk };
}

/** Extra runtime facts the palette depends on but the config can't carry. */
export interface PaletteOpts {
  /** A Windows PC is paired → advertise `wake_pc` (Phase 3). */
  pcPaired?: boolean;
  /** That PC is connected now → advertise `pc_task` and `pc_screenshot`. Left out, a
   *  paired PC counts as connected (callers that don't know the link's state). */
  pcOnline?: boolean;
  /** The PC's read-only tools, when turned on and verified → advertise `pc_tool`. */
  pcTools?: readonly PcTool[];
  /** An Android TV is set up → advertise `tv_control`. */
  tvPaired?: boolean;
  /** The user's enabled MCP servers → advertise `mcp_tool`. */
  mcpServers?: readonly McpPaletteServer[];
  availability?: AvailabilityMap;
  imagesAvailable?: boolean;
}

/**
 * The full tool palette for the active config: every tool its definition offers here and
 * the platform hasn't marked unavailable, with a missing permission stated on the tool.
 * Fresh objects each call (callers must not mutate a shared object) — mirrors
 * `function_declarations()`. The order is `TOOLS`' order.
 */
export function toolPalette(cfg: Cfg, opts: PaletteOpts = {}): ToolDeclaration[] {
  const facts: PaletteFacts = {
    cap: capabilitiesFor(cfg),
    geminiKey: Boolean(cfg.keys?.gemini?.length),
    imagesAvailable: opts.imagesAvailable !== false,
    pcPaired: !!opts.pcPaired,
    pcOnline: !!opts.pcPaired && opts.pcOnline !== false,
    pcTools: opts.pcPaired ? (opts.pcTools ?? []) : [],
    tvPaired: !!opts.tvPaired,
    mcpServers: opts.mcpServers ?? [],
  };
  return TOOLS.filter(
    (tool) =>
      (tool.offered?.(facts) ?? true) && opts.availability?.[tool.name]?.state !== "unavailable",
  ).map((tool) => {
    const declaration = declare(tool, facts);
    const access = opts.availability?.[tool.name];
    return access?.state === "permission_required"
      ? {
          ...declaration,
          description: `${declaration.description} ACCESS REQUIRED: ${access.reason ?? "Grant access first."} ${ASK_FOR_ACCESS}`,
        }
      : declaration;
  });
}

/** Lower a tool call to its one internal ActionSpec. Port of `to_spec()`. Throws for a
 *  name no tool has: validate the call against the palette first. */
export function toSpec(name: string, args?: ToolArgs): ActionSpec {
  const tool = BY_NAME.get(name);
  if (!tool) throw new Error("Unknown tool name.");
  return tool.lower(args ?? {});
}

// ── Wire-shape converters (single source of truth = `toolPalette`) ──

/** Gemini `functionDeclarations` shape (UPPER-CASE type enum). */
export function toGeminiTools(tools: ToolDeclaration[]): Record<string, unknown>[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    ...(t.parameters ? { parameters: upperTypes(t.parameters) } : {}),
  }));
}

/** OpenAI/Groq `tools` shape (lower-case JSON-Schema type). Port of `openai_tools()`. */
export function toOpenAITools(tools: ToolDeclaration[]): Record<string, unknown>[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters ?? { type: "object", properties: {} },
    },
  }));
}

function upperTypes(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(upperTypes);
  if (schema && typeof schema === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema)) {
      if (k === "type" && typeof v === "string") out[k] = v.toUpperCase();
      else if (k === "properties" && v && typeof v === "object") {
        out[k] = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, upperTypes(pv)]));
      } else out[k] = upperTypes(v);
    }
    return out;
  }
  return schema;
}

// ── Tool groups: what one chat turn advertises ────────────────────────────────
// Every declaration is input tokens on every call — the whole palette is ~16k
// characters (~4k tokens), resent on each tool round, against free-tier per-minute
// token caps. A turn carries CORE (every tool no group lists), plus any group its
// words or the last two turns point at; load_tools pulls in the rest for one extra
// round trip. A tool's group is on its definition (ToolDef.group). Mirrors the desktop's
// llm/live_tools.py GROUPS (2026-10-19).

export const LOAD_TOOLS = "load_tools";

/**
 * The answer channel when a turn forces a function call (loop.ts): the model must call
 * an action or this, so "act or just answer" is an explicit choice instead of free text
 * that can copy an earlier turn ("Flashlight off." with nothing run, live 2026-11-29).
 * Like load_tools it is not an action: nothing is dispatched.
 */
export const REPLY = "reply";
export const REPLY_TOOL = fn(
  REPLY,
  "The usual choice. Answer the user directly: anything you already know (settled facts, " +
    "explanations, maths, chat), a question back, or the final answer once tool results are " +
    "in. Prefer it to web_search for facts that don't change. It changes nothing: to do " +
    "anything on the phone, PC or TV (switch, send, set, open, play…), call that tool " +
    "instead, and never say something was done unless a tool result in this turn shows it. " +
    "Call it alone, not alongside other tools.",
  {
    text: str("What to tell the user."),
    done: bool(
      "True if the text says something was done or changed (sent, set, switched, opened, " +
        "turned on or off…); false for answers, questions and refusals.",
    ),
    about_device: bool(
      "True if the text states something about the user's phone, PC or TV as it is now (a " +
        "setting, a value, what's on screen or playing); false for general knowledge and chat.",
    ),
    // Logged beside the word lists' own class (intentLog.ts, MASTERPLAN F5); steers nothing.
    class: str(
      "How demanding the user's request was: chat (a greeting or thanks), normal, or hard " +
        "(analysis, planning, a long or several-part task).",
      ["chat", "normal", "hard"],
    ),
  },
  ["text", "done"],
);

/**
 * What a command from the paired PC may use (useBrain `phone.command`, desktop
 * phone_link.py): "set an alarm on my phone", said at the PC or sent to it on WhatsApp —
 * possibly from someone else's phone the user allowed. Clock, reminders and the one-step
 * switches only: nothing that messages or calls anyone, reads what's on the phone, or
 * drives an app (phone_task).
 */
export const FROM_PC_TOOLS: ReadonlySet<string> = new Set([
  "set_alarm",
  "set_timer",
  "set_reminder",
  "manage_clock",
  "device_control",
  "set_volume",
  "play_media",
  "manage_schedule",
  "get_time",
  "get_day",
  "get_weather",
]);

/**
 * What a WhatsApp command on the phone may use (useBrain, WhatsAppInbox.kt): the PC's
 * list plus lookups. It comes from someone else's number, even when that someone is
 * the user on a second one, so the same never-list holds.
 */
export const FROM_WHATSAPP_TOOLS: ReadonlySet<string> = new Set([
  ...FROM_PC_TOOLS,
  "web_search",
  "get_news",
  "find_places",
  "get_directions",
]);

/**
 * What a Telegram message to JARVIS's bot may use (useTelegram, TelegramBot.kt): the
 * same as WhatsApp. It comes from an account the user allowed, which may be someone
 * else's, so the same never-list holds.
 */
export const FROM_TELEGRAM_TOOLS: ReadonlySet<string> = FROM_WHATSAPP_TOOLS;

/** The groups a turn can load: a blurb for load_tools, and the cue words that preload one. */
export const TOOL_GROUPS = {
  files: {
    blurb: "files and the clipboard: read a file, list a folder, open a saved file",
    cue: /\b(files?|folders?|director(?:y|ies)|documents?|downloads|clipboard|copied|paste|saved|read (?:the|my|this|that))\b/i,
  },
  places: {
    blurb: "nearby places, directions and distances, pinning the user's location",
    cue: /\b(near(?:by|est)?|closest|around here|directions?|how far|distance|route|restaurants?|caf[eé]s?|coffee|bakery|pharmacy|atm|hotels?|petrol|fuel|mall|airport|station|where am i|my location|i'?m (?:in|at|near)|i am (?:in|at|near)|pin)\b/i,
  },
  media: {
    blurb: "screenshots, QR codes, generating images",
    cue: /\b(record(?:ing)?|screenshot|screen ?shot|qr|image|picture|draw(?:ing)?|logo|wallpaper|illustration|generate)\b/i,
  },
  planner: {
    blurb:
      "the agenda, the class timetable, routines, playbooks, missions (a goal checked daily by reading), and listing or cancelling alarms and timers",
    cue: /\b(schedule|time ?table|lectures?|class(?:es)?|coaching|(?:my|next|a|the|any) (?:tests?|exams?|mocks?)|doubts?|(?:weak|shaky) (?:topics?|chapters?|in)|revis(?:e|ion)|agenda|calendar|meeting|appointment|routines?|playbooks?|every (?:day|morning|evening|night|week|weekday)|each (?:day|morning)|daily|weekdays?|weekends?|teach|recipe|alarms|timers|cancel|delete|dismiss|snooze|(?:stop|end|turn off|silence) (?:the |my |that )?(?:timer|alarm)|time left|how long left|(?:am i|are we) (?:free|busy)|what do i have|(?:get|come|arrive|i'?m) home|whenever i|next time|standing reminders?|remind me when|when \w+(?: \w+)? (?:messages?|texts?|writes?)|missions?|keep (?:an eye on|track of|checking)|check (?:on|every)|tell me (?:if|when) .{0,60}\bchang(?:e|es|ed))\b/i,
  },
  hud: {
    blurb: "JARVIS's own screen: theme, background, panels, opening its views, clearing the chat",
    cue: /\b(theme|colou?r|background|panels?|hud|layout|density|compact|interface|clear|reset|minimi[sz]e|expand|collapse|settings|memory|customi[sz]e|conversation mode|mute|unmute|new chat)\b/i,
  },
  create: {
    blurb:
      "making a web page that runs (an app, game, calculator), a document or code, to open and share",
    cue: /\b(apps?|web ?pages?|websites?|html|css|javascript|code|scripts?|programs?|games?|calculators?|quiz(?:zes)?|documents?|docs?|essays?|reports?|letters?|notes|study (?:sheet|guide)|cheat ?sheet|artifacts?|python|java|c\+\+)\b/i,
  },
  // Never preloaded by the request's words, only by load_tools: the user wants the
  // editor's tools offered when JARVIS asks for them, not resent on every turn.
  editor: {
    blurb:
      "the editor: read a document, page or code made earlier, and change exact parts of it in place",
    cue: /(?!)/,
  },
  web: {
    blurb: "reading a web page's text (research: the sources a search found)",
    cue: /\b(research|deep[- ]dive|investigate|look into|sources?|articles?|read (?:the |this |that )?(?:page|site|link|website)|https?:\/\/)/i,
  },
  pc: {
    blurb: "your PC's read-only tools: search its mail and the like, through its connectors",
    cue: /\b(e-?mails?|mail|mailbox|inbox|gmail|outlook|notion|github|todoist|(?:pc|computer|laptop)'s)\b/i,
  },
  // Phone, PC and TV as one (definitions/devices.ts): where they are, a link or file moved
  // between them, one plan across them.
  devices: {
    blurb:
      "your devices as one: where your PC and TV are, continuing something on the PC, files between phone and PC, one plan across devices",
    cue: /\b(devices?|(?:on|to|from|at|onto) (?:my |the )?(?:pc|computer|laptop|desktop)|continue (?:this |it |that )?on|hand (?:it |this )?(?:off|over)|send (?:it|this|that) to (?:my |the )?(?:pc|computer|laptop)|(?:pc|computer|laptop) (?:on|off|online|offline|idle|locked)|am i at my)\b/i,
  },
  notices: {
    blurb:
      "pressing a notification's button (mark a chat read, archive an email, mute a chat), what the user missed, and forgetting entries from that log",
    cue: /\b(what did i miss|forget (?:\w+ ){0,6}(?:messages?|notifications?|log|calls?|sent|said|wrote|hours?|today|screen)|(?:have i |did i )?missed|while i was (?:away|out|asleep|busy)|who (?:messaged|texted|called|wrote to) me|mark(?: \w+){0,4} (?:as )?read|archive|mute (?:the |that |this |my )?(?:\w+ )?(?:chat|group|conversation|thread|email|notifications?))\b/i,
  },
  system: {
    blurb: "news headlines, the time or date, forgetting a remembered fact",
    cue: /\b(news|headlines|time|date|what day|forget)\b/i,
  },
} satisfies Record<string, { blurb: string; cue: RegExp }>;

export type ToolGroup = keyof typeof TOOL_GROUPS;
const GROUPS = Object.keys(TOOL_GROUPS) as ToolGroup[];
const isGroup = (name: string): name is ToolGroup => Object.hasOwn(TOOL_GROUPS, name);

const GROUP_OF: ReadonlyMap<string, ToolGroup> = new Map(
  TOOLS.flatMap((tool) => (tool.group ? [[tool.name, tool.group] as const] : [])),
);

/** The group a tool belongs to; undefined for a CORE tool. */
export function groupOf(tool: string): ToolGroup | undefined {
  return GROUP_OF.get(tool);
}

/** The groups a request's own words point at. */
export function groupsFor(text: string): Set<string> {
  return new Set(GROUPS.filter((g) => TOOL_GROUPS[g].cue.test(text ?? "")));
}

/** The groups the last two answers called tools from, read from their saved traces, so a
 *  follow-up ("make its button blue") keeps the tools it just had, after a restart too. */
export function recentToolGroups(history: ChatMessage[]): string[] {
  return history
    .filter((m) => m.role === "assistant")
    .slice(-2)
    .flatMap((m) => (m.trace ?? []).flatMap((t) => groupOf(t.name) ?? []));
}

/** Group names out of a load_tools call: a list, or one name / a comma list. */
export function requestedGroups(args: Record<string, unknown> | undefined): string[] {
  const raw = args?.groups ?? args?.group;
  const items = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  return items.map((g) => String(g).trim().toLowerCase()).filter(isGroup);
}

/** This turn's palette: CORE, the active groups, and load_tools for what's left out. */
export function turnPalette(full: ToolDeclaration[], active: Set<string>): ToolDeclaration[] {
  const out = full.filter((d) => {
    const g = groupOf(d.name);
    return !g || active.has(g);
  });
  const missing = GROUPS.filter((g) => !active.has(g) && full.some((d) => groupOf(d.name) === g));
  if (missing.length) {
    out.push(
      fn(
        LOAD_TOOLS,
        "Some of your tools aren't loaded this turn. If the request needs one, call this FIRST " +
          "with its group, then use the tool. Groups: " +
          missing.map((g) => `${g} = ${TOOL_GROUPS[g].blurb}`).join("; ") +
          ".",
        { groups: str("The group name(s), comma-separated: " + missing.join(", ") + ".") },
        ["groups"],
      ),
    );
  }
  return out;
}
