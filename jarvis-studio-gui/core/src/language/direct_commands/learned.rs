//! Phrasings learned from the model. A request the matcher ([`super::intents`]) doesn't
//! know goes to the model; when the model answers it with one direct command that ran, the
//! request's words become a phrasing for that command ("kill the torch" → torch off). Once
//! the model has answered the same phrasing the same way twice (the TypeScript store
//! counts), it runs directly. It only ever repeats what the model already chose, so it
//! can't guess; and only the kinds of command a direct command may be.
//!
//! A phrasing is the request's words without filler, a number as `#` ("pop # min timer
//! on"). A command with a value (a timer, an alarm, a volume level) reads it again from the
//! new request's words, so "pop a 5 min timer on" also teaches "pop a 10 min timer on".

use super::intents::{clock, duration, level};
use super::words::{filler_at, has_digits, said, Said};
use super::DirectCommand;
use crate::language::types::Args;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A learned phrasing and the command it runs (`args`: as the model called it; a value
/// kind reads its value from each request instead).
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct Learned {
    pub phrase: String,
    pub name: String,
    #[serde(default)]
    pub args: Args,
}

/// `device_control` actions a phrasing may run: the direct commands' own.
const ACTIONS: [&str; 16] = [
    "flashlight_on",
    "flashlight_off",
    "dnd_on",
    "dnd_off",
    "auto_rotate_on",
    "auto_rotate_off",
    "ringer_silent",
    "ringer_vibrate",
    "ringer_normal",
    "lock_screen",
    "media_pause",
    "media_play",
    "media_next",
    "media_previous",
    "volume_up",
    "volume_down",
];

/// Words that lean on the conversation ("turn it off", "do that again", "the other one"):
/// the model read them with what came before, so their meaning isn't in the words.
const CONTEXT: &[&str] = &[
    "it", "its", "it's", "that", "that's", "this", "these", "those", "them", "they", "him", "her",
    "he", "she", "his", "there", "same", "instead", "else", "other", "another", "also", "too",
    "again", "undo", "last", "first", "one",
];

/// Words of a request with more than one part, or a condition, or a negation, or a later
/// time: what the one command the model ran may not be all of.
const NOT_ONE_STEP: &[&str] = &[
    "and",
    "then",
    "after",
    "before",
    "aur",
    "phir",
    "fir",
    "plus",
    "&",
    "+",
    "not",
    "no",
    "don't",
    "dont",
    "never",
    "without",
    "except",
    "nor",
    "can't",
    "won't",
    "in",
    "later",
    "soon",
    "until",
    "till",
    "when",
    "whenever",
    "if",
    "unless",
    "every",
    "daily",
    "tomorrow",
    "tonight",
    "morning",
    "afternoon",
    "evening",
    "night",
    "week",
    "weekend",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "while",
    "moment",
    "bit",
];

/// Answers to a question ("yes", "done", "go for it"): what they mean is what was asked.
const ACKNOWLEDGING: &[&str] = &[
    "yes",
    "yeah",
    "yep",
    "yup",
    "sure",
    "fine",
    "done",
    "enabled",
    "fixed",
    "continue",
    "proceed",
    "retry",
    "try",
    "go",
    "do",
    "correct",
    "right",
    "absolutely",
    "alright",
    "cool",
    "great",
    "perfect",
    "nope",
    "nah",
];

/// Units: a command with no value whose request has one ("torch on for a minute") did
/// less than was asked.
const UNITS: &[&str] = &[
    "second", "seconds", "sec", "secs", "minute", "minutes", "min", "mins", "hour", "hours", "hr",
    "hrs",
];

/// The most words a phrasing keeps.
const MAX_WORDS: usize = 10;

/// What value a command reads from its request's words, if any.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Fixed,
    Timer,
    Alarm,
    Volume,
}

fn kind(name: &str, args: &Args) -> Option<Kind> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
    match name {
        "device_control" if ACTIONS.contains(&text("action")) => Some(Kind::Fixed),
        "get_time" | "get_day" => Some(Kind::Fixed),
        "open_application" if (1..=40).contains(&text("name").chars().count()) => Some(Kind::Fixed),
        "set_timer" => Some(Kind::Timer),
        "set_alarm" => Some(Kind::Alarm),
        "set_volume" => Some(Kind::Volume),
        _ => None,
    }
}

/// The phrasing of a request: its words without filler, each number (and am/pm) `#`, and
/// a final `?` when it asks a question.
pub fn phrase_of(said: &Said) -> String {
    let words = said.texts();
    let mut kept: Vec<&str> = Vec::new();
    let mut i = 0;
    while let Some(w) = words.get(i) {
        if let Some(len) = filler_at(&words, i) {
            i += len;
            continue;
        }
        // A number, and the half of the day it's in, are a value.
        kept.push(if has_digits(w) || matches!(*w, "am" | "pm") {
            "#"
        } else {
            w
        });
        i += 1;
    }
    if said.asks() {
        kept.push("?");
    }
    kept.join(" ")
}

/// The value a kind reads from the words, with the words it took (`None` when it can't).
fn value(kind: Kind, words: &[&str]) -> Option<(Value, Vec<bool>)> {
    match kind {
        Kind::Fixed => Some((Value::Null, vec![false; words.len()])),
        Kind::Timer => duration(words).map(|(s, t)| (serde_json::json!({ "seconds": s }), t)),
        Kind::Alarm => clock(words)
            .map(|((hour, minute), t)| (serde_json::json!({ "hour": hour, "minute": minute }), t)),
        Kind::Volume => level(words).map(|(level, t)| (serde_json::json!({ "level": level }), t)),
    }
}

/// The phrasing to learn from `text`, which the model answered with the one direct command
/// `name(args)`, or `None` when it shouldn't be learned: the matcher already knows it, it
/// leans on the conversation, asks more than that one command, answers a question (`after`:
/// JARVIS's reply before it, "Torch or Do Not Disturb?"), or the command's value can't be
/// read back from its words exactly as the model called it.
pub fn learnable(text: &str, name: &str, args: &Args, after: &str, known: bool) -> Option<Learned> {
    if crate::js::trim_end(after).ends_with('?') {
        return None;
    }
    let kind = kind(name, args)?;
    let said = said(text)?;
    let phrase = phrase_of(&said);
    let count = phrase.split(' ').filter(|w| !w.is_empty()).count();
    if known || count == 0 || count > MAX_WORDS {
        return None;
    }
    if said.asks() && !matches!(name, "get_time" | "get_day") {
        return None;
    }
    let words = said.texts();
    let (read, taken) = value(kind, &words)?;
    if kind != Kind::Fixed {
        // Read back exactly as the model called it.
        let called = read
            .as_object()?
            .iter()
            .all(|(k, v)| args.get(k).and_then(Value::as_u64) == v.as_u64());
        if !called {
            return None;
        }
    }
    let free: Vec<&str> = words
        .iter()
        .zip(&taken)
        .filter(|(_, t)| !**t)
        .map(|(w, _)| *w)
        .collect();
    let leans = free.iter().any(|w| {
        CONTEXT.contains(w)
            || NOT_ONE_STEP.contains(w)
            || has_digits(w)
            || (kind == Kind::Fixed && UNITS.contains(w))
    });
    let answers = phrase
        .split(' ')
        .filter(|w| *w != "#" && *w != "?")
        .all(|w| ACKNOWLEDGING.contains(&w));
    if leans || answers {
        return None;
    }
    Some(Learned {
        phrase,
        name: name.to_owned(),
        args: args.clone(),
    })
}

/// The command a learned phrasing gives `said`, if one is `said`'s phrasing. `tv`: a TV is
/// paired, so music and volume steps are left to the model.
pub fn recall(said: &Said, tv: bool, learned: &[Learned]) -> Option<DirectCommand> {
    let phrase = phrase_of(said);
    let hit = learned.iter().rev().find(|l| l.phrase == phrase)?;
    let kind = kind(&hit.name, &hit.args)?;
    let words = said.texts();
    let (read, _) = value(kind, &words)?;
    let number = |key: &str| read.get(key).and_then(Value::as_u64);
    let text = |key: &str| {
        hit.args
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    Some(match hit.name.as_str() {
        "device_control" => {
            let action = ACTIONS.iter().find(|a| **a == text("action"))?;
            if tv && (action.starts_with("media_") || action.starts_with("volume_")) {
                return None;
            }
            DirectCommand::DeviceControl { action }
        }
        "get_time" => DirectCommand::GetTime {},
        "get_day" => DirectCommand::GetDay {},
        "open_application" => DirectCommand::OpenApplication { name: text("name") },
        "set_timer" => DirectCommand::SetTimer {
            seconds: number("seconds")?,
        },
        "set_alarm" => DirectCommand::SetAlarm {
            hour: u32::try_from(number("hour")?).ok()?,
            minute: u32::try_from(number("minute")?).ok()?,
        },
        "set_volume" => DirectCommand::SetVolume {
            level: u32::try_from(number("level")?).ok()?,
        },
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{direct_chain, direct_command, learnable as learn};
    use super::*;
    use serde_json::json;

    fn args(v: Value) -> Args {
        serde_json::from_value(v).unwrap()
    }

    fn device(action: &str) -> (&'static str, Args) {
        ("device_control", args(json!({ "action": action })))
    }

    fn phrase(text: &str, (name, a): (&str, Args)) -> Option<String> {
        learn(text, name, &a, "").map(|l| l.phrase)
    }

    #[test]
    fn learns_a_phrasing_without_its_filler() {
        assert_eq!(
            phrase("kill the torch", device("flashlight_off")),
            Some("kill torch".into())
        );
        assert_eq!(
            phrase("please kill the torch now", device("flashlight_off")),
            Some("kill torch".into())
        );
        assert_eq!(
            phrase("lumos", device("flashlight_on")),
            Some("lumos".into())
        );
        assert_eq!(
            phrase(
                "fire up insta",
                ("open_application", args(json!({"name": "Instagram"})))
            ),
            Some("fire insta".into())
        );
        assert_eq!(
            phrase("got the time?", ("get_time", Args::new())),
            Some("got time ?".into())
        );
    }

    #[test]
    fn a_value_is_read_back_from_the_words() {
        let timer = |s: u64| ("set_timer", args(json!({ "seconds": s })));
        assert_eq!(
            phrase("pop a 5 min timer on", timer(300)),
            Some("pop # min timer on".into())
        );
        // The model's length must be the one the words give.
        assert_eq!(phrase("pop a 5 min timer on", timer(600)), None);
        assert_eq!(phrase("timer for my eggs", timer(300)), None);
        let alarm = |h: u64, m: u64| ("set_alarm", args(json!({ "hour": h, "minute": m })));
        assert_eq!(
            phrase("get me up at 6 am", alarm(6, 0)),
            Some("get at # #".into())
        );
        // No am/pm: the model guessed which.
        assert_eq!(phrase("get me up at 6", alarm(6, 0)), None);
        let volume = |l: u64| ("set_volume", args(json!({ "level": l })));
        assert_eq!(
            phrase("crank the volume to 80", volume(80)),
            Some("crank volume #".into())
        );
    }

    #[test]
    fn learns_nothing_that_leans_on_more_than_its_words() {
        for (text, call) in [
            // Already a direct command.
            ("turn on the torch", device("flashlight_on")),
            // The conversation, an answer, a condition, a later time, a negation, a second part.
            ("turn it off", device("flashlight_off")),
            ("do that again", device("flashlight_on")),
            ("the first one", device("dnd_on")),
            ("yes", device("flashlight_on")),
            ("done", device("flashlight_on")),
            ("yeah go", device("flashlight_on")),
            ("kill the torch when I leave", device("flashlight_off")),
            ("kill the torch in a bit", device("flashlight_off")),
            ("kill the torch tomorrow", device("flashlight_off")),
            ("don't kill the torch", device("flashlight_on")),
            (
                "kill the torch and tell me a joke",
                device("flashlight_off"),
            ),
            // A value the command dropped.
            ("lumos for 5 minutes", device("flashlight_on")),
            ("lumos for a minute", device("flashlight_on")),
            // A question for anything but the time or the date.
            ("is lumos on?", device("flashlight_on")),
            // Not a direct command's kind.
            ("brighter", device("brightness_up")),
            (
                "ring mum",
                ("call_contact", args(json!({"to": "mum", "app": "phone"}))),
            ),
            (
                "hit me with some lofi",
                ("play_media", args(json!({"query": "lofi"}))),
            ),
        ] {
            assert_eq!(phrase(text, call.clone()), None, "{text}");
        }
        // An answer to JARVIS's question means what was asked.
        let (name, a) = device("flashlight_on");
        assert_eq!(learn("lumos", name, &a, "Torch or Do Not Disturb?"), None);
        assert!(learn("lumos", name, &a, "Flashlight off.").is_some());
        let long = "could you be a darling and maybe kill that blinding torch thing over there";
        assert_eq!(phrase(long, device("flashlight_off")), None);
    }

    fn learned(phrase: &str, name: &str, a: Value) -> Learned {
        Learned {
            phrase: phrase.into(),
            name: name.into(),
            args: args(a),
        }
    }

    #[test]
    fn a_learned_phrasing_runs_directly_with_its_value_read_again() {
        let list = [
            learned(
                "kill torch",
                "device_control",
                json!({"action": "flashlight_off"}),
            ),
            learned("pop # min timer on", "set_timer", json!({"seconds": 300})),
            learned("get at # #", "set_alarm", json!({"hour": 6, "minute": 0})),
            learned("crank volume #", "set_volume", json!({"level": 80})),
            learned(
                "kill music",
                "device_control",
                json!({"action": "media_pause"}),
            ),
            learned(
                "fire insta",
                "open_application",
                json!({"name": "Instagram"}),
            ),
        ];
        let run = |text: &str, tv: bool| {
            direct_command(text, tv, &list).map(|c| serde_json::to_value(c.command).unwrap())
        };
        assert_eq!(
            run("please kill the torch", false),
            Some(json!({"name": "device_control", "args": {"action": "flashlight_off"}}))
        );
        assert_eq!(
            run("pop a 10 min timer on", false),
            Some(json!({"name": "set_timer", "args": {"seconds": 600}}))
        );
        assert_eq!(
            run("get me up at 7:30 pm", false),
            Some(json!({"name": "set_alarm", "args": {"hour": 19, "minute": 30}}))
        );
        assert_eq!(
            run("crank the volume to 30", false),
            Some(json!({"name": "set_volume", "args": {"level": 30}}))
        );
        assert_eq!(
            run("fire up insta", false),
            Some(json!({"name": "open_application", "args": {"name": "Instagram"}}))
        );
        // Music words wait for the model while a TV is paired.
        assert!(run("kill the music", false).is_some());
        assert_eq!(run("kill the music", true), None);
        // Other words are another phrasing.
        assert_eq!(run("kill the torch later", false), None);
        assert_eq!(run("pop a timer on", false), None);
        // The matcher's own reading comes first.
        assert_eq!(
            run("turn off the torch", false),
            Some(json!({"name": "device_control", "args": {"action": "flashlight_off"}}))
        );
        // A step of a chain.
        let steps: Vec<Value> = direct_chain("kill the torch and dnd on", false, &list)
            .unwrap()
            .into_iter()
            .map(|c| serde_json::to_value(c.command).unwrap())
            .collect();
        assert_eq!(
            steps,
            [
                json!({"name": "device_control", "args": {"action": "flashlight_off"}}),
                json!({"name": "device_control", "args": {"action": "dnd_on"}})
            ]
        );
    }

    #[test]
    fn a_learned_phrasing_never_runs_what_a_direct_command_cant() {
        let list = [
            learned(
                "make bright",
                "device_control",
                json!({"action": "brightness_up"}),
            ),
            learned(
                "ring mum",
                "call_contact",
                json!({"to": "mum", "app": "phone"}),
            ),
        ];
        assert_eq!(direct_command("make it bright", false, &list), None);
        assert_eq!(direct_command("ring mum", false, &list), None);
    }
}
