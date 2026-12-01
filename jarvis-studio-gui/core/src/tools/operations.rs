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
}
