//! The `language` domain: what the user's words (and the model's) say. Operations
//! are called as `"language.<name>"` (see `bridge::call`).
//!
//! | Module | Ported from (`src/brain/`) |
//! |---|---|
//! | [`direct_commands`] | `directCommands.ts` — complete one-step commands, and chains of them |
//! | [`one_step`] | `oneStep.ts` — does the request name the action taken |
//! | [`conversation`] | `conversation.ts` — objective, saved traces, replayed history |
//! | [`reminder_time`] | `schedule/reminderTime.ts` — the words of a "when" |
//! | [`reply_checks`] | `loop.ts` → `replyChecks.ts` — claims no tool backs |
//! | [`task_guidance`] | `taskGuidance.ts` — the guidance pack for a request |
//! | [`agents`] | `agents.ts` `mention()` — naming an agent |

pub mod agents;
pub mod conversation;
pub mod direct_commands;
mod jsval;
pub mod one_step;
pub mod reminder_time;
pub mod reply_checks;
pub mod task_guidance;
pub mod types;

use crate::bridge::{run, unknown, CoreError};
use conversation::TracedResult;
use direct_commands::{Learned, Step};
use reply_checks::Outcome;
use serde_json::Value;
use types::{Args, ChatMessage};

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "direct_command" => run(args, |(text, tv, learned): (String, bool, Vec<Learned>)| {
            direct_commands::direct_command(&text, tv, &learned)
        }),
        "direct_chain" => run(args, |(text, tv, learned): (String, bool, Vec<Learned>)| {
            direct_commands::direct_chain(&text, tv, &learned)
        }),
        "learnable" => run(
            args,
            |(text, name, a, after): (String, String, Args, String)| {
                direct_commands::learnable(&text, &name, &a, &after)
            },
        ),
        "direct_chain_reply" => run(args, |(ran, not_run): (Vec<Outcome>, Vec<Step>)| {
            direct_commands::chain_reply(&ran, &not_run)
        }),
        "direct_step" => run(args, |(step,): (Step,)| direct_commands::describe(&step)),
        "names_action" => run(args, |(request, tool, a): (String, String, Args)| {
            one_step::names_action(&request, &tool, &a)
        }),
        "conversation_objective" => run(args, |(messages,): (Vec<ChatMessage>,)| {
            conversation::conversation_objective(&messages)
        }),
        "trace_of" => run(args, |(results, keep): (Vec<TracedResult>, usize)| {
            conversation::trace_of(&results, keep)
        }),
        "reminder_when" => run(args, |(when,): (String,)| {
            reminder_time::reminder_when(&when)
        }),
        "claimed_without_acting" => run(args, |(user, reply, ran): (String, String, bool)| {
            reply_checks::claimed_without_acting(&user, &reply, ran)
        }),
        "past_results" => run(args, |(messages,): (Vec<ChatMessage>,)| {
            reply_checks::past_results(&messages)
        }),
        "restates_past_result" => run(args, |(reply, past, ran): (String, Vec<String>, bool)| {
            reply_checks::restates_past_result(&reply, &past, ran)
        }),
        "answered_phone_without_looking" => run(args, |(user, ran): (String, bool)| {
            reply_checks::answered_phone_without_looking(&user, ran)
        }),
        "answered_tv_without_looking" => run(args, |(user, ran): (String, bool)| {
            reply_checks::answered_tv_without_looking(&user, ran)
        }),
        "partial_reply" => run(args, |(results, unfinished): (Vec<Outcome>, bool)| {
            reply_checks::partial_reply(&results, unfinished)
        }),
        "task_guidance_kind" => run(args, |(text,): (String,)| {
            task_guidance::task_guidance_kind(&text)
        }),
        "task_guidance_for" => run(args, |(text,): (String,)| {
            task_guidance::task_guidance_for(&text)
        }),
        "mention" => run(args, |(text,): (String,)| agents::mention(&text)),
        _ => unknown(name),
    }
}

#[cfg(test)]
mod tests {
    use crate::bridge::call;
    use serde_json::json;

    #[test]
    fn operations_answer_through_the_bridge() {
        assert_eq!(
            call("language.direct_command", json!(["call Mum", false, []])),
            Ok(
                json!({"id": "direct", "name": "call_contact", "args": {"to": "Mum", "app": "phone"}})
            )
        );
        assert_eq!(
            call("language.direct_command", json!(["open it", false, []])),
            Ok(json!(null))
        );
        assert_eq!(
            call(
                "language.direct_chain",
                json!(["turn on the torch and call Mum", false, []])
            ),
            Ok(json!([
                {"id": "direct", "name": "device_control", "args": {"action": "flashlight_on"}},
                {"id": "direct", "name": "call_contact", "args": {"to": "Mum", "app": "phone"}}
            ]))
        );
        assert_eq!(
            call(
                "language.direct_chain",
                json!(["turn on the torch", false, []])
            ),
            Ok(json!(null))
        );
        // A learned phrasing, and one to learn.
        let kill = json!([{"phrase": "kill torch", "name": "device_control", "args": {"action": "flashlight_off"}}]);
        assert_eq!(
            call(
                "language.direct_command",
                json!(["kill the torch", false, kill])
            ),
            Ok(
                json!({"id": "direct", "name": "device_control", "args": {"action": "flashlight_off"}})
            )
        );
        assert_eq!(
            call(
                "language.learnable",
                json!(["kill the torch please", "device_control", {"action": "flashlight_off"}, ""])
            ),
            Ok(
                json!({"phrase": "kill torch", "name": "device_control", "args": {"action": "flashlight_off"}})
            )
        );
        assert_eq!(
            call(
                "language.direct_step",
                json!([{"name": "device_control", "args": {"action": "dnd_off"}}])
            ),
            Ok(json!("turn Do Not Disturb off"))
        );
        assert_eq!(
            call(
                "language.direct_chain_reply",
                json!([
                    [{"ok": true, "summary": "Flashlight on.", "status": "succeeded"}],
                    [{"name": "set_alarm", "args": {"hour": 7, "minute": 0}}]
                ])
            ),
            Ok(json!({
                "reply": "I couldn't finish all of that, sir. Here's what I did get: Flashlight on. Stopped, so this didn't run: set an alarm for 7:00 AM.",
                "status": "partial"
            }))
        );
        assert_eq!(
            call("language.reminder_when", json!(["at 3pm"])),
            Ok(json!({"kind": "clock", "hour": 15, "minute": 0}))
        );
        assert_eq!(
            call("language.reminder_when", json!(["in 2 minutes"])),
            Ok(json!({"kind": "relative", "seconds": 120.0}))
        );
        assert_eq!(
            call(
                "language.trace_of",
                json!([[{"ok": true, "summary": "no call"}], 3])
            ),
            Ok(json!(null))
        );
        assert_eq!(
            call("language.task_guidance_kind", json!(["Hello"])),
            Ok(json!("general"))
        );
        assert_eq!(
            call(
                "language.conversation_objective",
                json!([[{"role": "user", "content": "hi"}]])
            ),
            Ok(json!("hi"))
        );
        assert!(call("language.nothing", json!([])).is_err());
    }

    #[test]
    fn partial_reply_reads_missing_and_null_fields_as_javascript_does() {
        assert_eq!(
            call(
                "language.partial_reply",
                json!([[{"ok": null, "summary": null}, {"summary": "x"}, {"ok": true}], true])
            ),
            Ok(json!(
                "I couldn't finish all of that, sir. Here's what I did get: (failed) x"
            ))
        );
    }
}
