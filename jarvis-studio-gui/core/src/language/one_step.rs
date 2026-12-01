//! When one verified action may be the whole answer. Port of `src/brain/oneStep.ts`.
//!
//! The turn loop ends a turn on one verified action's receipt (no second model round,
//! no completion review) only when the user's own words name what was done:
//! "please turn do not disturb off again" once made the model switch the flashlight
//! off, and only the review caught it (live 2026-11-29). Anything vaguer
//! ("turn it off") keeps the review.

use super::jsval::js_string_or_empty;
use super::types::Args;
use crate::js;

/// `device_control` actions → the words that name them.
const DEVICE: [(&str, &str); 7] = [
    ("^flashlight_", r"\b(flash ?light|torch)\b"),
    ("^dnd_", r"\b(do not disturb|dnd)\b"),
    (
        "^ringer_",
        r"\b(ringer|ringing|ring|vibrate|vibration|silent)\b",
    ),
    (
        "^(media_|volume_|mute$)",
        r"\b(music|song|track|play|pause|resume|skip|next|previous|volume|louder|quieter|mute)\b",
    ),
    ("^brightness$", r"\b(brightness|brighter|dimmer|dim)\b"),
    ("^auto_rotate_", r"\b(rotate|rotation|auto-rotate)\b"),
    ("^lock_screen$", r"\block\b"),
];

/// Tools whose words alone name them.
fn tool_words(tool: &str) -> Option<&'static str> {
    Some(match tool {
        "set_timer" => r"\b(timer|countdown)\b",
        "set_alarm" => r"\b(alarm|wake me)\b",
        "set_reminder" => r"\bremind",
        "play_media" => r"\b(play|put on|listen to)\b",
        "navigate_to" => r"\b(navigate|navigation|directions?|route|take me|drive me|way to)\b",
        _ => return None,
    })
}

/// Tools that act on a contact: the request must name the verb and the person.
fn contact_words(tool: &str) -> Option<&'static str> {
    Some(match tool {
        "send_message" => r"\b(message|text|whatsapp|send|tell|reply|sms)\b",
        "call_contact" => r"\b(call|ring|dial|phone)\b",
        _ => return None,
    })
}

/// Does the user's own `request` name the one action (`tool` with `args`) the model
/// chose?
pub fn names_action(request: &str, tool: &str, args: &Args) -> bool {
    let said = format!(" {} ", request.to_lowercase());
    if tool == "device_control" {
        return names_device_action(&said, &js_string_or_empty(args.get("action")));
    }
    if let Some(verb) = contact_words(tool) {
        let who = js::trim(&js_string_or_empty(args.get("to")).to_lowercase()).to_owned();
        return !who.is_empty() && names_contact(&said, &who) && js::test(verb, "", &said);
    }
    tool_words(tool).is_some_and(|words| js::test(words, "", &said))
}

fn names_device_action(said: &str, action: &str) -> bool {
    let Some((_, words)) = DEVICE
        .iter()
        .find(|(pattern, _)| js::test(pattern, "", action))
    else {
        return false;
    };
    if !js::test(words, "", said) {
        return false;
    }
    // A switch must also be asked the same way round: "torch off" for flashlight_off.
    match js::re("_(on|off)$", "")
        .captures(action)
        .and_then(|m| m.get(1))
    {
        Some(way) => js::test(&format!(r"\b{}\b", way.as_str()), "", said),
        None => true,
    }
}

/// The contact appears in the request: a number by its digits, a name by a whole
/// word (a contact called "Al" must not match inside "call").
fn names_contact(said: &str, who: &str) -> bool {
    let digits = |s: &str| -> String { s.chars().filter(char::is_ascii_digit).collect() };
    if who.chars().any(|c| c.is_ascii_digit()) {
        return digits(said).contains(&digits(who));
    }
    let words: Vec<&str> = js::re(r"[^\p{L}\p{N}]+", "u").split(said).collect();
    js::re(r"\s+", "")
        .split(who)
        .any(|part| js::utf16_len(part) > 1 && words.contains(&part))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn names(request: &str, tool: &str, args: serde_json::Value) -> bool {
        let serde_json::Value::Object(args) = args else {
            panic!("args must be an object")
        };
        names_action(request, tool, &args)
    }

    #[test]
    fn accepts_an_action_the_request_names_the_same_way_round() {
        assert!(names(
            "please switch on the torch for me",
            "device_control",
            json!({"action": "flashlight_on"})
        ));
        assert!(names(
            "message Papa on WhatsApp saying hello",
            "send_message",
            json!({"to": "Papa", "text": "hello"})
        ));
        assert!(names("call mum", "call_contact", json!({"to": "Mum"})));
        assert!(names(
            "call +44 7700 900123",
            "call_contact",
            json!({"to": "+447700900123"})
        ));
        assert!(names(
            "set a 5 minute timer",
            "set_timer",
            json!({"seconds": 300})
        ));
    }

    #[test]
    fn sends_anything_else_to_the_completion_review() {
        assert!(!names(
            "please turn do not disturb off again",
            "device_control",
            json!({"action": "flashlight_off"})
        ));
        assert!(!names(
            "turn the torch off",
            "device_control",
            json!({"action": "flashlight_on"})
        ));
        assert!(!names(
            "turn it off",
            "device_control",
            json!({"action": "dnd_off"})
        ));
        assert!(!names("call mal", "call_contact", json!({"to": "Al"})));
        assert!(!names("call mum", "call_contact", json!({})));
        assert!(!names(
            "open the clock",
            "open_application",
            json!({"name": "Clock"})
        ));
    }
}
