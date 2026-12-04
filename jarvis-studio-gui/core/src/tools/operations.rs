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

use serde_json::Value;

/// Unknown action types are conservatively treated as effects. Reads may repeat.
///
/// `do_text` is `String(spec.do)`; `do_nullish` is `spec.do == null`.
pub fn has_side_effect(spec_type: &str, do_text: &str, do_nullish: bool) -> bool {
    if matches!(spec_type, "schedule" | "agenda" | "routine" | "playbook") {
        let verb = if do_nullish { "get" } else { do_text };
        return !matches!(verb, "get" | "list" | "show");
    }
    if spec_type == "tv_control" {
        return !matches!(do_text, "status" | "look");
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
            | "screenshot"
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
/// repeats the effect.
fn effect_target(spec: &Value) -> Option<String> {
    let text = |key: &str| -> String {
        let raw = match spec.get(key) {
            Some(Value::String(s)) => s.to_lowercase(),
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Bool(b)) => b.to_string(),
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
        "reminder" => format!("reminder:{}", text("when")),
        "message" | "call" => format!("{ty}:{}", text("to")),
        "set_volume" | "play_media" | "navigate" => ty.to_owned(),
        "device"
        | "open_app"
        | "close_app"
        | "open_url"
        | "open_file"
        | "tv_control"
        | "screen"
        | "schedule"
        | "routine"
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
pub fn repeats_uncertain(uncertain: &[Option<Value>], next: &Value) -> bool {
    let Some(next) = effect_target(next) else {
        return true;
    };
    uncertain.iter().any(|spec| {
        spec.as_ref()
            .and_then(effect_target)
            .is_none_or(|t| t == next)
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
    fn mixed_action_tools_guard_only_their_mutations() {
        assert!(!has_side_effect("schedule", "get", false));
        assert!(!has_side_effect("schedule", "undefined", true));
        assert!(has_side_effect("schedule", "add", false));
        // `null` is "no verb" for schedules, but the literal text "null" elsewhere.
        assert!(has_side_effect("tv_control", "null", true));
        assert!(!has_side_effect("tv_control", "look", false));
        assert!(has_side_effect("tv_control", "key", false));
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
        let alarm = json!({"type": "clock", "do": "alarm", "hour": 7, "minute": 0, "label": "", "days": ""});
        let text_mum = json!({"type": "message", "to": "Mum", "text": "late", "app": "whatsapp"});
        let ran = [Some(alarm.clone()), Some(text_mum)];
        // Other steps of the same request.
        for next in [
            json!({"type": "device", "do": "dnd_on"}),
            json!({"type": "clock", "do": "alarm", "hour": 7, "minute": 30, "label": "", "days": ""}),
            json!({"type": "clock", "do": "timer", "seconds": 300, "label": ""}),
            json!({"type": "message", "to": "Dad", "text": "late", "app": "whatsapp"}),
            json!({"type": "call", "to": "Mum", "app": "phone", "video": false}),
        ] {
            assert!(!repeats_uncertain(&ran, &next), "{next}");
        }
        // The same effect again, however it is worded or routed.
        for next in [
            json!({"type": "clock", "do": "alarm", "hour": 7, "minute": 0, "label": "wake up", "days": ""}),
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
}
