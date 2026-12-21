//! The short line JARVIS says the moment a long task starts on a spoken request ("On it:
//! open Spotify and play lofi."), so a request that takes a minute isn't met with silence.
//! Built from the task's own typed goal, never from a word list. `useBrain.js` speaks it,
//! only for a request the user spoke.

use crate::js;
use serde::Deserialize;

/// The most of a goal that's read out, in UTF-16 units; it's cut at a word before this.
pub const GOAL_MAX: usize = 90;

/// An `onAgentEvent` event, as much of it as this reads.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct AgentEvent {
    pub event: String,
    pub data: EventData,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct EventData {
    pub kind: String,
    pub goal: String,
    pub from: String,
    pub text: String,
}

/// `text` on one line under [`GOAL_MAX`], without a closing stop. One that's too long
/// ends at its last clause (a comma) when it has one, else at a word.
fn brief(text: &str) -> String {
    let flat = text
        .split(js::is_js_space)
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>();
    let mut out = String::new();
    let mut cut = false;
    for word in flat {
        let next = if out.is_empty() {
            word.to_owned()
        } else {
            format!("{out} {word}")
        };
        if js::utf16_len(&next) > GOAL_MAX {
            cut = true;
            break;
        }
        out = next;
    }
    if cut {
        if let Some(i) = out.rfind(',') {
            out.truncate(i);
        }
    }
    out.trim_end_matches(['.', '!', '?', ',', ';', ':'])
        .to_owned()
}

/// A length of time as it is said, or `None` when it's too short to be worth saying.
fn about(ms: f64) -> Option<String> {
    let seconds = ms / 1000.0;
    if !seconds.is_finite() || seconds < 12.5 {
        None
    } else if seconds < 57.5 {
        Some(format!("{} seconds", (seconds / 5.0).round() * 5.0))
    } else if seconds < 90.0 {
        Some("a minute".to_owned())
    } else {
        Some(format!("{} minutes", (seconds / 60.0).round()))
    }
}

/// The one of `names` (apps) that `text` says as whole words, the longest when several do.
pub fn app_named<'a>(text: &str, names: &'a [String]) -> Option<&'a str> {
    let words = |s: &str| {
        s.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    };
    let said = format!(" {} ", words(text));
    names
        .iter()
        .filter(|name| {
            let name = words(name);
            !name.is_empty() && said.contains(&format!(" {name} "))
        })
        .max_by_key(|name| name.len())
        .map(String::as_str)
}

/// The line for a task that just started, or `None` for any other event: a phone task
/// (its goal), a TV task, or work handed to the paired PC. `usual_ms` is how long phone
/// tasks in that app have taken (`proof.usual_time`), when enough have been checked.
pub fn start_line(ev: &AgentEvent, usual_ms: Option<f64>) -> Option<String> {
    match (ev.event.as_str(), ev.data.kind.as_str()) {
        ("agent_task", "phone") => {
            let goal = brief(&ev.data.goal);
            let line = if goal.is_empty() {
                "On it.".to_owned()
            } else {
                format!("On it: {goal}.")
            };
            Some(match usual_ms.and_then(about) {
                Some(time) => format!("{line} That usually takes about {time}."),
                None => line,
            })
        }
        ("agent_task", "tv") => Some("On it, on the TV.".to_owned()),
        ("agent_message", "handover" | "ask") if ev.data.from == "phone" => {
            Some("On it, on your PC.".to_owned())
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn line(v: serde_json::Value) -> Option<String> {
        start_line(&serde_json::from_value(v).unwrap(), None)
    }

    #[test]
    fn a_phone_task_says_how_long_it_usually_takes() {
        let said = |ms: f64| {
            let ev =
                json!({"event": "agent_task", "data": {"kind": "phone", "goal": "Open Clock"}});
            start_line(&serde_json::from_value(ev).unwrap(), Some(ms)).unwrap()
        };
        assert_eq!(
            said(41_000.0),
            "On it: Open Clock. That usually takes about 40 seconds."
        );
        assert!(said(70_000.0).ends_with("about a minute."));
        assert!(said(130_000.0).ends_with("about 2 minutes."));
        // Over before the sentence would be.
        assert_eq!(said(6_000.0), "On it: Open Clock.");
    }

    #[test]
    fn an_app_is_named_only_by_its_whole_name() {
        let names = ["YouTube", "YouTube Music", "Clock", "Settings"].map(str::to_owned);
        let named = |text: &str| app_named(text, &names);
        assert_eq!(named("play lofi on youtube music"), Some("YouTube Music"));
        assert_eq!(named("Open YouTube, then stop."), Some("YouTube"));
        assert_eq!(named("set it for six o'clock"), Some("Clock"));
        assert_eq!(named("clockwork"), None);
        assert_eq!(app_named("open it", &["".to_owned()]), None);
    }

    #[test]
    fn a_phone_task_reads_its_goal() {
        assert_eq!(
            line(
                json!({"event": "agent_task", "data": {"id": "p1", "kind": "phone", "goal": "Open Spotify and play lofi."}})
            ),
            Some("On it: Open Spotify and play lofi.".into())
        );
        assert_eq!(
            line(json!({"event": "agent_task", "data": {"kind": "phone", "goal": "  "}})),
            Some("On it.".into())
        );
    }

    #[test]
    fn a_long_goal_ends_at_a_clause_or_a_word() {
        let goal = "Open the coaching app, find this week's physics mock test, download the solutions PDF and share it to the study group";
        assert_eq!(
            line(json!({"event": "agent_task", "data": {"kind": "phone", "goal": goal}})),
            Some("On it: Open the coaching app, find this week's physics mock test.".into())
        );
        // With no clause to end at, it ends at a word.
        let words = "word ".repeat(40);
        let said =
            line(json!({"event": "agent_task", "data": {"kind": "phone", "goal": words}})).unwrap();
        assert!(said.ends_with(" word."));
        assert!(js::utf16_len(&said) <= GOAL_MAX + "On it: .".len());
    }

    #[test]
    fn tv_and_pc_tasks_say_where() {
        assert_eq!(
            line(json!({"event": "agent_task", "data": {"kind": "tv", "goal": "lofi on YouTube"}})),
            Some("On it, on the TV.".into())
        );
        assert_eq!(
            line(
                json!({"event": "agent_message", "data": {"from": "phone", "to": "desktop", "kind": "handover", "text": "x"}})
            ),
            Some("On it, on your PC.".into())
        );
    }

    #[test]
    fn other_events_say_nothing() {
        assert_eq!(
            line(json!({"event": "agent_step", "data": {"kind": "phone"}})),
            None
        );
        assert_eq!(line(json!({"event": "agent_task_end", "data": {}})), None);
        // The PC's answer coming back is not a start.
        assert_eq!(
            line(json!({"event": "agent_message", "data": {"from": "desktop", "kind": "answer"}})),
            None
        );
    }
}
