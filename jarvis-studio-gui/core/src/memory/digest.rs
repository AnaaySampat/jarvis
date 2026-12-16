//! The pure parts of the nightly memory digest (`src/brain/memory/digest.ts`): which
//! messages are the user's own, which are new, how a model reply becomes facts, and
//! whether tonight's digest is due. The model call and storage stay in TypeScript.

use super::keyword::fact_key;
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

/// The first hour of the (local) day the digest may run.
const RUN_AFTER_HOUR: u32 = 3;
/// At most this many facts are kept from one model reply.
const MAX_FACTS: usize = 5;
/// At most this many unread messages go into one digest (the newest).
const MAX_MESSAGES: usize = 120;
/// How many message hashes are remembered.
const MAX_SEEN: usize = 3000;
/// The overnight window, in local hours: a phone left charging runs the digest natively
/// (OvernightDigest.kt) from 02:00, and gives up on a night at 06:00.
const NIGHT_START_HOUR: u32 = 2;
const NIGHT_END_HOUR: u32 = 6;

/// The part of a chat turn the digest reads; the TypeScript side projects to it.
#[derive(Debug, Clone, Deserialize)]
pub struct Turn {
    pub role: String,
    /// Someone else's words (WhatsApp, Telegram, the PC), or the reply to them.
    #[serde(default)]
    pub external: bool,
    /// A turn that ran a saved routine: its text is the routine's steps, not the user's.
    #[serde(default)]
    pub routine: bool,
    /// The turn's text, already `String`-coerced.
    #[serde(default)]
    pub content: String,
}

/// The user's own words: not someone else's, and not a routine's steps.
pub fn user_texts(messages: &[Turn]) -> Vec<String> {
    messages
        .iter()
        .filter(|m| m.role == "user" && !m.external && !m.routine)
        .map(|m| {
            let squashed = js::re(r"\s+", "g").replace_all(&m.content, " ");
            js::utf16_slice(js::trim(&squashed), 0, 500)
        })
        .filter(|t| !t.is_empty() && !t.starts_with('['))
        .collect()
}

/// FNV-1a over the UTF-16 code units: a short stable hash of a message (collisions
/// only cost a skipped line). Hashes are stored on devices, so this must not change.
pub fn hash(text: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for unit in text.encode_utf16() {
        h ^= u32::from(unit);
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{h:x}")
}

/// A fact's key without its voice, so "My X" matches a remembered "The user's X".
/// Only that rewording; the digest prompt's FORGOTTEN list covers the rest.
pub fn fact_core(text: &str) -> String {
    let key = fact_key(text);
    js::re(r"^(?:my|the user['’]?s|user['’]?s) ", "")
        .replace(&key, "")
        .into_owned()
}

/// Pull the (at most five) facts out of a model reply: JSON `{"facts": [...]}`
/// anywhere in the text, each one squashed to a single line of at most 200 units.
/// `None` when the reply holds no such object: that is a failed read, not "nothing to
/// learn", and the digest must not mark the messages read over it.
pub fn parse_facts(reply: &str) -> Option<Vec<String>> {
    let found = js::re(r"\{[\s\S]*\}", "").find(reply)?;
    let Ok(Value::Object(data)) = serde_json::from_str::<Value>(found.as_str()) else {
        return None;
    };
    let Some(Value::Array(facts)) = data.get("facts") else {
        return None;
    };
    let facts = facts
        .iter()
        .filter_map(Value::as_str)
        .filter(|f| !js::trim(f).is_empty())
        .map(|f| {
            let squashed = js::re(r"\s+", "g").replace_all(f, " ");
            js::utf16_slice(js::trim(&squashed), 0, 200)
        })
        .take(MAX_FACTS)
        .collect();
    Some(facts)
}

/// A message not yet digested, with its hash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Fresh {
    pub text: String,
    pub hash: String,
}

/// The unread messages: distinct texts (first occurrence wins) whose hash isn't in
/// `seen`, newest 120.
pub fn fresh_texts(texts: &[String], seen: &[String]) -> Vec<Fresh> {
    let seen: HashSet<&str> = seen.iter().map(String::as_str).collect();
    let mut once = HashSet::new();
    let fresh: Vec<Fresh> = texts
        .iter()
        .filter(|t| once.insert(t.as_str()))
        .map(|t| Fresh {
            text: t.clone(),
            hash: hash(t),
        })
        .filter(|f| !seen.contains(f.hash.as_str()))
        .collect();
    let drop = fresh.len().saturating_sub(MAX_MESSAGES);
    fresh.into_iter().skip(drop).collect()
}

/// The remembered hashes after this digest: the old ones (distinct) then the new,
/// capped to the newest 3000.
pub fn next_seen(seen: &[String], fresh_hashes: &[String]) -> Vec<String> {
    let mut once = HashSet::new();
    let mut all: Vec<String> = seen
        .iter()
        .filter(|h| once.insert(h.as_str()))
        .cloned()
        .collect();
    all.extend(fresh_hashes.iter().cloned());
    let drop = all.len().saturating_sub(MAX_SEEN);
    all.split_off(drop)
}

/// Is tonight's digest due in the app? It runs once a night: from 03:00 local time, if
/// it is switched on and hasn't run today. `today` is the LOCAL date (`YYYY-MM-DD`) and
/// `hour` the local hour, both from the caller — no time zones in here. `pending` is the
/// night an overnight job is armed for: while that window is still open the app leaves
/// the night to it rather than spend a second model call.
pub fn digest_due(
    enabled: bool,
    hour: u32,
    last: Option<&str>,
    today: &str,
    pending: Option<&str>,
) -> bool {
    enabled
        && hour >= RUN_AFTER_HOUR
        && last != Some(today)
        && !(pending == Some(today) && hour < NIGHT_END_HOUR)
}

/// The night an overnight digest is armed for, with its window in local hours.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NightPlan {
    pub night: String,
    pub start_hour: u32,
    pub end_hour: u32,
}

/// Which night to arm the native overnight digest for, when JARVIS steps back: tonight's
/// window if it hasn't closed and today's digest hasn't run, otherwise tomorrow's. None
/// when the digest is switched off. Dates are LOCAL (`YYYY-MM-DD`), from the caller.
pub fn overnight_plan(
    enabled: bool,
    hour: u32,
    last: Option<&str>,
    today: &str,
    tomorrow: &str,
) -> Option<NightPlan> {
    if !enabled {
        return None;
    }
    let night = if hour < NIGHT_END_HOUR && last != Some(today) {
        today
    } else {
        tomorrow
    };
    Some(NightPlan {
        night: night.to_string(),
        start_hour: NIGHT_START_HOUR,
        end_hour: NIGHT_END_HOUR,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(role: &str, content: &str, external: bool) -> Turn {
        Turn {
            role: role.into(),
            external,
            routine: false,
            content: content.into(),
        }
    }

    #[test]
    fn user_texts_keeps_only_the_users_own_words() {
        let routine = Turn {
            routine: true,
            ..turn("user", "turn on do not disturb", false)
        };
        let turns = [
            turn("user", "  hello \n  there ", false),
            turn("assistant", "hi", false),
            routine,
            turn("user", "[system note]", false),
            turn("user", "from Mum on WhatsApp", true),
            turn("user", "   ", false),
            turn("user", &"x".repeat(600), false),
        ];
        let out = user_texts(&turns);
        assert_eq!(out.first().map(String::as_str), Some("hello there"));
        assert_eq!(out.len(), 2);
        assert_eq!(out.get(1).map(|t| t.len()), Some(500));
    }

    #[test]
    fn hash_is_fnv1a_over_utf16_units() {
        assert_eq!(hash(""), "811c9dc5");
        assert_eq!(hash("a"), "e40c292c");
        assert_eq!(hash("foobar"), "bf9cf968");
        // 😀 is two UTF-16 units, hashed one after the other, as charCodeAt does.
        assert_eq!(hash("😀"), "cb31c4b8");
    }

    #[test]
    fn fact_core_drops_the_voice() {
        assert_eq!(
            fact_core("My favourite colour is teal."),
            "favourite colour is teal"
        );
        assert_eq!(fact_core("The user's sister is Priya"), "sister is priya");
        assert_eq!(fact_core("Users’ dog"), "users’ dog");
        assert_eq!(fact_core("user's cat is Tom"), "cat is tom");
    }

    #[test]
    fn parse_facts_is_forgiving_and_bounded() {
        let reply = "Sure!\n```json\n{\"facts\": [\"  My dog\\nis Rex \", 3, \"\", \"b\"]}\n```";
        assert_eq!(
            parse_facts(reply),
            Some(vec!["My dog is Rex".into(), "b".into()])
        );
        let many = r#"{"facts": ["1","2","3","4","5","6","7"]}"#;
        assert_eq!(parse_facts(many).map(|f| f.len()), Some(5));
    }

    #[test]
    fn parse_facts_tells_garbage_from_nothing_to_learn() {
        // A valid empty answer: read, nothing new.
        assert_eq!(parse_facts(r#"{"facts": []}"#), Some(vec![]));
        assert_eq!(parse_facts(r#"{"facts": [3, ""]}"#), Some(vec![]));
        // No readable answer at all: not the same thing.
        assert_eq!(parse_facts("no json"), None);
        assert_eq!(parse_facts("{broken"), None);
        assert_eq!(parse_facts("{\"facts\": \"nope\"}"), None);
        assert_eq!(parse_facts(r#"{"other": []}"#), None);
        assert_eq!(parse_facts("[1, 2]"), None);
    }

    #[test]
    fn fresh_texts_skips_seen_and_duplicates() {
        let texts = ["a", "b", "a", "c"].map(String::from);
        let seen = vec![hash("b")];
        let fresh = fresh_texts(&texts, &seen);
        let names: Vec<&str> = fresh.iter().map(|f| f.text.as_str()).collect();
        assert_eq!(names, ["a", "c"]);
        let many: Vec<String> = (0..200).map(|i| format!("m{i}")).collect();
        let newest = fresh_texts(&many, &[]);
        assert_eq!(newest.len(), 120);
        assert_eq!(newest.first().map(|f| f.text.as_str()), Some("m80"));
    }

    #[test]
    fn next_seen_dedupes_old_and_caps() {
        let seen = ["x", "y", "x"].map(String::from);
        assert_eq!(next_seen(&seen, &["z".into()]), ["x", "y", "z"]);
        let big: Vec<String> = (0..3100).map(|i| i.to_string()).collect();
        let out = next_seen(&big, &[]);
        assert_eq!(out.len(), 3000);
        assert_eq!(out.first().map(String::as_str), Some("100"));
    }

    #[test]
    fn digest_is_due_once_a_night_after_three() {
        assert!(digest_due(true, 3, None, "2026-12-01", None));
        assert!(!digest_due(true, 2, None, "2026-12-01", None));
        assert!(!digest_due(false, 9, None, "2026-12-01", None));
        assert!(!digest_due(true, 9, Some("2026-12-01"), "2026-12-01", None));
        assert!(digest_due(true, 9, Some("2026-11-30"), "2026-12-01", None));
        // An overnight job armed for tonight has the night until 06:00, then the app
        // takes over (the job didn't run: the phone wasn't charging).
        assert!(!digest_due(true, 4, None, "2026-12-01", Some("2026-12-01")));
        assert!(digest_due(true, 6, None, "2026-12-01", Some("2026-12-01")));
        assert!(digest_due(true, 4, None, "2026-12-01", Some("2026-11-30")));
    }

    #[test]
    fn overnight_digest_arms_tonight_until_the_window_closes() {
        let plan = |hour, last| overnight_plan(true, hour, last, "2026-12-01", "2026-12-02");
        let night = |hour, last| plan(hour, last).map(|p| p.night);
        // The evening before: tomorrow's 02:00–06:00.
        assert_eq!(night(22, Some("2026-11-30")), Some("2026-12-02".into()));
        // Past midnight, nothing digested yet today: tonight's window, still open.
        assert_eq!(night(1, Some("2026-11-30")), Some("2026-12-01".into()));
        assert_eq!(night(5, None), Some("2026-12-01".into()));
        // Today's digest already ran, or the window closed: the next night.
        assert_eq!(night(1, Some("2026-12-01")), Some("2026-12-02".into()));
        assert_eq!(night(6, None), Some("2026-12-02".into()));
        assert_eq!(
            plan(23, None),
            Some(NightPlan {
                night: "2026-12-02".into(),
                start_hour: 2,
                end_hour: 6
            })
        );
        assert_eq!(
            overnight_plan(false, 23, None, "2026-12-01", "2026-12-02"),
            None
        );
    }
}
