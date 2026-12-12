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

/// The line for a task that just started, or `None` for any other event: a phone task
/// (its goal), a TV task, or work handed to the paired PC.
pub fn start_line(ev: &AgentEvent) -> Option<String> {
    match (ev.event.as_str(), ev.data.kind.as_str()) {
        ("agent_task", "phone") => {
            let goal = brief(&ev.data.goal);
            Some(if goal.is_empty() {
                "On it.".to_owned()
            } else {
                format!("On it: {goal}.")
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
        start_line(&serde_json::from_value(v).unwrap())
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
