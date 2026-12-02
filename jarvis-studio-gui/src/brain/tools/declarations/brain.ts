/**
 * Declarations for the brain-local tools: memory, time, artifacts, reminders, clock,
 * routines, playbooks, the agenda, and JARVIS's own HUD / interface.
 */

import type { ToolDeclaration } from "../../types";
import { fn, int, str } from "./helpers";

export function brainTools(): ToolDeclaration[] {
  return [
    // ── Brain-local tools (memory, schedule, time, chat) ──
    fn(
      "remember_fact",
      "Remember a durable fact about the user (third person).",
      { text: str("The fact to remember.") },
      ["text"],
    ),
    fn(
      "forget_fact",
      "Forget facts matching text, or 'everything'.",
      { text: str("Text to match, or 'everything'.") },
      ["text"],
    ),
    fn("clear_conversation", "Clear the chat log and start fresh."),
    fn(
      "make_artifact",
      "Make something the user can open, keep and share, shown as a card in the chat: a web " +
        "page that runs (an app, game, calculator, quiz, chart, landing page: HTML/CSS/JS; " +
        "'HTML code for X' is a page too, so it can be run), a document (notes, an essay, a " +
        "report, a letter, a study sheet) or code in any language (shown, not run; HTML or " +
        "SVG code also gets a Preview). Use it when the user asks for one of these to be made or written, or " +
        "to change one made earlier (pass its edit_id). Short answers (a poem, a paragraph, a " +
        "one-line command) go in reply instead. A separate writer makes it from your request " +
        "alone, so put everything it needs there. Don't repeat the content in reply afterwards: " +
        "the card shows it.",
      {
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
      ["kind", "title", "request"],
    ),
    fn("get_time", "Tell the user the current time."),
    fn("get_day", "Tell the user today's date / day of week."),
    fn(
      "set_reminder",
      "Remind the user of something at a wall-clock time. Adds it to the agenda AND " +
        "sets a matching alarm in the phone's Clock app. For a plain countdown " +
        "('5 minute timer') use set_timer instead.",
      {
        when: str("When to fire, e.g. 'in 10 minutes', 'at 3pm'."),
        text: str("What to remind the user about."),
      },
      ["when", "text"],
    ),
    fn(
      "set_timer",
      "Start a countdown timer in the phone's Clock app.",
      {
        seconds: int("Length of the timer in seconds.", 1),
        label: str("What the timer is for (optional)."),
      },
      ["seconds"],
    ),
    fn(
      "set_alarm",
      "Set an alarm in the phone's Clock app at a time of day.",
      {
        hour: int("Hour of day, 0-23.", 0, 23),
        minute: int("Minute, 0-59.", 0, 59),
        label: str("What the alarm is for (optional)."),
        days: str("Repeat: 'daily', 'weekdays', 'weekends', or 'mon,wed,fri'. Omit for one-off."),
      },
      ["hour", "minute"],
    ),
    fn(
      "manage_clock",
      "Open the Clock app's alarm or timer list, or stop a running timer.",
      { action: str("What to do.", ["show_alarms", "show_timers", "dismiss_timer"]) },
      ["action"],
    ),
    fn(
      "manage_routine",
      'Save, run, list or remove a named routine: steps JARVIS actually carries out ("my bedtime routine", "morning briefing"), optionally at a set time. Use this, not manage_playbook, when the steps should be DONE. For \'run\', do each returned step with your tools and report the real results.',
      {
        action: str("What to do.", ["add", "run", "list", "remove"]),
        name: str("The routine's name."),
        prompt: str(
          "For 'add': the steps in plain English, e.g. 'give me the weather, today's agenda and top news'.",
        ),
        time: str(
          "For 'add': time of day to run it automatically, or 'home' to run it when the user gets home. Omit for a routine that only runs when asked.",
        ),
        days: str("For 'add' with a time: 'daily', 'weekdays', 'weekends', or 'mon,wed,fri'."),
      },
      ["action"],
    ),
    fn(
      "manage_playbook",
      "Save a named prose reference draft, or list/remove playbooks. Prose drafts are disabled and never executable.",
      {
        action: str("What to do.", ["add", "list", "remove"]),
        name: str("The playbook's name."),
        steps: str("Reference notes in plain English (for 'add'); never replayed as actions."),
        triggers: str("Comma-separated trigger phrases (optional)."),
      },
      ["action"],
    ),
    fn(
      "manage_schedule",
      "Get/add/edit/remove items in the user's daily agenda.",
      {
        action: str("What to do.", ["get", "add", "edit", "remove", "clear"]),
        day: str("Which day (defaults to today)."),
        time: str("Time of the item (for add/edit)."),
        task: str("The task text (add; or match for edit/remove)."),
        new_time: str("New time when editing."),
        new_task: str("New task text when editing."),
      },
      ["action"],
    ),
    fn(
      "customize_screen",
      "Restyle/rearrange the HUD on request.",
      {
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
        value: str(
          "New value: a colour, background (grid/solid/aurora/minimal/3d), density, or " +
            "style (modern / Iron Man / a saved theme's name).",
        ),
        panel: str("Panel name for show/hide/toggle/move."),
        direction: str("up/down/left/right for move_panel."),
      },
      ["action"],
    ),
    fn(
      "control_interface",
      "Operate JARVIS's OWN app screen — open/close its panels and toggle its " +
        "controls. Use THIS (not phone_task) for anything inside the JARVIS app.",
      {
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
      ["action"],
    ),
  ];
}
