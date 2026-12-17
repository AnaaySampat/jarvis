//! Compiled routines (MASTERPLAN F2, the native plan runner's first win).
//!
//! A routine is saved text, and running it normally hands that text to a brain turn
//! (ARCHITECTURE §3). A timed routine whose words are nothing but one-step phone commands
//! ("turn on do not disturb and set volume to 20") doesn't need a model to understand
//! it: the direct-command matcher already reads it, without a model, the same way every
//! time. [`compile_routine`] turns such a routine into a typed plan the phone's native
//! runner (`PlanRunner.kt`) can carry out at the routine's time with JARVIS closed.
//!
//! The plan is whole-or-nothing: every part must be one of the few steps below, or there
//! is no plan and the routine stays tap-to-run. Only switches that leave the screen alone
//! and can't reach anyone are run outright; a call is never placed by the plan itself,
//! it becomes an F4 decision (`Decisions.kt`) the user approves on an unlocked phone.
//!
//! [`check_plan`] is the strict reader of a stored plan. The Kotlin runner reads every
//! plan with its own copy (`PlanCore.check`) and, where the Rust core loads in the app
//! process (the JNI spike, `RustCore.kt`), with this one too: the two must agree, or
//! nothing runs.

use crate::bridge::{run, CoreError};
use crate::js;
use crate::language::direct_commands::{
    describe, direct_chain, direct_command, DirectCall, DirectCommand, Step, MAX_CHAIN,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// The plan format. Version 1 is the task store's empty default (`AutonomyTaskStore.kt`).
pub const PLAN_VERSION: u64 = 2;
pub const STRATEGY: &str = "plan-runner";
pub const SOURCE: &str = "routine";
/// Longest contact name a call step carries, and longest step wording.
const MAX_NAME: usize = 60;
const MAX_SAYS: usize = 80;

/// The switches a plan may flip with nobody watching: each is one system-service call
/// that leaves the screen alone and reaches nobody. Not the media keys (something else
/// may be playing), not the lock, timers or alarms (they start the Clock app), not
/// brightness (it opens a settings screen when not yet allowed).
pub const PLAN_SWITCHES: &[&str] = &[
    "flashlight_on",
    "flashlight_off",
    "dnd_on",
    "dnd_off",
    "ringer_normal",
    "ringer_vibrate",
    "ringer_silent",
    "volume_up",
    "volume_down",
    "auto_rotate_on",
    "auto_rotate_off",
];

/// The apps a call step may name.
const CALL_APPS: &[&str] = &["phone", "whatsapp"];

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    let a = args.clone();
    Some(match name {
        "routine_plan" => run(a, |(prompt,): (String,)| compile_routine(&prompt)),
        "check_plan" => run(a, |(plan,): (Value,)| check_plan(&plan)),
        _ => return None,
    })
}

/// The typed plan a routine's words compile to, or `None` when any part of them needs
/// the model or isn't a step a plan may take. Learned phrasings are not used: a plan
/// follows from the routine's own words alone.
pub fn compile_routine(prompt: &str) -> Option<Value> {
    let calls = match direct_command(prompt, false, &[]) {
        Some(one) => vec![one],
        None => direct_chain(prompt, false, &[])?,
    };
    if calls.is_empty() || calls.len() > MAX_CHAIN {
        return None;
    }
    let steps = calls.iter().map(step_of).collect::<Option<Vec<Value>>>()?;
    let plan = json!({
        "version": PLAN_VERSION,
        "strategy": STRATEGY,
        "source": SOURCE,
        "steps": steps,
    });
    // Never hand out a plan the strict reader would refuse.
    check_plan(&plan).ok.then_some(plan)
}

/// One direct command as a plan step, or `None` for one a plan may not take.
fn step_of(call: &DirectCall) -> Option<Value> {
    let says = says(call)?;
    match &call.command {
        DirectCommand::DeviceControl { action } if PLAN_SWITCHES.contains(action) => {
            Some(json!({"kind": "device", "action": action, "says": says}))
        }
        DirectCommand::SetVolume { level } if *level <= 100 => {
            Some(json!({"kind": "volume", "level": level, "says": says}))
        }
        DirectCommand::CallContact { to, app } => {
            Some(json!({"kind": "call", "to": js::trim(to), "app": app, "says": says}))
        }
        _ => None,
    }
}

/// A step in words ("turn Do Not Disturb on"), for the form and the result notification.
fn says(call: &DirectCall) -> Option<String> {
    let step: Step = serde_json::from_value(serde_json::to_value(call).ok()?).ok()?;
    Some(describe(&step))
}

/// What [`check_plan`] found. Also read back from Kotlin's `PlanCore.check`, which the
/// overnight self-test compares with this reader on the phone (`setup::self_test`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Verdict {
    pub ok: bool,
    /// Empty when ok; otherwise one short code, the same codes `PlanCore.check` gives.
    pub reason: String,
    pub steps: usize,
}

fn refuse(reason: &str) -> Verdict {
    Verdict {
        ok: false,
        reason: reason.to_owned(),
        steps: 0,
    }
}

/// Exactly these keys, no more and no fewer.
fn keys_are(o: &Map<String, Value>, want: &[&str]) -> bool {
    o.len() == want.len() && want.iter().all(|k| o.contains_key(*k))
}

/// Printable text of 1..=`max` characters, trimmed already.
fn clean_text(v: Option<&Value>, max: usize) -> bool {
    v.and_then(Value::as_str).is_some_and(|s| {
        let n = s.chars().count();
        (1..=max).contains(&n) && s.trim() == s && !s.chars().any(char::is_control)
    })
}

/// Read a stored plan strictly. Anything this doesn't know is refused: a plan is only
/// ever run when every field is one this reader understands.
pub fn check_plan(plan: &Value) -> Verdict {
    let Some(o) = plan.as_object() else {
        return refuse("not_object");
    };
    if !keys_are(o, &["version", "strategy", "source", "steps"]) {
        return refuse("bad_keys");
    }
    if o.get("version").and_then(Value::as_u64) != Some(PLAN_VERSION) {
        return refuse("bad_version");
    }
    if o.get("strategy").and_then(Value::as_str) != Some(STRATEGY)
        || o.get("source").and_then(Value::as_str) != Some(SOURCE)
    {
        return refuse("bad_strategy");
    }
    let Some(steps) = o.get("steps").and_then(Value::as_array) else {
        return refuse("bad_steps");
    };
    if steps.is_empty() || steps.len() > MAX_CHAIN {
        return refuse("bad_steps");
    }
    for (i, step) in steps.iter().enumerate() {
        let Some(s) = step.as_object() else {
            return refuse("bad_step");
        };
        if !clean_text(s.get("says"), MAX_SAYS) {
            return refuse("bad_says");
        }
        match s.get("kind").and_then(Value::as_str) {
            Some("device") => {
                if !keys_are(s, &["kind", "action", "says"]) {
                    return refuse("bad_step");
                }
                let action = s.get("action").and_then(Value::as_str).unwrap_or("");
                if !PLAN_SWITCHES.contains(&action) {
                    return refuse("action_not_allowed");
                }
            }
            Some("volume") => {
                if !keys_are(s, &["kind", "level", "says"]) {
                    return refuse("bad_step");
                }
                if s.get("level")
                    .and_then(Value::as_u64)
                    .is_none_or(|l| l > 100)
                {
                    return refuse("bad_level");
                }
            }
            Some("call") => {
                if !keys_are(s, &["kind", "to", "app", "says"]) {
                    return refuse("bad_step");
                }
                if !clean_text(s.get("to"), MAX_NAME) {
                    return refuse("bad_contact");
                }
                let app = s.get("app").and_then(Value::as_str).unwrap_or("");
                if !CALL_APPS.contains(&app) {
                    return refuse("bad_app");
                }
                // The call waits on the user's approval; nothing may be queued behind it.
                if i + 1 != steps.len() {
                    return refuse("call_not_last");
                }
            }
            _ => return refuse("unknown_kind"),
        }
    }
    Verdict {
        ok: true,
        reason: String::new(),
        steps: steps.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(plan: &Value) -> Vec<String> {
        plan["steps"]
            .as_array()
            .map(|s| {
                s.iter()
                    .map(|x| x["kind"].as_str().unwrap_or("").to_owned())
                    .collect()
            })
            .unwrap_or_default()
    }

    #[test]
    fn a_routine_of_switches_compiles_whole() {
        let plan = compile_routine("turn on do not disturb and set volume to 20");
        let plan = plan.unwrap_or(Value::Null);
        assert_eq!(kinds(&plan), ["device", "volume"]);
        assert_eq!(plan["steps"][0]["action"], "dnd_on");
        assert_eq!(plan["steps"][0]["says"], "turn Do Not Disturb on");
        assert_eq!(plan["steps"][1]["level"], 20);
        assert_eq!(plan["version"], 2);
        assert!(check_plan(&plan).ok);
    }

    #[test]
    fn one_command_is_a_plan_of_one() {
        let plan = compile_routine("turn on the flashlight").unwrap_or(Value::Null);
        assert_eq!(kinds(&plan), ["device"]);
        assert_eq!(check_plan(&plan).steps, 1);
    }

    #[test]
    fn a_call_compiles_last_and_only_as_a_call_step() {
        let plan = compile_routine("turn on dnd and call Mum").unwrap_or(Value::Null);
        assert_eq!(kinds(&plan), ["device", "call"]);
        assert_eq!(plan["steps"][1]["to"], "Mum");
        assert_eq!(plan["steps"][1]["app"], "phone");
    }

    #[test]
    fn anything_the_model_would_read_leaves_no_plan() {
        // The seeded starters are model routines: conditions, a TV, a PC.
        assert!(
            compile_routine("If the TV is set up, turn the TV off. Turn on Do Not Disturb.")
                .is_none()
        );
        assert!(compile_routine("turn on dnd and play lofi").is_none());
        assert!(compile_routine("brief me on the news").is_none());
        assert!(compile_routine("").is_none());
    }

    #[test]
    fn steps_that_start_an_app_or_lock_leave_no_plan() {
        // Timers, alarms and apps start an activity; the lock needs the accessibility service.
        assert!(compile_routine("set a timer for 5 minutes").is_none());
        assert!(compile_routine("set an alarm for 7").is_none());
        assert!(compile_routine("open spotify").is_none());
        assert!(compile_routine("turn on the torch and open spotify").is_none());
        assert!(compile_routine("what time is it").is_none());
    }

    fn base(steps: Value) -> Value {
        json!({"version": 2, "strategy": "plan-runner", "source": "routine", "steps": steps})
    }

    #[test]
    fn the_reader_refuses_anything_it_does_not_know() {
        let ok =
            base(json!([{"kind": "device", "action": "dnd_on", "says": "turn Do Not Disturb on"}]));
        assert!(check_plan(&ok).ok);
        let cases = [
            (json!([]), "bad_steps"),
            (json!("x"), "bad_steps"),
            (
                json!([{"kind": "device", "action": "lock_screen", "says": "lock"}]),
                "action_not_allowed",
            ),
            (
                json!([{"kind": "device", "action": "dnd_on", "says": "x", "extra": 1}]),
                "bad_step",
            ),
            (
                json!([{"kind": "volume", "level": 101, "says": "loud"}]),
                "bad_level",
            ),
            (
                json!([{"kind": "volume", "level": -1, "says": "x"}]),
                "bad_level",
            ),
            (
                json!([{"kind": "volume", "level": 10.5, "says": "x"}]),
                "bad_level",
            ),
            (
                json!([{"kind": "app", "name": "x", "says": "x"}]),
                "unknown_kind",
            ),
            (
                json!([{"kind": "device", "action": "dnd_on", "says": ""}]),
                "bad_says",
            ),
            (
                json!([{"kind": "device", "action": "dnd_on", "says": " padded"}]),
                "bad_says",
            ),
            (
                json!([{"kind": "call", "to": "Mum", "app": "phone", "says": "call Mum"},
                        {"kind": "device", "action": "dnd_on", "says": "dnd"}]),
                "call_not_last",
            ),
            (
                json!([{"kind": "call", "to": "Mum", "app": "telegram", "says": "c"}]),
                "bad_app",
            ),
            (
                json!([{"kind": "call", "to": "", "app": "phone", "says": "c"}]),
                "bad_contact",
            ),
            (
                json!([{"kind": "call", "to": "a\nb", "app": "phone", "says": "c"}]),
                "bad_contact",
            ),
        ];
        for (steps, reason) in cases {
            assert_eq!(check_plan(&base(steps.clone())).reason, reason, "{steps}");
        }
        let seven = Value::Array(vec![json!({"kind": "volume", "level": 1, "says": "v"}); 7]);
        assert_eq!(check_plan(&base(seven)).reason, "bad_steps");
        assert_eq!(check_plan(&json!([])).reason, "not_object");
        let mut v1 = ok.clone();
        v1["version"] = json!(1);
        assert_eq!(check_plan(&v1).reason, "bad_version");
        v1["version"] = json!("2");
        assert_eq!(check_plan(&v1).reason, "bad_version");
        let mut other = ok.clone();
        other["strategy"] = json!("observe-plan-act-verify");
        assert_eq!(check_plan(&other).reason, "bad_strategy");
        let mut more = ok;
        more["note"] = json!("hi");
        assert_eq!(check_plan(&more).reason, "bad_keys");
    }

    #[test]
    fn the_bridge_names_reach_it() {
        let plan = crate::bridge::call("schedule.routine_plan", json!(["turn off the torch"]));
        assert!(plan.is_ok_and(|p| p["steps"][0]["action"] == "flashlight_off"));
        let none = crate::bridge::call("schedule.routine_plan", json!(["play some jazz"]));
        assert!(none.is_ok_and(|p| p.is_null()));
        let verdict = crate::bridge::call("schedule.check_plan", json!([{"version": 2}]));
        assert!(verdict.is_ok_and(|v| v["ok"] == false && v["reason"] == "bad_keys"));
    }
}
