/**
 * Declarations for the native Android tools: apps, volume, the one-step DirectActions
 * (device control, messages, calls, navigation, media, notifications), files and the
 * clipboard — plus the on-phone operator (`phone_task`) and its accessibility shortcut.
 */

import type { ToolDeclaration } from "../../types";
import { fn, int, str } from "./helpers";

/** Every `device_control` action; each has its branch in DirectActions.device
 *  (Kotlin) — registry.test.ts reads that file and fails on any that's missing. */
export const DEVICE_ACTIONS = [
  "flashlight_on",
  "flashlight_off",
  "dnd_on",
  "dnd_off",
  "ringer_normal",
  "ringer_vibrate",
  "ringer_silent",
  "media_play",
  "media_pause",
  "media_play_pause",
  "media_next",
  "media_previous",
  "volume_up",
  "volume_down",
  "mute",
  "brightness",
  "auto_rotate_on",
  "auto_rotate_off",
  "lock_screen",
];

/** The native Android tools, in palette order (platform/ Kotlin plugins + DirectActions.kt). */
export function nativeTools(): ToolDeclaration[] {
  return [
    // ── Native-API tools (Kotlin plugins, see platform/) ──
    fn(
      "take_screenshot",
      "Capture a screenshot and look at it (useful to see what is on the screen right now).",
    ),
    fn(
      "open_application",
      "Open / launch an app by name.",
      { name: str("App to open, e.g. 'whatsapp', 'maps'.") },
      ["name"],
    ),
    fn("close_application", "Close a running app by name.", { name: str("App to close.") }, [
      "name",
    ]),
    fn("open_website", "Open a URL.", { url: str("The full URL or domain.") }, ["url"]),
    fn(
      "set_volume",
      "Set the media volume (0–100).",
      { level: int("Volume from 0 to 100.", 0, 100) },
      ["level"],
    ),
    // ── One-step phone actions (DirectActions.kt). Each reports the state Android
    // reads back afterwards, so prefer these to phone_task whenever one fits. ──
    fn(
      "device_control",
      "Control the phone directly, in one step: flashlight, Do Not Disturb, ringer " +
        "(normal/vibrate/silent), media playback (play/pause/next/previous track in " +
        "whatever app is playing), media volume steps or mute, screen brightness, " +
        "auto-rotate, lock the screen. Wi-Fi, Bluetooth, mobile data, airplane mode, " +
        "hotspot and battery saver are NOT here (Android doesn't let apps switch them): " +
        "use phone_task for those.",
      {
        action: str("What to do.", DEVICE_ACTIONS),
        value: int(
          "brightness: 0-100, or -1 for auto-brightness. volume_up/volume_down: how many " +
            "steps (default 1). Otherwise omit.",
          -1,
          100,
        ),
      },
      ["action"],
    ),
    fn(
      "send_message",
      "Send a message to someone, or reply to their message/notification, by contact " +
        "name or number (a reply goes through the notification when one is showing, so " +
        "nothing opens). WhatsApp unless the user " +
        "says text/SMS or names another app. Call it straight away — don't ask in chat " +
        "first: JARVIS shows its own on-screen confirmation with the exact person, number " +
        "and text. Other apps (Telegram, Instagram…) only work as a reply to a " +
        "notification from that person.",
      {
        to: str("Who: the contact's name as the user said it, or a phone number."),
        text: str("The exact message to send."),
        app: str("Which app: 'whatsapp' (default), 'sms', or another messaging app's name."),
      },
      ["to", "text"],
    ),
    fn(
      "call_contact",
      "Call a contact (by name) or a number: a phone call, or a WhatsApp voice/video " +
        "call. Call it straight away: JARVIS shows its own on-screen confirmation first.",
      {
        to: str("Who: the contact's name, or a phone number."),
        app: str("'phone' (default) or 'whatsapp'.", ["phone", "whatsapp"]),
        video: {
          type: "boolean" as const,
          description: "WhatsApp only: true for a video call.",
        },
      },
      ["to"],
    ),
    fn(
      "navigate_to",
      "Start turn-by-turn navigation in Google Maps to a place, in one step.",
      {
        destination: str("Where to: an address or place name."),
        mode: str("How: driving (default), walking or bicycling.", [
          "driving",
          "walking",
          "bicycling",
        ]),
      },
      ["destination"],
    ),
    fn(
      "play_media",
      "Play a song, artist, album or playlist on Spotify or YouTube Music, in one step. " +
        "Reports whether audio actually started.",
      {
        query: str("What to play, e.g. 'Back in Black by AC/DC'."),
        app: str("Which app. Omit for whichever is installed (Spotify first).", [
          "spotify",
          "youtube_music",
        ]),
      },
      ["query"],
    ),
    fn(
      "read_notifications",
      "Read the notifications showing on the phone (new messages, alerts), optionally " +
        "only from one app or one person. Verification codes are hidden.",
      {
        app: str("Only this app, e.g. 'WhatsApp' (optional)."),
        from: str("Only from this person or chat (optional)."),
      },
    ),
    fn(
      "open_saved_file",
      "Open a file JARVIS saved (recording, screenshot, QR…).",
      { name: str("Which saved file.") },
      ["name"],
    ),
    fn("read_clipboard", "Read what the user has copied."),
    fn(
      "read_file",
      "Read a text file the user grants access to.",
      { path: str("Path or name of the file.") },
      ["path"],
    ),
    fn(
      "list_directory",
      "List a directory the user grants access to.",
      { path: str("Path of the directory.") },
      ["path"],
    ),
  ];
}

/** On-phone app control (Phase 2 — AccessibilityService). */
export function phoneControlTools(): ToolDeclaration[] {
  return [
    // ── On-phone app control (Phase 2 — AccessibilityService) ──
    fn(
      "phone_task",
      "Do a WHOLE task in a phone app via the silent on-phone operator (it can " +
        "open apps, read the screen, tap, type, scroll). Give the complete goal, including " +
        "every value the user wants reported. For a lookup, request the actual answer, " +
        "not just opening its settings page. A request gets ONE phone_task: put every part " +
        "of it that needs one into that goal, in the user's order ('turn on Wi-Fi, then " +
        "Bluetooth'); a second is refused. Parts the one-step tools cover (torch, DND, " +
        "volume, alarms, timers, messages) go to those tools, not into the goal. After it " +
        "succeeds, use its answer and findings instead of launching it again.",
      {
        goal: str(
          "The whole task, every phone part of the request in order, e.g. 'open WhatsApp and " +
            "message X'.",
        ),
        stay_in_app: {
          type: "boolean" as const,
          description:
            "true when the user wants to END UP in that app — media playing, a chat or " +
            "page left open to look at — and nothing else in the request comes after it. " +
            "Omit or false when they want something found, checked or done and reported " +
            "back, or when another step follows: JARVIS then returns to the front and " +
            "tells them the result.",
        },
      },
      ["goal"],
    ),
    fn(
      "enable_phone_control",
      "Open Android's Accessibility settings so the user can switch JARVIS on for " +
        "on-phone app control. Use when phone control is off or the user asks to enable it.",
    ),
  ];
}
