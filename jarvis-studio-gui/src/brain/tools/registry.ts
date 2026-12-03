/**
 * Tool registry — the palette advertised to the model, and the lowering of a tool
 * call to one internal ActionSpec.
 *
 * Direct port of `reference/python-backend-spec/llm/live_tools.py`:
 *   - `toolPalette()`      ← `function_declarations()`
 *   - `toSpec()`           ← `to_spec()` / `_SPEC`
 *   - `capabilitiesFor()`  ← `_capabilities()`
 *   - `toGeminiTools()`    ← the native Gemini `functionDeclarations` shape
 *   - `toOpenAITools()`    ← `openai_tools()` (lower-cased JSON-Schema types)
 *
 * Android changes vs desktop (see ../README.md "Tool dispositions"):
 *   - desktop automation tools (browser and computer control) are dropped on-device;
 *     they return only via the Phase-3 remote-PC path.
 *   - on-phone control (tap/type/scroll/read_screen) is added in Phase 2.
 */

import type { ActionSpec, Capabilities, ChatMessage, ToolDeclaration } from "../types";
import type { BrainConfig as Cfg } from "../config";
import type { AvailabilityMap } from "./availability";
import { fn, str } from "./declarations/helpers";
import { workflowTools } from "./declarations/workflow";
import { DEVICE_ACTIONS, nativeTools, phoneControlTools } from "./declarations/phone";
import { infoTools } from "./declarations/info";
import { brainTools } from "./declarations/brain";
import { pcTools, TV_ACTIONS, tvTools } from "./declarations/remote";

export { DEVICE_ACTIONS, TV_ACTIONS };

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
  /** A Windows PC is paired → advertise `pc_task` (Phase 3). */
  pcPaired?: boolean;
  /** An Android TV is set up → advertise `tv_control`. */
  tvPaired?: boolean;
  availability?: AvailabilityMap;
  imagesAvailable?: boolean;
}

/**
 * The full tool palette for the active config. A fresh array each call (callers
 * must not mutate a shared object) — mirrors `function_declarations()`. The order is
 * the order providers see; the per-group declarations live in ./declarations/.
 */
export function toolPalette(cfg: Cfg, opts: PaletteOpts = {}): ToolDeclaration[] {
  const cap = capabilitiesFor(cfg);
  return [
    ...workflowTools(),
    ...nativeTools(),
    ...infoTools(cap),
    ...brainTools(),
    ...phoneControlTools(),
    // Only offered when a PC is actually paired, so the model never reaches for a
    // tool that can only answer "no PC is paired yet".
    ...(opts.pcPaired ? pcTools() : []),
    // The user's TV — only when one is set up.
    ...(opts.tvPaired ? tvTools() : []),
  ]
    .filter(
      (tool) =>
        opts.availability?.[tool.name]?.state !== "unavailable" &&
        (tool.name !== "take_screenshot" || opts.imagesAvailable !== false) &&
        (tool.name !== "generate_image" || Boolean(cfg.keys.gemini?.length)),
    )
    .map((tool) => {
      const access = opts.availability?.[tool.name];
      return access?.state === "permission_required"
        ? {
            ...tool,
            description: `${tool.description} ACCESS REQUIRED: ${access.reason ?? "Grant access first."}`,
          }
        : tool;
    });
}

// function name → ActionSpec builder. Port of `live_tools.py:_SPEC`.
const SPEC: Record<string, (a: Record<string, unknown>) => ActionSpec> = {
  check_action_outcome: (a) => ({ type: "check_action_outcome", result_id: a.result_id ?? "" }),
  request_tool_access: (a) => ({ type: "request_tool_access", tool: a.tool ?? "" }),
  read_agent_result: (a) => ({ type: "read_agent_result", result_id: a.result_id ?? "" }),
  consult_agent: (a) => ({
    type: "consult_agent",
    agent: a.agent ?? "",
    question: a.question ?? "",
  }),
  take_screenshot: () => ({ type: "screenshot" }),
  open_application: (a) => ({ type: "open_app", target: a.name ?? "" }),
  close_application: (a) => ({ type: "close_app", target: a.name ?? "" }),
  open_website: (a) => ({ type: "open_url", url: a.url ?? "" }),
  web_search: (a) => ({ type: "search_web", query: a.query ?? "" }),
  read_webpage: (a) => ({ type: "read_webpage", url: a.url ?? "" }),
  set_volume: (a) => ({ type: "set_volume", level: a.level }),
  device_control: (a) => ({ type: "device", do: a.action ?? "", value: a.value }),
  send_message: (a) => ({
    type: "message",
    to: a.to ?? "",
    text: a.text ?? "",
    app: a.app ?? "whatsapp",
  }),
  call_contact: (a) => ({
    type: "call",
    to: a.to ?? "",
    app: a.app === "whatsapp" ? "whatsapp" : "phone",
    video: a.video === true,
  }),
  navigate_to: (a) => ({ type: "navigate", destination: a.destination ?? "", mode: a.mode ?? "" }),
  play_media: (a) => ({ type: "play_media", query: a.query ?? "", app: a.app ?? "" }),
  read_notifications: (a) => ({ type: "notifications", app: a.app ?? "", from: a.from ?? "" }),
  open_saved_file: (a) => ({ type: "open_file", target: a.name ?? "" }),
  make_qr_code: (a) => ({ type: "qr_code", text: a.text ?? "" }),
  generate_image: (a) => ({ type: "generate_image", prompt: a.prompt ?? "" }),
  record: (a) => ({ type: "record", media: a.media ?? "screen", do: a.action ?? "start" }),
  control_interface: (a) => ({ type: "ui", do: a.action ?? "" }),
  clear_conversation: () => ({ type: "ui", do: "clear_chat" }),
  make_artifact: (a) => ({
    type: "artifact",
    kind: a.kind ?? "",
    title: a.title ?? "",
    request: a.request ?? "",
    language: a.language ?? "",
    edit_id: a.edit_id ?? "",
  }),
  read_file: (a) => ({ type: "read_file", path: a.path ?? "" }),
  list_directory: (a) => ({ type: "list_dir", path: a.path ?? "" }),
  remember_fact: (a) => ({ type: "remember", text: a.text ?? "" }),
  forget_fact: (a) => ({ type: "forget", text: a.text ?? "" }),
  read_clipboard: () => ({ type: "clipboard" }),
  manage_routine: (a) => ({
    type: "routine",
    do: a.action ?? "list",
    time: a.time ?? "",
    days: a.days ?? "daily",
    name: a.name ?? "",
    prompt: a.prompt ?? "",
    match: a.name ?? a.prompt ?? "",
  }),
  get_weather: () => ({ type: "weather" }),
  find_places: (a) => ({ type: "places", query: a.query ?? "" }),
  get_directions: (a) => ({ type: "directions", destination: a.destination ?? "" }),
  set_my_location: (a) => ({ type: "set_location", do: a.action ?? "set", place: a.place ?? "" }),
  get_news: (a) => ({ type: "news", topic: a.topic ?? "" }),
  set_reminder: (a) => ({ type: "reminder", when: a.when ?? "", text: a.text ?? "" }),
  set_timer: (a) => ({
    type: "clock",
    do: "timer",
    seconds: Number(a.seconds ?? 0),
    label: a.label ?? "",
  }),
  set_alarm: (a) => ({
    type: "clock",
    do: "alarm",
    hour: Number(a.hour ?? -1),
    minute: Number(a.minute ?? 0),
    label: a.label ?? "",
    days: a.days ?? "",
  }),
  manage_clock: (a) => ({ type: "clock", do: a.action ?? "show_alarms" }),
  manage_playbook: (a) => ({
    type: "playbook",
    do: a.action ?? "list",
    name: a.name ?? "",
    steps: a.steps ?? "",
    triggers: a.triggers ?? "",
    query: a.name ?? "",
  }),
  customize_screen: (a) => ({
    type: "screen",
    do: a.action ?? "",
    value: a.value ?? "",
    panel: a.panel ?? "",
    direction: a.direction ?? "",
  }),
  manage_schedule: (a) => ({
    type: "schedule",
    do: a.action ?? "get",
    day: a.day ?? "",
    time: a.time ?? "",
    task: a.task ?? "",
    match: a.task ?? "",
    new_time: a.new_time ?? "",
    new_task: a.new_task ?? "",
  }),
  get_time: () => ({ type: "time" }),
  get_day: () => ({ type: "day" }),
  // Android-specific
  phone_task: (a) => ({
    type: "phone_task",
    goal: a.goal ?? "",
    stayInApp: a.stay_in_app === true,
  }),
  enable_phone_control: () => ({ type: "open_a11y_settings" }),
  pc_task: (a) => ({
    type: "pc_task",
    goal: a.goal ?? "",
    kind: a.kind === "computer" ? "computer" : "browser",
  }),
  pc_screenshot: () => ({ type: "pc_task", goal: "take a screenshot", kind: "computer" }),
  wake_pc: () => ({ type: "wake_pc" }),
  tv_control: (a) => ({
    type: "tv_control",
    do: a.action ?? "",
    // Live (desktop, then replay.test.ts): a model names the app to open in "app".
    target: a.target || (a.action === "open_app" ? (a.app ?? "") : ""),
    app: a.app ?? "netflix",
    season: Number(a.season ?? 0),
    episode: Number(a.episode ?? 0),
  }),
};

/** Lower a tool call to one internal ActionSpec. Port of `to_spec()`. */
export function toSpec(name: string, args?: Record<string, unknown>): ActionSpec {
  const a = args ?? {};
  if (!Object.hasOwn(SPEC, name)) throw new Error("Unknown tool name.");
  return SPEC[name]!(a);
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
// round trip. Mirrors the desktop's llm/live_tools.py GROUPS (2026-10-19).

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
    done: {
      type: "boolean",
      description:
        "True if the text says something was done or changed (sent, set, switched, opened, " +
        "turned on or off…); false for answers, questions and refusals.",
    },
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

export const TOOL_GROUPS: Record<string, { blurb: string; tools: string[]; cue: RegExp }> = {
  files: {
    blurb: "files and the clipboard: read a file, list a folder, open a saved file",
    tools: ["read_file", "list_directory", "open_saved_file", "read_clipboard"],
    cue: /\b(files?|folders?|director(?:y|ies)|documents?|downloads|clipboard|copied|paste|saved|read (?:the|my|this|that))\b/i,
  },
  places: {
    blurb: "nearby places, directions and distances, pinning the user's location",
    tools: ["find_places", "get_directions", "set_my_location"],
    cue: /\b(near(?:by|est)?|closest|around here|directions?|how far|distance|route|restaurants?|caf[eé]s?|coffee|bakery|pharmacy|atm|hotels?|petrol|fuel|mall|airport|station|where am i|my location|i'?m (?:in|at|near)|i am (?:in|at|near)|pin)\b/i,
  },
  media: {
    blurb: "screenshots, QR codes, generating images",
    tools: ["take_screenshot", "make_qr_code", "generate_image"],
    cue: /\b(record(?:ing)?|screenshot|screen ?shot|qr|image|picture|draw(?:ing)?|logo|wallpaper|illustration|generate)\b/i,
  },
  planner: {
    blurb: "the agenda, routines, playbooks, and listing or cancelling alarms and timers",
    tools: ["manage_schedule", "manage_routine", "manage_playbook", "manage_clock"],
    cue: /\b(schedule|agenda|calendar|meeting|appointment|routines?|playbooks?|every (?:day|morning|evening|night|week|weekday)|each (?:day|morning)|daily|weekdays?|weekends?|teach|recipe|alarms|timers|cancel|delete|dismiss|snooze|(?:stop|end|turn off|silence) (?:the |my |that )?(?:timer|alarm)|time left|how long left|(?:am i|are we) (?:free|busy)|what do i have|(?:get|come|arrive|i'?m) home|whenever i)\b/i,
  },
  hud: {
    blurb: "JARVIS's own screen: theme, background, panels, opening its views, clearing the chat",
    tools: ["customize_screen", "control_interface", "clear_conversation"],
    cue: /\b(theme|colou?r|background|panels?|hud|layout|density|compact|interface|clear|reset|minimi[sz]e|expand|collapse|settings|memory|customi[sz]e|conversation mode|mute|unmute|new chat)\b/i,
  },
  create: {
    blurb:
      "making a web page that runs (an app, game, calculator), a document or code, to open and share",
    tools: ["make_artifact"],
    cue: /\b(apps?|web ?pages?|websites?|html|css|javascript|code|scripts?|programs?|games?|calculators?|quiz(?:zes)?|documents?|docs?|essays?|reports?|letters?|notes|study (?:sheet|guide)|cheat ?sheet|artifacts?|python|java|c\+\+)\b/i,
  },
  web: {
    blurb: "reading a web page's text (research: the sources a search found)",
    tools: ["read_webpage"],
    cue: /\b(research|deep[- ]dive|investigate|look into|sources?|articles?|read (?:the |this |that )?(?:page|site|link|website)|https?:\/\/)/i,
  },
  system: {
    blurb: "news headlines, the time or date, forgetting a remembered fact",
    tools: ["get_news", "get_time", "get_day", "forget_fact"],
    cue: /\b(news|headlines|time|date|what day|forget)\b/i,
  },
};

const GROUP_OF = new Map(
  Object.entries(TOOL_GROUPS).flatMap(([g, { tools }]) => tools.map((t) => [t, g] as const)),
);

/** The group a tool belongs to; undefined for a CORE tool. */
export function groupOf(tool: string): string | undefined {
  return GROUP_OF.get(tool);
}

/** The groups a request's own words point at. */
export function groupsFor(text: string): Set<string> {
  return new Set(Object.keys(TOOL_GROUPS).filter((g) => TOOL_GROUPS[g]!.cue.test(text ?? "")));
}

/** The groups the last two answers called tools from, read from their saved traces, so a
 *  follow-up ("make its button blue") keeps the tools it just had, after a restart too. */
export function recentToolGroups(history: ChatMessage[]): string[] {
  return history
    .filter((m) => m.role === "assistant")
    .slice(-2)
    .flatMap((m) => (m.trace ?? []).map((t) => groupOf(t.name)))
    .filter((g): g is string => Boolean(g));
}

/** Group names out of a load_tools call: a list, or one name / a comma list. */
export function requestedGroups(args: Record<string, unknown> | undefined): string[] {
  const raw = args?.groups ?? args?.group;
  const items = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  return items.map((g) => String(g).trim().toLowerCase()).filter((g) => g in TOOL_GROUPS);
}

/** This turn's palette: CORE, the active groups, and load_tools for what's left out. */
export function turnPalette(full: ToolDeclaration[], active: Set<string>): ToolDeclaration[] {
  const out = full.filter((d) => {
    const g = groupOf(d.name);
    return !g || active.has(g);
  });
  const missing = Object.keys(TOOL_GROUPS).filter(
    (g) => !active.has(g) && full.some((d) => groupOf(d.name) === g),
  );
  if (missing.length) {
    out.push(
      fn(
        LOAD_TOOLS,
        "Some of your tools aren't loaded this turn. If the request needs one, call this FIRST " +
          "with its group, then use the tool. Groups: " +
          missing.map((g) => `${g} = ${TOOL_GROUPS[g]!.blurb}`).join("; ") +
          ".",
        { groups: str("The group name(s), comma-separated: " + missing.join(", ") + ".") },
        ["groups"],
      ),
    );
  }
  return out;
}
