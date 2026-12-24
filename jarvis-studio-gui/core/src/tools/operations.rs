//! Port of the decision half of `src/brain/tools/operations.ts`.
//!
//! `canonical` and `operationKey` stay in TypeScript on purpose: the key is a SHA-256
//! of `JSON.stringify(canonical(spec))` and is persisted in workflow journals on
//! phones, and that text depends on ICU `localeCompare` ordering of keys, NFC
//! normalisation and JavaScript's number formatting, none of which can be reproduced
//! byte-for-byte here without risking every stored journal.
//!
//! The functions take `spec.type` and `String(spec.do)` (the facade does the
//! stringification), plus whether `spec.do` was null/undefined, since the two callers
//! below treat that differently.

use crate::js;
use serde_json::Value;

/// Unknown action types are conservatively treated as effects. Reads may repeat.
///
/// `do_text` is `String(spec.do)`; `do_nullish` is `spec.do == null`.
pub fn has_side_effect(spec_type: &str, do_text: &str, do_nullish: bool) -> bool {
    if matches!(
        spec_type,
        "schedule" | "agenda" | "routine" | "playbook" | "intent"
    ) {
        let verb = if do_nullish { "get" } else { do_text };
        return !matches!(verb, "get" | "list" | "show");
    }
    if spec_type == "tv_control" {
        return !matches!(do_text, "status" | "look");
    }
    // Phone, PC and TV as one (remote/devices.rs): only the status reads.
    if spec_type == "devices" {
        return do_text != "status";
    }
    // A mission's preview saves nothing (manage_mission add without confirmed).
    if spec_type == "mission" {
        return !matches!(do_text, "list" | "preview");
    }
    // MCP on the phone (remote/mcp.rs): listing a server's tools is a read; a call is an
    // effect, since a may-change tool can't be told from a read by the spec alone.
    if spec_type == "mcp_tool" {
        return do_text != "list";
    }
    // A read again after a change must run again, not come back as the earlier one.
    if spec_type == "edit_artifact" {
        return do_text != "read";
    }
    !matches!(
        spec_type,
        "read_agent_result"
            | "check_action_outcome"
            | "consult_agent"
            | "weather"
            | "news"
            | "search_web"
            | "read_webpage"
            | "places"
            | "directions"
            | "clipboard"
            | "read_file"
            | "list_dir"
            | "time"
            | "day"
            | "notifications"
            | "missed"
            | "timetable"
            | "screenshot"
            // The PC's read-only tools (remote/pc_tools.rs): only reads are listed.
            | "pc_tool"
    )
}

/// May an information-only turn (a consultation, `deps.informationOnly`) run this? Only
/// reads of the web, the clock and what the user stored or granted: never a change, a
/// device read (the screen, notifications, the clipboard), a location lookup or another
/// consultation. Stricter than `!has_side_effect`.
///
/// `do_text` is `String(spec.do)`; `do_nullish` is `spec.do == null` (an agenda read).
pub fn information_only(spec_type: &str, do_text: &str, do_nullish: bool) -> bool {
    if spec_type == "schedule" {
        let verb = if do_nullish { "get" } else { do_text };
        return matches!(verb, "get" | "list" | "show");
    }
    matches!(
        spec_type,
        "read_agent_result"
            | "weather"
            | "news"
            | "search_web"
            | "read_webpage"
            | "time"
            | "day"
            | "timetable"
            | "read_file"
            | "list_dir"
    )
}

/// Re-applying an absolute state after a later mutation is a new operation.
pub fn sets_absolute_state(spec_type: &str, do_text: &str) -> bool {
    matches!(
        spec_type,
        "set_volume" | "open_app" | "close_app" | "open_url" | "screen"
    ) || (spec_type == "device"
        && matches!(
            do_text,
            "flashlight_on"
                | "flashlight_off"
                | "dnd_on"
                | "dnd_off"
                | "ringer_normal"
                | "ringer_vibrate"
                | "ringer_silent"
                | "media_play"
                | "media_pause"
                | "brightness"
                | "auto_rotate_on"
                | "auto_rotate_off"
                | "lock_screen"
        ))
}

/// What a retry of this effect would act on again, or `None` when that can't be told:
/// a phone or PC task can do anything, and an unknown type might.
///
/// An alarm at another time, a message to someone else or another switch is another
/// step, not a retry. A label, the wording of a message or the app it goes through
/// don't make it another one: "set it again, labelled" or "send it on SMS instead"
/// repeats the effect. A file and words to the same person are two things to send:
/// words never go with a file, so they need a message of their own.
fn effect_target(spec: &Value) -> Option<String> {
    let text = |key: &str| -> String {
        let raw = match spec.get(key) {
            Some(Value::String(s)) => s.to_lowercase(),
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Bool(b)) => b.to_string(),
            // A typed list (an alarm's days): the same days in any order are the same.
            Some(Value::Array(items)) => {
                let mut parts: Vec<String> = items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_lowercase)
                    .collect();
                parts.sort();
                parts.dedup();
                parts.join(",")
            }
            _ => String::new(),
        };
        raw.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    let ty = spec.get("type")?.as_str()?;
    let action = text("do");
    Some(match ty {
        "clock" => match action.as_str() {
            "alarm" => format!(
                "clock:alarm:{}:{}:{}",
                text("hour"),
                text("minute"),
                text("days")
            ),
            "timer" => format!("clock:timer:{}", text("seconds")),
            _ => format!("clock:{action}"),
        },
        "reminder" => format!(
            "reminder:{}:{}:{}",
            text("in_seconds"),
            text("time"),
            text("date")
        ),
        // A learned task is one fixed procedure in one app: running it again is the retry.
        "run_workflow" => format!("run_workflow:{}", text("workflow_id")),
        "message" if !text("file").is_empty() || text("pickPhotos") == "true" => {
            format!("message:file:{}", text("to"))
        }
        "message" | "call" => format!("{ty}:{}", text("to")),
        // The same tool on the same MCP server, whatever its arguments: an unconfirmed
        // change there may have landed.
        "mcp_tool" => format!("mcp_tool:{}:{}", text("server"), text("tool")),
        // The same button on the same notifications: a press the app didn't confirm may
        // still have landed.
        "notification_act" => format!(
            "notification_act:{}:{}:{}:{}",
            text("action"),
            text("app"),
            text("from"),
            text("all")
        ),
        // The same tombstone again: a forget the app didn't confirm may still have landed.
        "log_forget" => format!(
            "log_forget:{}:{}:{}:{}:{}:{}",
            text("app"),
            text("from"),
            text("about"),
            text("source"),
            text("hours"),
            text("all")
        ),
        "set_volume" | "play_media" | "navigate" => ty.to_owned(),
        // The same link, text or file to or from the PC again is the same act; another is
        // another (remote/devices.rs).
        "devices" => format!(
            "devices:{action}:{}:{}:{}:{}",
            text("url"),
            text("text"),
            text("file"),
            text("artifact_id")
        ),
        "device_plan" => format!("device_plan:{}", text("steps")),
        "device"
        | "open_app"
        | "close_app"
        | "open_url"
        | "open_file"
        | "tv_control"
        | "screen"
        | "schedule"
        | "routine"
        | "intent"
        | "mission"
        | "playbook"
        | "set_location"
        | "record"
        | "ui"
        | "artifact"
        | "remember"
        | "forget"
        | "qr_code"
        | "generate_image"
        | "wake_pc"
        | "open_a11y_settings"
        | "request_tool_access" => format!("{ty}:{action}"),
        _ => return None,
    })
}

/// Could running `next` repeat one of `uncertain`, the effects this request already ran
/// whose outcome is unknown (`None`: one whose action isn't known here)? Then it must
/// not run. Independent steps of the same request still may: an accepted Clock intent
/// is never confirmed on Android, and "set an alarm for 7 and turn on do not disturb"
/// lost its second half to that (2026-12-04).
///
/// A phone or PC task can do anything, so it may run only when every unconfirmed effect
/// is one this request can describe and its goal names none of them: "set an alarm for
/// 6 and turn on Bluetooth" lost Bluetooth to the alarm (2026-12-04), while "open Clock
/// and set the alarm again" is still a retry. Nothing runs after an unconfirmed task.
pub fn repeats_uncertain(uncertain: &[Option<Value>], next: &Value) -> bool {
    let Some(target) = effect_target(next) else {
        let Some(goal) = task_goal(next) else {
            return true;
        };
        return uncertain.iter().any(|spec| {
            spec.as_ref()
                .is_none_or(|spec| goal_may_repeat(&goal, spec))
        });
    };
    uncertain.iter().any(|spec| {
        spec.as_ref()
            .and_then(effect_target)
            .is_none_or(|t| t == target)
    })
}

/// Does an unconfirmed effect leave the rest of the request unknowable? Only one this
/// request can't describe does: a phone or PC task, or an unknown action. After an
/// unconfirmed alarm the round budget still grows while steps succeed; it stopped at
/// three rounds, and a chain done one step a round lost its fourth step (2026-12-04).
pub fn blocks_progress(uncertain: &[Option<Value>]) -> bool {
    uncertain
        .iter()
        .any(|spec| spec.as_ref().and_then(effect_target).is_none())
}

/// A relative step the user may ask for more than once in one request ("volume up
/// twice", "skip two songs"). Its repeat is another step, not a retry, once the earlier
/// one is known to have worked; the duplicate guard answered "Already completed once"
/// and then the repeat check ended the turn (2026-12-04).
pub fn repeatable_step(spec_type: &str, do_text: &str) -> bool {
    spec_type == "device"
        && matches!(
            do_text,
            "volume_up" | "volume_down" | "media_next" | "media_previous"
        )
}

/// The goal of a phone or PC task, lowercased; `None` for anything else.
fn task_goal(spec: &Value) -> Option<String> {
    let ty = spec.get("type")?.as_str()?;
    if !matches!(ty, "phone_task" | "pc_task") {
        return None;
    }
    let goal = spec.get("goal")?.as_str()?;
    Some(format!(" {} ", goal.to_lowercase()))
}

/// Could a task with this `goal` repeat the unconfirmed effect `spec`? It could when the
/// goal names that effect's kind (an alarm, a message) or its person, or when the
/// effect is one this can't tell about.
fn goal_may_repeat(goal: &str, spec: &Value) -> bool {
    let Some(ty) = spec.get("type").and_then(Value::as_str) else {
        return true;
    };
    let action = spec.get("do").and_then(Value::as_str).unwrap_or_default();
    let words = match (ty, action) {
        ("clock", "alarm") => r"\b(alarms?|wake (me|up)|clock)\b",
        ("clock", "timer") => r"\b(timers?|countdown|clock)\b",
        ("clock", _) => r"\b(alarms?|timers?|clock)\b",
        ("reminder", _) => r"\b(remind|reminders?|clock|calendar|agenda)\b",
        ("message", _) => r"\b(messag\w*|text\w*|sms|whatsapp|send|sent|chat|reply)\b",
        ("call", _) => r"\b(call\w*|dial\w*|ring)\b",
        ("set_volume", _) => r"\b(volume|louder|quieter|mute)\b",
        ("play_media", _) => r"\b(play\w*|music|songs?|video|spotify|youtube|listen\w*|podcast)\b",
        ("navigate", _) => r"\b(navigat\w*|directions?|maps?|route|drive)\b",
        ("device", action) => match device_words(action) {
            Some(words) => words,
            None => return true,
        },
        _ => return true,
    };
    if js::test(words, "", goal) {
        return true;
    }
    // The person a message or call went to.
    matches!(ty, "message" | "call")
        && spec
            .get("to")
            .and_then(Value::as_str)
            .map(|to| to.trim().to_lowercase())
            .is_some_and(|to| to.is_empty() || goal.contains(&format!(" {to}")))
}

/// The words a goal would use for a device switch, so a task that mentions it counts as
/// a possible repeat.
fn device_words(action: &str) -> Option<&'static str> {
    let subject = action
        .trim_end_matches("_on")
        .trim_end_matches("_off")
        .trim_end_matches("_up")
        .trim_end_matches("_down");
    Some(match subject {
        "flashlight" => r"\b(torch|flash ?light)\b",
        "dnd" => r"\b(do not disturb|dnd|zen|focus)\b",
        "auto_rotate" => r"\b(rotat\w*)\b",
        "volume" => r"\b(volume|louder|quieter|mute)\b",
        "brightness" => r"\b(bright\w*|dim)\b",
        "lock_screen" => r"\b(lock\w*)\b",
        _ if subject.starts_with("ringer") => r"\b(ring\w*|silent|vibrat\w*|sound)\b",
        _ if subject.starts_with("media") => r"\b(play\w*|pause|music|songs?|tracks?|skip|media)\b",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_may_repeat_and_unknown_types_are_effects() {
        assert!(!has_side_effect("notifications", "undefined", true));
        assert!(has_side_effect("phone_task", "undefined", true));
        assert!(has_side_effect("something_new", "undefined", true));
    }

    #[test]
    fn a_file_and_the_words_beside_it_are_two_steps() {
        use serde_json::json;
        let words = json!({"type": "message", "to": "Papa", "text": "on my way"});
        let photos = json!({"type": "message", "to": "Papa", "text": "", "pickPhotos": true});
        let page = json!({"type": "message", "to": "Papa", "text": "", "file": "a1b2"});
        assert!(!repeats_uncertain(&[Some(photos.clone())], &words));
        assert!(!repeats_uncertain(&[Some(words)], &page));
        assert!(repeats_uncertain(&[Some(photos)], &page));
    }

    #[test]
    fn mixed_action_tools_guard_only_their_mutations() {
        assert!(!has_side_effect("schedule", "get", false));
        assert!(!has_side_effect("schedule", "undefined", true));
        assert!(has_side_effect("schedule", "add", false));
        // `null` is "no verb" for schedules, but the literal text "null" elsewhere.
        assert!(has_side_effect("tv_control", "null", true));
        assert!(!has_side_effect("tv_control", "look", false));
        assert!(has_side_effect("tv_control", "key", false));
        assert!(!has_side_effect("devices", "status", false));
        for act in ["continue_on_pc", "send_to_pc", "get_from_pc", "undefined"] {
            assert!(has_side_effect("devices", act, false), "{act}");
        }
        assert!(has_side_effect("device_plan", "undefined", true));
        assert!(!information_only("devices", "status", false));
        assert!(!has_side_effect("edit_artifact", "read", false));
        assert!(has_side_effect("edit_artifact", "change", false));
        assert!(!has_side_effect("mcp_tool", "list", false));
        assert!(has_side_effect("mcp_tool", "call", false));
    }

    #[test]
    fn information_only_turns_get_reads_of_the_web_and_stores_alone() {
        for ty in [
            "search_web",
            "read_webpage",
            "weather",
            "news",
            "time",
            "day",
        ] {
            assert!(information_only(ty, "undefined", true), "{ty}");
        }
        assert!(information_only("schedule", "undefined", true));
        assert!(information_only("schedule", "list", false));
        assert!(!information_only("schedule", "add", false));
        // Reads, but not for a helper: the device, the user's place, another helper.
        for ty in [
            "notifications",
            "missed",
            "clipboard",
            "screenshot",
            "places",
            "consult_agent",
            "pc_tool",
        ] {
            assert!(!has_side_effect(ty, "undefined", true), "{ty}");
            assert!(!information_only(ty, "undefined", true), "{ty}");
        }
        assert!(!information_only("agenda", "get", false));
        assert!(!information_only("something_new", "undefined", true));
    }

    #[test]
    fn a_mission_preview_and_list_are_reads_and_the_rest_are_effects() {
        assert!(!has_side_effect("mission", "preview", false));
        assert!(!has_side_effect("mission", "list", false));
        for verb in ["add", "stop", "delete", "check"] {
            assert!(has_side_effect("mission", verb, false), "{verb}");
        }
        assert!(!information_only("mission", "list", false));
    }

    #[test]
    fn a_forget_repeats_only_the_same_forget() {
        use serde_json::json;
        let priya = json!({"type": "log_forget", "app": "", "from": "Priya", "about": "", "source": "", "hours": 0, "all": false});
        let ran = [Some(priya.clone())];
        assert!(repeats_uncertain(
            &ran,
            &json!({"type": "log_forget", "app": "", "from": " priya ", "about": "", "source": "", "hours": 0, "all": false})
        ));
        assert!(!repeats_uncertain(
            &ran,
            &json!({"type": "log_forget", "app": "", "from": "Rohan", "about": "", "source": "", "hours": 0, "all": false})
        ));
        assert!(has_side_effect("log_forget", "undefined", true));
        assert!(!blocks_progress(&ran));
    }

    #[test]
    fn absolute_states() {
        assert!(sets_absolute_state("set_volume", "undefined"));
        assert!(sets_absolute_state("device", "dnd_on"));
        assert!(!sets_absolute_state("device", "wifi_status"));
        assert!(!sets_absolute_state("message", "undefined"));
    }

    #[test]
    fn an_unconfirmed_effect_blocks_only_its_repeats() {
        use serde_json::json;
        let alarm = json!({"type": "clock", "do": "alarm", "hour": 7, "minute": 0, "label": "", "days": ["mon", "fri"]});
        let text_mum = json!({"type": "message", "to": "Mum", "text": "late", "app": "whatsapp"});
        let ran = [Some(alarm.clone()), Some(text_mum)];
        // Other steps of the same request.
        for next in [
            json!({"type": "device", "do": "dnd_on"}),
            json!({"type": "clock", "do": "alarm", "hour": 7, "minute": 30, "label": "", "days": ["mon", "fri"]}),
            json!({"type": "clock", "do": "alarm", "hour": 7, "minute": 0, "label": "", "days": []}),
            json!({"type": "clock", "do": "timer", "seconds": 300, "label": ""}),
            json!({"type": "message", "to": "Dad", "text": "late", "app": "whatsapp"}),
            json!({"type": "call", "to": "Mum", "app": "phone", "video": false}),
        ] {
            assert!(!repeats_uncertain(&ran, &next), "{next}");
        }
        // The same effect again, however it is worded or routed.
        for next in [
            json!({"type": "clock", "do": "alarm", "hour": 7, "minute": 0, "label": "wake up", "days": ["fri", "mon"]}),
            json!({"type": "message", "to": " mum ", "text": "running late", "app": "sms"}),
            json!({"type": "phone_task", "goal": "open Clock and set a 7am alarm"}),
            json!({"type": "pc_task", "goal": "message mum", "kind": "browser"}),
            json!({"type": "something_new"}),
        ] {
            assert!(repeats_uncertain(&ran, &next), "{next}");
        }
        // A phone task could have done anything, so nothing more runs after one.
        let task = [Some(
            json!({"type": "phone_task", "goal": "send the photo"}),
        )];
        assert!(repeats_uncertain(
            &task,
            &json!({"type": "device", "do": "dnd_on"})
        ));
        // Nor after an effect this request can't describe (a resumed run).
        assert!(repeats_uncertain(
            &[None],
            &json!({"type": "device", "do": "dnd_on"})
        ));
        assert!(!repeats_uncertain(
            &[],
            &json!({"type": "device", "do": "dnd_on"})
        ));
    }

    #[test]
    fn an_unconfirmed_mcp_call_is_not_run_again_on_that_server() {
        use serde_json::json;
        let call = |server: &str, tool: &str, args: &str| json!({"type": "mcp_tool", "do": "call", "server": server, "tool": tool, "arguments": args});
        let ran = [Some(call("Notes", "add_note", r#"{"text":"milk"}"#))];
        assert!(repeats_uncertain(
            &ran,
            &call("notes", "add_note", r#"{"text":"eggs"}"#)
        ));
        assert!(!repeats_uncertain(&ran, &call("Notes", "search", "")));
        assert!(!repeats_uncertain(&ran, &call("Home", "add_note", "")));
        assert!(!blocks_progress(&ran));
    }

    #[test]
    fn an_unconfirmed_notification_press_is_not_pressed_again() {
        use serde_json::json;
        let press = |action: &str, from: &str| json!({"type": "notification_act", "action": action, "app": "WhatsApp", "from": from, "all": false});
        let ran = [Some(press("mark_read", "Class group"))];
        assert!(repeats_uncertain(&ran, &press("mark_read", " class group")));
        assert!(!repeats_uncertain(&ran, &press("mark_read", "Mum")));
        assert!(!repeats_uncertain(&ran, &press("mute", "Class group")));
        assert!(has_side_effect("notification_act", "undefined", true));
    }

    #[test]
    fn a_task_after_an_unconfirmed_step_runs_unless_its_goal_names_it() {
        use serde_json::json;
        let alarm = json!({"type": "clock", "do": "alarm", "hour": 6, "minute": 0, "label": "", "days": ""});
        let text_priya =
            json!({"type": "message", "to": "Priya", "text": "late", "app": "whatsapp"});
        let ran = [Some(alarm), Some(text_priya)];
        let task = |goal: &str| json!({"type": "phone_task", "goal": goal});
        for goal in [
            "Turn on Bluetooth",
            "Open YouTube and search for lofi beats",
            "Turn on Wi-Fi",
        ] {
            assert!(!repeats_uncertain(&ran, &task(goal)), "{goal}");
            assert!(
                !repeats_uncertain(
                    &ran,
                    &json!({"type": "pc_task", "goal": goal, "kind": "desktop"})
                ),
                "{goal}"
            );
        }
        for goal in [
            "Open Clock and set a 6am alarm",
            "Make sure an alarm wakes me at 6",
            "Open WhatsApp and send it again",
            "Open Priya's chat",
        ] {
            assert!(repeats_uncertain(&ran, &task(goal)), "{goal}");
        }
        // Still nothing after an unconfirmed task, or an effect this can't describe.
        let after_task = [Some(task("send the photo"))];
        assert!(repeats_uncertain(&after_task, &task("Turn on Bluetooth")));
        assert!(repeats_uncertain(&[None], &task("Turn on Bluetooth")));
        // A task with no goal could be anything.
        assert!(repeats_uncertain(&ran, &json!({"type": "phone_task"})));
        let replay = |id: &str| json!({"type": "run_workflow", "workflow_id": id});
        assert!(!repeats_uncertain(&[], &replay("wf_a")));
        assert!(repeats_uncertain(&[Some(replay("wf_a"))], &replay("wf_a")));
        assert!(!repeats_uncertain(&[Some(replay("wf_a"))], &replay("wf_b")));
        assert!(repeats_uncertain(&ran, &json!({"type": "pc_screenshot"})));
    }

    #[test]
    fn progress_stops_only_behind_an_effect_this_cant_describe() {
        use serde_json::json;
        let alarm = json!({"type": "clock", "do": "alarm", "hour": 6, "minute": 0});
        assert!(!blocks_progress(&[]));
        assert!(!blocks_progress(&[Some(alarm.clone())]));
        assert!(blocks_progress(&[
            Some(alarm),
            Some(json!({"type": "phone_task", "goal": "x"}))
        ]));
        assert!(blocks_progress(&[None]));
    }

    #[test]
    fn relative_steps_may_repeat() {
        assert!(repeatable_step("device", "volume_up"));
        assert!(repeatable_step("device", "media_next"));
        assert!(!repeatable_step("device", "flashlight_on"));
        assert!(!repeatable_step("message", "undefined"));
    }
}
