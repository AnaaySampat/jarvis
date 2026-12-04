//! The conversation as the turn loop and the model must see it.
//! Port of `src/brain/conversation.ts` (its tests run against this module).

use super::types::{Args, ChatMessage, ToolTrace};
use crate::js;
use serde::Deserialize;
use serde_json::Value;

/// "Done", "it's enabled", "I enabled accessibility": the user saying setup is finished.
const SETUP_ACK: &str = r"^(?:done|enabled|fixed|it(?:['’]s| is) (?:on|enabled|done)|(?:the )?(?:accessibility|permission|access)(?: is)? (?:done|enabled|on)|i (?:have )?enabled (?:accessibility|permission|access))[.!\s]*$";
/// The reply was about setup...
const SETUP: &str = r"\b(?:accessibility|permissions?|folder access|notification access)\b";
/// ...said nothing ran...
const NOT_STARTED: &str = r"\b(?:not run|no actions?|haven['’]?t done anything|didn['’]?t (?:run|do|start)|couldn['’]?t (?:start|control)|request_tool_access)\b";
/// ...and wasn't unsure whether something did.
const UNCERTAIN: &str = r"\b(?:may|might|could) (?:already )?have\b|\b(?:unknown outcome|outcome (?:(?:is|remains) )?unknown|check (?:the )?(?:screen|phone) before|already (?:sent|saved|executed|completed))\b";

/// The request the turn must achieve. Usually the latest user message; but when that
/// only acknowledges setup that prevented an earlier request from running ("Done"
/// after "enable Accessibility, nothing ran"), it is that earlier request. This
/// changes the objective the normal loop checks; it never dispatches or grants access.
pub fn conversation_objective(messages: &[ChatMessage]) -> String {
    let Some(user_index) = messages.iter().rposition(|m| m.role == "user") else {
        return String::new();
    };
    let Some(current) = messages.get(user_index).map(|m| m.content.clone()) else {
        return String::new();
    };
    if !js::test(SETUP_ACK, "i", js::trim(&current)) {
        return current;
    }
    let earlier = messages.get(..user_index).unwrap_or_default();
    let Some(reply_index) = earlier.iter().rposition(|m| m.role == "assistant") else {
        return current;
    };
    let reply = earlier
        .get(reply_index)
        .map(|m| m.content.as_str())
        .unwrap_or_default();
    if !js::test(SETUP, "i", reply)
        || !js::test(NOT_STARTED, "i", reply)
        || js::test(UNCERTAIN, "i", reply)
    {
        return current;
    }
    let objective = conversation_objective(earlier.get(..reply_index).unwrap_or_default());
    if objective.is_empty() {
        current
    } else {
        objective
    }
}

/// What [`trace_of`] reads from a `ToolResult`.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
pub struct TracedResult {
    /// The call that produced the result, when one did.
    #[serde(default)]
    pub call: Option<TracedCall>,
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub summary: String,
}

/// `ToolResult.call`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TracedCall {
    pub name: String,
    #[serde(default)]
    pub args: Args,
}

/// Longest string argument kept in a trace, in UTF-16 units.
const MAX_TRACED_ARG: usize = 400;
/// Longest result summary kept in a trace.
const MAX_TRACED_SUMMARY: usize = 200;

/// `s`, or its start and "…" when longer than `max` UTF-16 units.
fn clip(s: &str, max: usize) -> String {
    if js::utf16_len(s) > max {
        format!("{}…", js::utf16_slice(s, 0, max - 1))
    } else {
        s.to_owned()
    }
}

/// A long argument (make_artifact's brief can carry pages of the conversation) is
/// resent with every later request: keep its start.
fn clip_args(args: &Args) -> Args {
    args.iter()
        .map(|(k, v)| {
            let v = match v {
                Value::String(s) => Value::String(clip(s, MAX_TRACED_ARG)),
                other => other.clone(),
            };
            (k.clone(), v)
        })
        .collect()
}

/// The calls behind an answer, to save with it: the last `keep` (a chat turn and a direct
/// chain keep six, every step of the longest chain, whose reply quotes each one's result;
/// three lost the first steps of a five-step chain from the next turn's history,
/// 2026-12-04), each result clipped. `None` when no result came from a call.
pub fn trace_of(results: &[TracedResult], keep: usize) -> Option<Vec<ToolTrace>> {
    let called: Vec<(&TracedResult, &TracedCall)> = results
        .iter()
        .filter_map(|r| r.call.as_ref().map(|call| (r, call)))
        .collect();
    let trace: Vec<ToolTrace> = called
        .iter()
        .skip(called.len().saturating_sub(keep))
        .map(|(r, call)| ToolTrace {
            name: call.name.clone(),
            args: clip_args(&call.args),
            ok: r.ok,
            summary: clip(&r.summary, MAX_TRACED_SUMMARY),
        })
        .collect();
    (!trace.is_empty()).then_some(trace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const OBJECTIVE: &str =
        "Open Settings and freshly read both IMEI numbers from the phone screen";
    const BLOCKED: &str = "I couldn't finish. (failed) Call request_tool_access for this tool, then enable JARVIS in Android Accessibility settings. Still unconfirmed: read both IMEI numbers.";

    fn convo(reply: &str, followup: &str) -> Vec<ChatMessage> {
        vec![
            ChatMessage::new("user", OBJECTIVE),
            ChatMessage::new("assistant", reply),
            ChatMessage::new("user", followup),
        ]
    }

    #[test]
    fn keeps_the_unstarted_request_after_a_setup_acknowledgment() {
        for followup in ["Done", "It is enabled", "The accessibility is done"] {
            assert_eq!(conversation_objective(&convo(BLOCKED, followup)), OBJECTIVE);
        }
        let mut longer = convo(BLOCKED, "Done");
        longer.push(ChatMessage::new(
            "assistant",
            "No action ran. Enable Accessibility first.",
        ));
        longer.push(ChatMessage::new("user", "Done"));
        assert_eq!(conversation_objective(&longer), OBJECTIVE);
    }

    #[test]
    fn does_not_resume_completed_uncertain_or_unrelated_work() {
        for reply in [
            "Both IMEI numbers were read and reported.",
            "The message may already have been sent. Enable Accessibility and check the phone before retrying. Not run again.",
            "I'm ready when you are.",
        ] {
            assert_eq!(conversation_objective(&convo(reply, "Done")), "Done");
        }
        assert_eq!(conversation_objective(&convo(BLOCKED, "Thanks")), "Thanks");
        assert_eq!(
            conversation_objective(&[ChatMessage::new("user", "Done")]),
            "Done"
        );
        assert_eq!(conversation_objective(&[]), "");
    }

    #[test]
    fn traces_the_last_three_calls_clipped() {
        let mut results: Vec<TracedResult> = (1..=4)
            .map(|n| TracedResult {
                call: Some(TracedCall {
                    name: "get_time".into(),
                    args: [("n".to_owned(), json!(n))].into_iter().collect(),
                }),
                ok: true,
                summary: if n == 4 {
                    "x".repeat(500)
                } else {
                    format!("r{n}")
                },
            })
            .collect();
        results.push(TracedResult {
            ok: true,
            summary: "no call".into(),
            ..TracedResult::default()
        });
        let traced = trace_of(&results, 3).unwrap();
        let ns: Vec<_> = traced.iter().map(|t| t.args["n"].clone()).collect();
        assert_eq!(ns, [json!(2), json!(3), json!(4)]);
        assert_eq!(js::utf16_len(&traced[2].summary), 200);
        assert!(traced[2].summary.ends_with('…'));
        assert_eq!(trace_of(&results[4..], 3), None);
        // A direct chain keeps every step.
        assert_eq!(trace_of(&results, 6).unwrap().len(), 4);
    }
}
