//! When one verified action may be the whole answer. Port of `src/brain/oneStep.ts`.
//!
//! The turn loop ends a turn on one verified action's receipt (no second model round,
//! no completion review) only when the user's own words name what was done:
//! "please turn do not disturb off again" once made the model switch the flashlight
//! off, and only the review caught it (live 2026-11-29). Anything vaguer
//! ("turn it off") keeps the review. So does a request that asks for more than that one
//! action: "turn on the torch and do not disturb" ended on the torch's receipt with do
//! not disturb never run (2026-12-04).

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
/// chose, and ask for nothing besides it?
pub fn names_action(request: &str, tool: &str, args: &Args) -> bool {
    let said = format!(" {} ", request.to_lowercase());
    names_it(&said, tool, args) && !asks_for_more(&said, tool, args)
}

fn names_it(said: &str, tool: &str, args: &Args) -> bool {
    if tool == "device_control" {
        return names_device_action(said, &js_string_or_empty(args.get("action")));
    }
    if let Some(verb) = contact_words(tool) {
        let who = js::trim(&js_string_or_empty(args.get("to")).to_lowercase()).to_owned();
        return !who.is_empty() && names_contact(said, &who) && js::test(verb, "", said);
    }
    tool_words(tool).is_some_and(|words| js::test(words, "", said))
}

/// What joins two parts of a request: "torch on and do not disturb", "dnd, then an
/// alarm", "torch on & volume up", "on then off", "alarm lagao aur torch on karo", two
/// sentences. The shared `joiners!` and `next_words!`, and the words that only add a
/// second thing ("n", "plus", "with", "as well as"…).
const JOIN: &str = concat!(
    r"[,;]|\s[&+]\s|\b(",
    joiners!(),
    "|",
    next_words!(),
    r"|n|plus|with|as well as|along with|together with)\b|[.!?]\s+"
);

/// Words that make a joined part a request of its own: a verb, a question, a switch
/// ("then off"). "Turn the torch off, it's too bright" is one request.
const REQUEST: &str = r"\b(open|close|launch|start|stop|play|pause|resume|set|turn|switch|put|mute|unmute|search|find|look|read|check|go|send|email|share|forward|save|write|create|make|delete|move|copy|download|upload|install|summari[sz]e|translate|remind|schedule|call|text|message|tell|show|add|remove|what|what's|whats|how|when|where|who|which|why|on|off|up|down|karo|lagao|bhejo|chalao|jalao|bujhao|band|chalu)\b";

/// Why the user asks, said first: "I have a flight, make sure an alarm wakes me at 7".
/// Only this shape: a first part that merely isn't understood ("dim the lights, …") may
/// be a request of its own.
const REASON: &str = r"^i(['’]ve| have)( got)? (a|an|my)\b";

/// Is there more to the request than one action? The call's own text (the message, the
/// song, the place) comes out first, then a greeting or "please" at either end. A part
/// joined on after that which asks for something may be a second request (for a message
/// or call, so may a bare name: "message Priya and Rahul"), and the turn goes the long
/// way. A false alarm only costs that (another model round and the review); a miss
/// drops a step.
fn asks_for_more(said: &str, tool: &str, args: &Args) -> bool {
    let mut rest = said.to_owned();
    for value in args.values() {
        if let Some(part) = value.as_str() {
            let part = js::trim(&part.to_lowercase()).to_owned();
            if js::utf16_len(&part) > 1 {
                rest = without(&rest, &part);
            }
        }
    }
    let rest = js::re(r"\b([ap])\.m\.", "").replace_all(&rest, "${1}m");
    let rest = js::re(
        r"^[\s,.!?]*((hey|hi|ok|okay|so|and|also|then|now|please|jarvis)\b[\s,.!?]*)*",
        "",
    )
    .replace(&rest, "");
    let rest =
        js::re(r"([\s,.!?]|\b(please|thanks|thank you|sir|jarvis)\b)+$", "").replace(&rest, "");
    // Something else to act on anywhere in it ("torch on dnd on"), or the action asked
    // for more than once ("volume up twice", "skip two songs"), joined or not.
    let own = own_subjects(tool, &js_string_or_empty(args.get("action")));
    if crate::policy::asks_repeat(&rest)
        || crate::policy::named_subjects(&rest)
            .iter()
            .any(|subject| !own.contains(subject))
    {
        return true;
    }
    let anyone = contact_words(tool).is_some();
    let parts: Vec<&str> = js::re(JOIN, "").split(&rest).collect();
    let first = parts.first().copied().unwrap_or("");
    let reason = js::test(REASON, "", first) && !asks_something(first);
    parts
        .into_iter()
        .skip(if reason { 2 } else { 1 })
        .map(|part| format!(" {} ", js::trim(part)))
        .filter(|part| !js::trim(part).is_empty())
        .any(|part| anyone || asks_something(&part))
}

/// The `policy::named_subjects` ids that name the one action itself.
fn own_subjects(tool: &str, action: &str) -> &'static [&'static str] {
    match tool {
        "device_control" => match action {
            a if a.starts_with("flashlight_") => &["torch"],
            a if a.starts_with("dnd_") => &["dnd"],
            a if a.starts_with("ringer_") => &["ringer"],
            a if a.starts_with("media_") || a.starts_with("volume_") || a == "mute" => {
                &["volume", "media"]
            }
            "brightness" => &["brightness"],
            a if a.starts_with("auto_rotate_") => &["rotate"],
            "lock_screen" => &["lock"],
            _ => &[],
        },
        "set_timer" => &["timer"],
        "set_alarm" => &["alarm"],
        "set_reminder" => &["reminder"],
        "play_media" => &["media"],
        "navigate_to" => &["navigate"],
        _ => &[],
    }
}

/// Does this part of a request ask for something: a verb, a question, or the words of
/// any action this module knows?
fn asks_something(part: &str) -> bool {
    js::test(REQUEST, "", part)
        || DEVICE.iter().any(|(_, words)| js::test(words, "", part))
        || [
            "set_timer",
            "set_alarm",
            "set_reminder",
            "play_media",
            "navigate_to",
        ]
        .into_iter()
        .chain(["send_message", "call_contact"])
        .filter_map(|tool| tool_words(tool).or_else(|| contact_words(tool)))
        .any(|words| js::test(words, "", part))
}

/// `text` with each whole-word `part` taken out (a contact "Al" stays inside "call").
fn without(text: &str, part: &str) -> String {
    let edge = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
    let mut out = String::new();
    let mut from = 0;
    for (at, _) in text.match_indices(part) {
        let end = at + part.len();
        if at >= from && edge(text[..at].chars().next_back()) && edge(text[end..].chars().next()) {
            out.push_str(&text[from..at]);
            out.push(' ');
            from = end;
        }
    }
    out.push_str(&text[from..]);
    out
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

    #[test]
    fn a_request_with_more_in_it_is_not_one_action() {
        let torch = json!({"action": "flashlight_on"});
        for request in [
            "turn on the torch and do not disturb",
            "torch on and volume up",
            "turn the torch on then off",
            "turn on the torch, set an alarm for 7am",
            "turn on the torch & mute",
            "turn on the torch. Then set a timer",
            "torch on karo aur dnd bhi",
            // No verb after the join, or no join at all (2026-12-04).
            "turn on torch n dnd",
            "turn on the torch with do not disturb",
            "turn on the torch along with dnd",
            "torch on dnd on",
        ] {
            assert!(
                !names(request, "device_control", torch.clone()),
                "{request}"
            );
        }
        assert!(!names(
            "set a timer for 10 minutes and message mum I'm late",
            "set_timer",
            json!({"seconds": 600})
        ));
        assert!(!names(
            "set a timer for 10 minutes and an alarm for 6am",
            "set_timer",
            json!({"seconds": 600})
        ));
        // The same step, more than once.
        assert!(!names(
            "turn the volume up twice",
            "device_control",
            json!({"action": "volume_up"})
        ));
        assert!(!names(
            "skip two songs",
            "device_control",
            json!({"action": "media_next"})
        ));
        assert!(!names(
            "set an alarm for 7am and the torch",
            "set_alarm",
            json!({"hour": 7, "minute": 0})
        ));
        // One message, two people.
        assert!(!names(
            "message Priya and Rahul that dinner is at 8",
            "send_message",
            json!({"to": "Priya", "text": "dinner is at 8"})
        ));
    }

    #[test]
    fn the_reason_before_a_request_is_not_another_request() {
        let seven = json!({"hour": 7, "minute": 0});
        for one in [
            "I have a flight, make sure an alarm wakes me at 7",
            "I've got an exam so set an alarm for 7",
        ] {
            assert!(names(one, "set_alarm", seven.clone()), "{one}");
        }
        for more in [
            "I have a flight, dim the lights and set an alarm for 7",
            "dim the lights, set an alarm for 7",
            "I have to call mum, set an alarm for 7",
            "I have a flight, set an alarm for 7 and order a cab, turn dnd on",
        ] {
            assert!(!names(more, "set_alarm", seven.clone()), "{more}");
        }
    }

    #[test]
    fn a_single_request_keeps_its_shortcut() {
        let torch = json!({"action": "flashlight_on"});
        for request in [
            "Jarvis, turn on the torch",
            "hey jarvis turn on the torch, please",
            "turn on the torch!",
            "Turn on the torch. Thanks!",
            "turn the torch on please, it's too dark",
        ] {
            assert!(names(request, "device_control", torch.clone()), "{request}");
        }
        assert!(names(
            "turn the torch off please, it's too bright",
            "device_control",
            json!({"action": "flashlight_off"})
        ));
        // The call's own text may have joins in it.
        assert!(names(
            "message mum saying I'm late and hungry",
            "send_message",
            json!({"to": "Mum", "text": "I'm late and hungry"})
        ));
        assert!(names(
            "play rock and roll",
            "play_media",
            json!({"query": "rock and roll"})
        ));
        assert!(names(
            "set an alarm for 7 a.m. tomorrow",
            "set_alarm",
            json!({"hour": 7, "minute": 0})
        ));
        assert!(names(
            "call +44 7700 900123",
            "call_contact",
            json!({"to": "+447700900123"})
        ));
    }
}
