//! The `tools` domain: the tool-call contract. Port of the pure parts of
//! `src/brain/tools/{validation,operations}.ts`, `results.ts`, `toolActivity.ts`,
//! `toolMetrics.ts`, `turnTiming.ts` and `orchestration.ts`, and the repeat guards of
//! `turn/state.ts` ([`repeat`]).
//!
//! What stays in TypeScript (and why) is listed in each facade's header: anything that
//! needs a clock, randomness, an observer callback, `crypto.subtle`, ICU collation
//! (`localeCompare`) or the identity of a JS object (prototype checks) does.

use crate::bridge::{run, unknown, CoreError};
use serde_json::Value;

pub mod activity;
pub mod announce;
pub mod jsval;
pub mod operations;
pub mod orchestration;
pub mod perf;
pub mod repeat;
pub mod results;
pub mod validation;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        // validation.ts
        "validate_tool_call" => run(args, validation::validate_tool_call_args),
        // The line said when a long task starts (useBrain.js)
        "task_start_line" => run(
            args,
            |(ev, usual_ms): (announce::AgentEvent, Option<f64>)| {
                announce::start_line(&ev, usual_ms)
            },
        ),
        "app_named" => run(args, |(text, names): (String, Vec<String>)| {
            announce::app_named(&text, &names).map(str::to_owned)
        }),
        // operations.ts
        "has_side_effect" => run(args, |(ty, text, nullish): (String, String, bool)| {
            operations::has_side_effect(&ty, &text, nullish)
        }),
        "information_only" => run(args, |(ty, text, nullish): (String, String, bool)| {
            operations::information_only(&ty, &text, nullish)
        }),
        "sets_absolute_state" => run(args, |(ty, text): (String, String)| {
            operations::sets_absolute_state(&ty, &text)
        }),
        "repeats_uncertain" => run(args, |(uncertain, next): (Vec<Option<Value>>, Value)| {
            operations::repeats_uncertain(&uncertain, &next)
        }),
        "blocks_progress" => run(args, |(uncertain,): (Vec<Option<Value>>,)| {
            operations::blocks_progress(&uncertain)
        }),
        "repeatable_step" => run(args, |(ty, text): (String, String)| {
            operations::repeatable_step(&ty, &text)
        }),
        // results.ts
        "agent_result" => run(args, |(facts,): (results::ResultFacts,)| {
            results::agent_result(facts)
        }),
        "outcome" => run(
            args,
            |(status, error, cause): (String, String, Option<String>)| {
                results::outcome(&status, &error, cause.as_deref())
            },
        ),
        // toolActivity.ts
        "activity_tool_name" => run(args, |(ty, text): (String, String)| {
            activity::activity_tool_name(&ty, &text)
        }),
        "tool_activity" => run(args, |(name, probe): (Value, activity::InputProbe)| {
            activity::tool_activity(&name, &probe)
        }),
        "sanitize_activity" => run(args, |(event,): (Value,)| {
            activity::sanitize_activity(&event)
        }),
        "finish_activity" => run(
            args,
            |(ran, error, acted, status, ok): (bool, Option<String>, bool, String, bool)| {
                activity::finish_activity(ran, error.as_deref(), acted, &status, ok)
            },
        ),
        "reconcile_activity" => run(args, |(status,): (String,)| {
            activity::reconcile_activity(&status)
        }),
        "task_progress" => run(args, activity::task_progress_args),
        // toolMetrics.ts / turnTiming.ts
        "tool_performance" => run(args, |(tasks,): (Vec<perf::TaskFacts>,)| {
            perf::tool_performance(&tasks)
        }),
        "timing_line" => run(
            args,
            |(marks, metrics): (perf::TurnMarks, Option<perf::TimingMetrics>)| {
                perf::timing_line(&marks, metrics.as_ref())
            },
        ),
        // orchestration.ts
        "parallel_read" => run(args, |(name,): (String,)| {
            orchestration::parallel_read(&name)
        }),
        "progressing" => run(args, |(seen, ok): (Vec<String>, Vec<String>)| {
            orchestration::progressing(&seen, &ok)
        }),
        // turn/state.ts: the repeat guards
        "repeat_check" => run(
            args,
            |(streak, call): (repeat::Streak, repeat::CallFacts)| repeat::check(&streak, &call),
        ),
        "repeat_stop_reply" => run(args, |(name,): (String,)| repeat::stop_reply(&name)),
        "stuck_on_repeat" => run(
            args,
            |(last, sig, result_sig): (Option<repeat::CallRecord>, String, String)| {
                repeat::stuck_on_repeat(last.as_ref(), &sig, &result_sig)
            },
        ),
        _ => unknown(name),
    }
}
