/**
 * The brain-local tools: memory, time, artifacts, reminders, clock, routines, playbooks,
 * the agenda, and JARVIS's own HUD / interface.
 */

import { hasTimetable } from "../../study/store";
import { bool, DAY_NAMES, int, list, str, WEEKDAYS, type ToolDef } from "./define";
import {
  BACKGROUND_IDS,
  DENSITY_IDS,
  PANEL_IDS,
  SCREEN_PRESETS,
  THEMES,
} from "../../mobile/screenConfig";

export const BRAIN_TOOLS: ToolDef[] = [
  // ── Brain-local tools (memory, schedule, time, chat) ──
  {
    name: "remember_fact",
    description: "Remember a durable fact about the user (third person).",
    params: { text: str("The fact to remember.") },
    required: ["text"],
    lower: (a) => ({ type: "remember", text: a.text ?? "" }),
  },
  {
    name: "forget_fact",
    description: "Forget facts matching text, or 'everything'.",
    params: { text: str("Text to match, or 'everything'.") },
    required: ["text"],
    group: "system",
    lower: (a) => ({ type: "forget", text: a.text ?? "" }),
  },
  {
    name: "clear_conversation",
    description: "Clear the chat log and start fresh.",
    group: "hud",
    lower: () => ({ type: "ui", do: "clear_chat" }),
  },
  {
    name: "make_artifact",
    description:
      "Make something the user can open, keep and share, shown as a card in the chat: a web " +
      "page that runs (an app, game, calculator, quiz, chart, landing page: HTML/CSS/JS; " +
      "'HTML code for X' is a page too, so it can be run), a document (notes, an essay, a " +
      "report, a letter, a study sheet) or code in any language (shown, not run; HTML or " +
      "SVG code also gets a Preview). Use it when the user asks for one of these to be made or written, or " +
      "to change one made earlier (pass its edit_id). Short answers (a poem, a paragraph, a " +
      "one-line command) go in reply instead. A separate writer makes it from your request " +
      "alone, so put everything it needs there. Don't repeat the content in reply afterwards: " +
      "the card shows it. For a small change to one made earlier (a word, a line, a section), " +
      "the editor's edit_artifact is quicker and keeps the rest as it is.",
    params: {
      kind: str("What to make.", ["page", "doc", "code"]),
      title: str("A short name, e.g. 'Tip calculator'."),
      request: str(
        "Everything the writer needs: what it is, what it must do or say, and any facts, " +
          "text, numbers or style from the conversation. For a change: what to change.",
      ),
      language: str("For code: the programming language, e.g. 'python'."),
      edit_id: str(
        "To change an artifact made earlier: the id from its result, e.g. 'lq3x9a2b'. Omit to " +
          "make a new one.",
      ),
    },
    required: ["kind", "title", "request"],
    group: "create",
    lower: (a) => ({
      type: "artifact",
      kind: a.kind ?? "",
      title: a.title ?? "",
      request: a.request ?? "",
      language: a.language ?? "",
      edit_id: a.edit_id ?? "",
    }),
  },
  {
    name: "edit_artifact",
    description:
      "The editor for an artifact made earlier (document, web page or code): read its text, " +
      "or change one exact part of it in place. Quicker than make_artifact's full rewrite, " +
      "and everything else stays word for word. You haven't seen its text: read it first. " +
      "Each change is a new version the user can step back from. Several changes: one call " +
      "each.",
    params: {
      action: str("read: get its text. change: replace find with text.", ["read", "change"]),
      id: str(
        "Its id from when it was made, e.g. 'lq3x9a2b'. Omit for the one open on the screen.",
      ),
      find: str(
        "For change: the exact text to replace, copied from what you read, with enough " +
          "words around it to occur only once. Empty: add text at the end.",
      ),
      text: str("For change: what replaces find (Markdown in a document). Empty deletes find."),
      from: int("For read: the character to start from, to read on in a long one.", 0),
    },
    required: ["action"],
    // Never preloaded by the request's words: only load_tools brings the editor in.
    group: "editor",
    lower: (a) => ({
      type: "edit_artifact",
      do: a.action ?? "read",
      id: a.id ?? "",
      find: a.find ?? "",
      text: a.text ?? "",
      from: Number(a.from ?? 0),
    }),
  },
  {
    name: "get_time",
    description: "Tell the user the current time.",
    group: "system",
    lower: () => ({ type: "time" }),
  },
  {
    name: "get_day",
    description: "Tell the user today's date / day of week.",
    group: "system",
    lower: () => ({ type: "day" }),
  },
  {
    name: "set_reminder",
    description:
      "Remind the user of something. Adds it to the agenda AND sets a matching timer or " +
      "alarm in the phone's Clock app, or for a time on a later day, a JARVIS notification " +
      "at that moment. Give in_seconds for 'in 10 minutes', or time (and date for a later " +
      "day) for 'at 3pm'. For a plain countdown with nothing to remind ('5 minute timer') " +
      "use set_timer instead.",
    params: {
      text: str("What to remind the user about."),
      in_seconds: int("Seconds from now, for a reminder 'in' some time (up to a day).", 1, 86_400),
      time: str("Time of day, 24-hour HH:MM, for a reminder 'at' a time."),
      date: str("Date, YYYY-MM-DD, when the time is on a later day (TODAY gives today's)."),
    },
    required: ["text"],
    native: true,
    lower: (a) => ({
      type: "reminder",
      text: a.text ?? "",
      in_seconds: a.in_seconds,
      time: a.time,
      date: a.date,
    }),
  },
  {
    name: "set_timer",
    description: "Start a countdown timer in the phone's Clock app.",
    params: {
      seconds: int("Length of the timer in seconds.", 1),
      label: str("What the timer is for (optional)."),
    },
    required: ["seconds"],
    native: true,
    lower: (a) => ({
      type: "clock",
      do: "timer",
      seconds: Number(a.seconds ?? 0),
      label: a.label ?? "",
    }),
  },
  {
    name: "set_alarm",
    description: "Set an alarm in the phone's Clock app at a time of day.",
    params: {
      hour: int("Hour of day, 0-23.", 0, 23),
      minute: int("Minute, 0-59.", 0, 59),
      label: str("What the alarm is for (optional)."),
      days: list("The days it repeats on. Omit for a one-off alarm.", 7, WEEKDAYS),
    },
    required: ["hour", "minute"],
    native: true,
    lower: (a) => ({
      type: "clock",
      do: "alarm",
      hour: Number(a.hour ?? -1),
      minute: Number(a.minute ?? 0),
      label: a.label ?? "",
      days: a.days ?? [],
    }),
  },
  {
    name: "manage_clock",
    description: "Open the Clock app's alarm or timer list, or stop a running timer.",
    params: { action: str("What to do.", ["show_alarms", "show_timers", "dismiss_timer"]) },
    required: ["action"],
    group: "planner",
    native: true,
    lower: (a) => ({ type: "clock", do: a.action ?? "show_alarms" }),
  },
  {
    name: "manage_routine",
    description:
      'Save, run, list or remove a named routine: steps JARVIS actually carries out ("my bedtime routine", "morning briefing"), optionally at a set time. Use this, not manage_playbook, when the steps should be DONE. For \'run\', do each returned step with your tools and report the real results.',
    params: {
      action: str("What to do.", ["add", "run", "list", "remove"]),
      name: str("The routine's name."),
      prompt: str(
        "For 'add': the steps in plain English, e.g. 'give me the weather, today's agenda and top news'.",
      ),
      time: str(
        "For 'add': 24-hour HH:MM to run it automatically. Omit for a routine that only runs when asked.",
      ),
      at_home: bool("For 'add': run it when the user gets home, instead of at a time."),
      days: list("For 'add' with a time: the days it runs on. Omit for every day.", 7, WEEKDAYS),
    },
    required: ["action"],
    group: "planner",
    lower: (a) => ({
      type: "routine",
      do: a.action ?? "list",
      time: a.time ?? "",
      at_home: a.at_home === true,
      days: a.days ?? [],
      name: a.name ?? "",
      prompt: a.prompt ?? "",
      match: a.name ?? a.prompt ?? "",
    }),
  },
  {
    name: "manage_standing_reminder",
    description:
      "Remind the user of something when an EVENT happens, not at a time: when they get home, when a person messages them, when they next mention a subject, or when a routine runs ('next time I'm home remind me to…', 'when Mum messages, tell me to ask about Sunday'). For a clock time use set_reminder instead. 'cancel' only when the user asks to cancel one.",
    params: {
      action: str("What to do.", ["add", "list", "cancel"]),
      remind: str("For 'add': what to remind them of, in their words."),
      when: str("For 'add': the event to wait for.", ["home", "message", "mention", "routine"]),
      from: str("For when='message': the person, exactly as the user named them."),
      about: list(
        "For when='mention': the keywords or short phrases to listen for, one per item, in the user's language, with the other forms they might say (['pharmacy', 'pharmacies', 'chemist']). Any one of them fires it.",
        6,
      ),
      routine: str("For when='routine': the routine's name."),
      times: int("For 'add': how many times to remind them; 1 for 'next time'. Omit for 3.", 1, 10),
      match: str("For 'cancel': words from the reminder or its event."),
      all: bool("For 'cancel': cancel every standing reminder (only when the user asks)."),
    },
    required: ["action"],
    group: "planner",
    lower: (a) => ({
      type: "intent",
      do: a.action ?? "list",
      remind: a.remind ?? "",
      when: a.when ?? null,
      from: a.from ?? "",
      about: a.about ?? [],
      routine: a.routine ?? "",
      times: a.times ?? null,
      match: a.match ?? "",
      all: a.all === true,
    }),
  },
  {
    name: "manage_mission",
    description:
      "A mission: a goal JARVIS checks on once a day for days or weeks, with the app closed, by READING only ('every evening read the coaching group's messages and tell me if the timetable changed', 'keep an eye on my calendar and the landlord's messages until the repair is booked'). Each check reads the messages it names (from one app/person/keywords, as the phone logged them) and/or the calendar, makes one model call and notifies the user. It never sends, replies, taps or changes anything; it can't search the web. 'add' without confirmed only previews: tell the user what it will read and when, and call 'add' again with confirmed true only after they say yes. 'stop' only when the user asks.",
    params: {
      action: str("What to do.", ["add", "list", "stop"]),
      objective: str("For 'add': what to keep an eye on, in the user's words."),
      success: str("For 'add': when it's done, if the user said (optional)."),
      time: str("For 'add': the daily check, 24-hour HH:MM; 20:00 if the user gave no time."),
      days: list("For 'add': the days it checks on. Omit for every day.", 7, WEEKDAYS),
      app: str("For 'add': the app whose messages it reads, e.g. 'WhatsApp' (optional)."),
      from: str("For 'add': the chat or person whose messages it reads, as the user named them."),
      keywords: list(
        "For 'add': words a message must contain to count, one per item, with their other forms (optional).",
        6,
      ),
      calendar: bool("For 'add': also read the calendar for today and tomorrow."),
      until: str("For 'add': the last day it checks, YYYY-MM-DD. Omit for 30 days."),
      confirmed: bool("For 'add': true only after the user has said yes to the preview."),
      match: str("For 'stop': words from the mission's objective."),
    },
    required: ["action"],
    group: "planner",
    native: true,
    lower: (a) => ({
      type: "mission",
      do: a.action === "add" && a.confirmed !== true ? "preview" : (a.action ?? "list"),
      objective: a.objective ?? "",
      success: a.success ?? "",
      time: a.time ?? "",
      days: a.days ?? [],
      app: a.app ?? "",
      from: a.from ?? "",
      keywords: a.keywords ?? [],
      calendar: a.calendar === true,
      until: a.until ?? "",
      match: a.match ?? "",
    }),
  },
  {
    name: "manage_playbook",
    description:
      "Save a named prose reference draft, or list/remove playbooks. Never runs a playbook: to run one the user taught by showing, use run_workflow (see PLAYBOOKS). Prose drafts are disabled and never executable.",
    params: {
      action: str("What to do.", ["add", "list", "remove"]),
      name: str("The playbook's name."),
      steps: str("Reference notes in plain English (for 'add'); never replayed as actions."),
      triggers: list("Phrases that should bring it up, one per item (optional).", 12),
    },
    required: ["action"],
    group: "planner",
    lower: (a) => ({
      type: "playbook",
      do: a.action ?? "list",
      name: a.name ?? "",
      steps: a.steps ?? "",
      triggers: a.triggers ?? [],
      query: a.name ?? "",
    }),
  },
  {
    name: "manage_schedule",
    description: "Get/add/edit/remove items in the user's daily agenda.",
    params: {
      action: str("What to do.", ["get", "add", "edit", "remove", "clear"]),
      day: str("Which day (defaults to today).", ["today", "tomorrow", ...DAY_NAMES]),
      time: str("Time of the item, 24-hour HH:MM (for add)."),
      task: str("The task text (add; or match for edit/remove)."),
      new_time: str("New time when editing, 24-hour HH:MM."),
      new_task: str("New task text when editing."),
    },
    required: ["action"],
    group: "planner",
    lower: (a) => ({
      type: "schedule",
      do: a.action ?? "get",
      day: a.day ?? "",
      time: a.time ?? "",
      task: a.task ?? "",
      match: a.task ?? "",
      new_time: a.new_time ?? "",
      new_task: a.new_task ?? "",
    }),
  },
  {
    name: "class_timetable",
    description:
      "Read the user's class timetable (added from their coaching's PDF): a day's lectures and " +
      "tests, the next test, the topics taught since the last test, when doubts can be asked, and " +
      "which topics the user said were shaky or lost. Reading only: lectures are changed with " +
      "manage_schedule, a new timetable is added in Today ▸ Timetable.",
    params: {
      about: str("What to read.", ["day", "next_test", "topics", "doubts", "weak"]),
      day: str("For day and doubts: which day (defaults to today).", [
        "today",
        "tomorrow",
        ...DAY_NAMES,
      ]),
      who: str("For doubts: only this subject or teacher (optional)."),
    },
    required: ["about"],
    group: "planner",
    offered: () => hasTimetable(),
    lower: (a) => ({
      type: "timetable",
      about: a.about ?? "day",
      day: a.day ?? "today",
      who: a.who ?? "",
    }),
  },
  {
    name: "customize_screen",
    description: "Restyle/rearrange the HUD on request.",
    params: {
      action: str("What to change.", [
        "set_theme",
        "set_style",
        "set_background",
        "set_density",
        "show_panel",
        "hide_panel",
        "show_all",
        "hide_all",
        "toggle_panel",
        "move_panel",
        "reset",
      ]),
      colour: str("For set_theme: a theme colour.", Object.keys(THEMES)),
      hex: str("For set_theme: a colour no theme has, as #RRGGBB."),
      style: str(
        "For set_style: a built-in look ('ironman' is the Iron Man one).",
        Object.keys(SCREEN_PRESETS),
      ),
      preset: str("For set_style: the name of a theme the user saved."),
      background: str("For set_background.", BACKGROUND_IDS),
      density: str("For set_density.", DENSITY_IDS),
      panel: str("For show/hide/toggle/move_panel: which card.", PANEL_IDS),
      direction: str("For move_panel.", ["up", "down", "left", "right"]),
    },
    required: ["action"],
    group: "hud",
    lower: (a) => ({
      type: "screen",
      do: a.action ?? "",
      colour: a.colour ?? "",
      hex: a.hex ?? "",
      style: a.style ?? "",
      preset: a.preset ?? "",
      background: a.background ?? "",
      density: a.density ?? "",
      panel: a.panel ?? "",
      direction: a.direction ?? "",
    }),
  },
  {
    name: "control_interface",
    description:
      "Operate JARVIS's OWN app screen — open/close its panels and toggle its " +
      "controls. Use THIS (not phone_task) for anything inside the JARVIS app.",
    params: {
      action: str("What to do in the JARVIS interface.", [
        "open_chat",
        "close_chat",
        "open_settings",
        "close_settings",
        "open_memory",
        "close_memory",
        "open_activity",
        "close_activity",
        "open_customize",
        "close_customize",
        "open_remote",
        "close_remote",
        "listen",
        "stop_speaking",
        "mute",
        "unmute",
        "conversation_mode_on",
        "conversation_mode_off",
        "new_conversation",
        "clear_chat",
        "expand_all",
        "collapse_all",
      ]),
    },
    required: ["action"],
    group: "hud",
    lower: (a) => ({ type: "ui", do: a.action ?? "" }),
  },
];
