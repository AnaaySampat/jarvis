//! Turn a recorded demonstration into a typed workflow candidate
//! (`src/brain/memory/demonstration.ts`; the recorder is `DemoRecorder.kt`).
//!
//! The recorder keeps only stable anchors: resource ids and content descriptions,
//! never visible text or typed values. Each step's postcondition comes from the
//! screen the user's NEXT action happened on, which is exactly what has to be true
//! before the replay can take that action. A typed value becomes a parameter that
//! the caller supplies on each run. The candidate still has to pass
//! [`procedural::validate_workflow`] and collect three verified runs before it can run
//! on its own.

use super::procedural;
use super::CONSEQUENCE;
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

/// Longest procedure the schema accepts, including the opening `open_app`.
const MAX_STEPS: usize = 24;
const RESOURCE: &str = r"^(?:[A-Za-z][A-Za-z0-9_.]*:id\/)?[A-Za-z][A-Za-z0-9_.:-]{0,127}$";

/// One stable anchor seen on screen: how the recorder can find a control again.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Anchor {
    #[serde(default)]
    pub resource_id: String,
    #[serde(default)]
    pub content_description: String,
    /// How many visible controls carried this exact anchor.
    #[serde(default = "one")]
    pub count: u32,
}

fn one() -> u32 {
    1
}

/// One thing the user did.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// `tap`, `long_press`, `set_text` or `scroll`.
    pub kind: String,
    pub package: String,
    /// The control acted on, or `None` when it had no stable anchor.
    #[serde(default)]
    pub target: Option<Anchor>,
    #[serde(default)]
    pub password: bool,
    /// Scroll direction (`up`, `down`, `left`, `right`).
    #[serde(default)]
    pub direction: String,
    /// The anchors visible when it happened.
    #[serde(default)]
    pub before: Vec<Anchor>,
}

/// What `DemoRecorder.kt` hands over when recording stops.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    pub package: String,
    #[serde(default)]
    pub app_label: String,
    pub version_code: i64,
    #[serde(default)]
    pub events: Vec<Event>,
    /// The anchors visible when recording stopped.
    #[serde(default)]
    pub end: Vec<Anchor>,
    /// The recorder hit its step or time limit and dropped the rest.
    #[serde(default)]
    pub truncated: bool,
}

/// The compile verdict. `ok` exactly when `problems` is empty and `candidate` is set.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Compiled {
    pub ok: bool,
    pub problems: Vec<String>,
    /// A plain description of each step, for the review screen.
    pub steps: Vec<String>,
    pub candidate: Option<Value>,
}

fn key(anchor: &Anchor) -> (String, String) {
    (
        anchor.resource_id.clone(),
        anchor.content_description.clone(),
    )
}

fn has_anchor(anchor: &Anchor) -> bool {
    !anchor.resource_id.is_empty() || !anchor.content_description.is_empty()
}

fn consequential(anchor: &Anchor) -> bool {
    [&anchor.resource_id, &anchor.content_description]
        .iter()
        .any(|field| {
            let spaced = js::re(r"[_./:\-]+", "g").replace_all(field, " ");
            js::test(CONSEQUENCE, "i", &spaced)
        })
}

/// Would the workflow schema accept this anchor as a selector?
fn usable(anchor: &Anchor) -> bool {
    has_anchor(anchor)
        && !consequential(anchor)
        && (anchor.resource_id.is_empty() || js::test(RESOURCE, "", &anchor.resource_id))
        && js::utf16_len(&anchor.resource_id) <= 128
        && js::utf16_len(&anchor.content_description) <= 128
        && !anchor.content_description.chars().any(|c| c <= '\u{1f}')
}

/// The anchor as a workflow `StableSelector`.
fn selector(package: &str, anchor: &Anchor) -> Value {
    let mut out = Map::new();
    out.insert("packageName".into(), json!(package));
    if !anchor.resource_id.is_empty() {
        out.insert("resourceId".into(), json!(anchor.resource_id));
    }
    if !anchor.content_description.is_empty() {
        out.insert(
            "contentDescription".into(),
            json!(anchor.content_description),
        );
    }
    Value::Object(out)
}

/// How a control is named on the review screen.
fn label(anchor: &Anchor) -> String {
    if !anchor.content_description.is_empty() {
        return anchor.content_description.clone();
    }
    anchor
        .resource_id
        .rsplit_once(":id/")
        .map_or(anchor.resource_id.as_str(), |(_, name)| name)
        .replace('_', " ")
}

/// One step as the user reads it, on the review screen and on a saved playbook's card.
fn step_line(kind: &str, shown: &str, direction: &str) -> String {
    match kind {
        "tap" => format!("Tap “{shown}”"),
        "long_press" => format!("Long-press “{shown}”"),
        "set_text" => format!("Type into “{shown}”"),
        "scroll" => format!("Scroll {direction} in “{shown}”"),
        other => format!("{other} “{shown}”"),
    }
}

/// A parameter's name as words: `alarm_label` → "alarm label".
fn words(name: &str) -> String {
    name.replace('_', " ")
}

/// A saved workflow's steps in the review screen's words, for its card in Memory ▸
/// Playbooks (the store keeps no prose for a recorded workflow). `app` is the app's
/// label; empty falls back to its package name. A typed step names what it asks for.
pub fn describe_workflow(workflow: &Value, app: &str) -> Vec<String> {
    let Some(Value::Array(procedure)) = workflow.get("procedure") else {
        return Vec::new();
    };
    let text = |v: Option<&Value>| v.and_then(Value::as_str).unwrap_or("").to_owned();
    procedure
        .iter()
        .map(|step| {
            let kind = text(step.get("action"));
            if kind == "open_app" {
                let package = text(step.get("packageName"));
                return format!("Open {}", if app.is_empty() { &package } else { app });
            }
            let selector = step.get("selector");
            let anchor = Anchor {
                resource_id: text(selector.and_then(|s| s.get("resourceId"))),
                content_description: text(selector.and_then(|s| s.get("contentDescription"))),
                count: 1,
            };
            let line = step_line(&kind, &label(&anchor), &text(step.get("direction")));
            match step
                .get("value")
                .and_then(|v| v.get("parameter"))
                .and_then(Value::as_str)
            {
                Some(param) => format!("{line}: your {}", words(param)),
                None => line,
            }
        })
        .collect()
}

/// A parameter name from the field it fills: `search_src_text` → `search_src_text`,
/// "Alarm label" → `alarm_label`. Falls back to `text_<n>`. Unique within `taken`.
fn parameter_name(anchor: &Anchor, n: usize, taken: &HashSet<String>) -> String {
    let source = if anchor.content_description.is_empty() {
        anchor
            .resource_id
            .rsplit_once(":id/")
            .map_or(anchor.resource_id.as_str(), |(_, name)| name)
            .to_owned()
    } else {
        anchor.content_description.clone()
    };
    let mut name: String = source
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    name = js::re(r"_+", "g")
        .replace_all(&name, "_")
        .trim_matches('_')
        .chars()
        .take(40)
        .collect();
    let sensitive = js::test(
        r"\b(password|passcode|pin|otp|token|secret|credential|api key|card|cvv|account number|auth)\b",
        "i",
        &name.replace('_', " "),
    );
    if name.is_empty() || !name.starts_with(|c: char| c.is_ascii_alphabetic()) || sensitive {
        name = format!("text_{n}");
    }
    let base = name.clone();
    let mut i = 2;
    while taken.contains(&name) {
        name = format!("{base}_{i}");
        i += 1;
    }
    name
}

/// Merge repeats the recorder can't tell apart: one field typed in several
/// bursts, one list scrolled several times in a row.
fn coalesce(events: &[Event]) -> Vec<Event> {
    let mut out: Vec<Event> = Vec::new();
    for event in events {
        if let Some(last) = out.last() {
            let same_target = match (&last.target, &event.target) {
                (Some(a), Some(b)) => key(a) == key(b),
                _ => false,
            };
            let repeat = last.kind == event.kind
                && same_target
                && (event.kind == "set_text"
                    || (event.kind == "scroll" && last.direction == event.direction));
            if repeat {
                continue;
            }
        }
        out.push(event.clone());
    }
    out
}

/// The postconditions for a step that changed `before` into `after`. `next` is the
/// control the following step acts on, which must be on screen for it to run.
fn derived_postconditions(
    package: &str,
    before: &[Anchor],
    after: &[Anchor],
    next: Option<&Anchor>,
) -> Vec<Value> {
    let seen: HashSet<(String, String)> = before.iter().map(key).collect();
    // Descriptions with digits (a clock time, a count) differ from run to run, and an
    // id is steadier than a description, so ids come first.
    let mut appeared: Vec<&Anchor> = after
        .iter()
        .filter(|a| {
            a.count == 1
                && usable(a)
                && !seen.contains(&key(a))
                && !a.content_description.chars().any(|c| c.is_ascii_digit())
        })
        .collect();
    appeared.sort_by_key(|a| a.resource_id.is_empty());
    let present = |a: &Anchor| json!({"kind": "element_present", "selector": selector(package, a)});
    let next_on_screen =
        next.filter(|n| usable(n) && after.iter().any(|a| key(a) == key(n) && a.count == 1));
    if let Some(n) = next_on_screen.filter(|n| appeared.iter().any(|a| key(a) == key(n))) {
        return vec![present(n)];
    }
    if let Some(first) = appeared.first() {
        let mut out = vec![present(first)];
        if let Some(n) = next_on_screen {
            out.push(present(n));
        }
        return out;
    }
    // Nothing new appeared (a toggle, a scroll, a selection on the same screen):
    // the screen's structure must still have changed.
    let mut out = vec![json!({"kind": "structure_changed", "scope": "active_window"})];
    if let Some(n) = next_on_screen {
        out.push(present(n));
    }
    out
}

/// Compile `recording` into a workflow candidate named `name`, triggered by `triggers`.
pub fn compile_demonstration(recording: &Recording, name: &str, triggers: &[String]) -> Compiled {
    let package = recording.package.as_str();
    let app = if recording.app_label.is_empty() {
        package
    } else {
        recording.app_label.as_str()
    };
    let mut problems: Vec<String> = Vec::new();
    let mut descriptions = vec![format!("Open {app}")];

    if recording.truncated {
        problems.push(
            "The recording hit its length limit, so its end is missing. Record a shorter task."
                .into(),
        );
    }
    let events = coalesce(&recording.events);
    if events.is_empty() {
        problems.push(format!(
            "Nothing was recorded in {app}. Tap through the task once, then finish."
        ));
    }
    if events.len() + 1 > MAX_STEPS {
        problems.push(format!(
            "That's {} steps; a learned task can have at most {}.",
            events.len(),
            MAX_STEPS - 1
        ));
    }

    let mut parameters: Vec<Value> = Vec::new();
    let mut taken: HashSet<String> = HashSet::new();
    let mut procedure: Vec<Value> = Vec::new();

    for (i, event) in events.iter().enumerate() {
        let n = i + 1;
        if event.package != package {
            problems.push(format!(
                "Step {n} happened outside {app}. A learned task has to stay in one app."
            ));
            continue;
        }
        let Some(target) = event.target.as_ref().filter(|t| has_anchor(t)) else {
            problems.push(format!(
                "Step {n}: that control has no id or description, so JARVIS couldn't find it again reliably."
            ));
            descriptions.push(format!(
                "{}: an unnamed control",
                event.kind.replace('_', " ")
            ));
            continue;
        };
        let shown = label(target);
        descriptions.push(step_line(&event.kind, &shown, &event.direction));
        if event.password {
            problems.push(format!(
                "Step {n} types into a password field. JARVIS never learns passwords."
            ));
            continue;
        }
        if consequential(target) {
            problems.push(format!(
                "Step {n} (“{shown}”) sends, deletes, pays, installs or signs in. Those steps can't be learned."
            ));
            continue;
        }
        if target.count == 0 {
            problems.push(format!(
                "Step {n}: “{shown}” had already left the screen when JARVIS looked, so it can't be checked on a replay."
            ));
            continue;
        }
        if target.count != 1 {
            problems.push(format!(
                "Step {n}: {} controls on that screen look like “{shown}”, so JARVIS couldn't tell which one you meant.",
                target.count
            ));
            continue;
        }
        if !usable(target) {
            problems.push(format!("Step {n}: “{shown}” has an id JARVIS can't store."));
            continue;
        }
        if !["tap", "long_press", "set_text", "scroll"].contains(&event.kind.as_str()) {
            problems.push(format!("Step {n} is an action JARVIS can't replay."));
            continue;
        }
        if event.kind == "scroll"
            && !["up", "down", "left", "right"].contains(&event.direction.as_str())
        {
            problems.push(format!("Step {n}: the scroll direction wasn't recorded."));
            continue;
        }

        let after = events.get(i + 1).map_or(&recording.end, |e| &e.before);
        let next = events.get(i + 1).and_then(|e| e.target.as_ref());
        let mut step = Map::new();
        step.insert("stepId".into(), json!(format!("s{n}")));
        step.insert("action".into(), json!(event.kind));
        step.insert("selector".into(), selector(package, target));
        if event.kind == "set_text" {
            let param = parameter_name(target, parameters.len() + 1, &taken);
            taken.insert(param.clone());
            parameters.push(json!({"name": param, "type": "text", "required": true}));
            step.insert("value".into(), json!({ "parameter": param }));
            step.insert(
                "postconditions".into(),
                json!([{
                    "kind": "element_value",
                    "selector": selector(package, target),
                    "value": { "parameter": param },
                }]),
            );
        } else {
            if event.kind == "scroll" {
                step.insert("direction".into(), json!(event.direction));
            }
            step.insert(
                "postconditions".into(),
                Value::Array(derived_postconditions(package, &event.before, after, next)),
            );
        }
        procedure.push(Value::Object(step));
    }

    // Launching the app must land where the demonstration started.
    let mut opened = vec![json!({"kind": "app_foreground", "packageName": package})];
    if let Some(first) = events.first() {
        if let Some(target) = first.target.as_ref().filter(|t| usable(t)) {
            let unique = first
                .before
                .iter()
                .any(|a| key(a) == key(target) && a.count == 1);
            if unique {
                opened.push(
                    json!({"kind": "element_present", "selector": selector(package, target)}),
                );
            }
        }
    }
    procedure.insert(
        0,
        json!({"stepId": "s0", "action": "open_app", "packageName": package, "postconditions": opened}),
    );

    let candidate = json!({
        "name": js::trim(name),
        "triggers": triggers.iter().map(|t| js::trim(t)).filter(|t| !t.is_empty()).collect::<Vec<_>>(),
        "app": {"packageName": package, "minVersionCode": recording.version_code},
        "parameters": parameters,
        "preconditions": [{"kind": "app_foreground", "packageName": package}],
        "procedure": procedure,
        // A demonstration can change things in the app, so a replay is never retried blind.
        "risk": "R1",
        "idempotency": "verify_before_retry",
    });

    if problems.is_empty() {
        let mut playbook = candidate.as_object().cloned().unwrap_or_default();
        playbook.insert("schemaVersion".into(), json!(2));
        playbook.insert("workflowId".into(), json!("wf_demo"));
        playbook.insert("revision".into(), json!(1));
        let playbook = Value::Object(playbook);
        let verdict = procedural::validate_workflow(&playbook, true);
        problems.extend(verdict.errors);
    }
    let ok = problems.is_empty();
    Compiled {
        ok,
        problems,
        steps: descriptions,
        candidate: ok.then_some(candidate),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PKG: &str = "com.google.android.deskclock";

    fn anchor(id: &str, desc: &str) -> Anchor {
        Anchor {
            resource_id: if id.is_empty() {
                String::new()
            } else {
                format!("{PKG}:id/{id}")
            },
            content_description: desc.into(),
            count: 1,
        }
    }

    fn event(kind: &str, target: Option<Anchor>, before: Vec<Anchor>) -> Event {
        Event {
            kind: kind.into(),
            package: PKG.into(),
            target,
            password: false,
            direction: String::new(),
            before,
        }
    }

    fn recording(events: Vec<Event>, end: Vec<Anchor>) -> Recording {
        Recording {
            package: PKG.into(),
            app_label: "Clock".into(),
            version_code: 1234,
            events,
            end,
            truncated: false,
        }
    }

    fn compile(r: &Recording) -> Compiled {
        compile_demonstration(r, "Label an alarm", &["label my alarm".into()])
    }

    /// Clock: tap the add button, tap OK on the picker, type a label.
    fn alarm_demo() -> Recording {
        let fab = anchor("fab", "Add alarm");
        let ok = anchor("material_timepicker_ok_button", "");
        let label = anchor("edit_label", "Alarm label");
        recording(
            vec![
                event(
                    "tap",
                    Some(fab.clone()),
                    vec![fab.clone(), anchor("tab_alarm", "Alarm")],
                ),
                event(
                    "tap",
                    Some(ok.clone()),
                    vec![ok.clone(), anchor("hours", "")],
                ),
                event(
                    "set_text",
                    Some(label.clone()),
                    vec![label.clone(), fab.clone()],
                ),
                event(
                    "set_text",
                    Some(label.clone()),
                    vec![label.clone(), fab.clone()],
                ),
            ],
            vec![label, fab],
        )
    }

    #[test]
    fn a_clean_demonstration_compiles_to_a_valid_candidate() {
        let out = compile(&alarm_demo());
        assert_eq!(out.problems, Vec::<String>::new());
        assert!(out.ok);
        let c = out.candidate.unwrap();
        let procedure = c["procedure"].as_array().unwrap();
        // open + tap + tap + one merged set_text
        assert_eq!(procedure.len(), 4);
        assert_eq!(procedure[0]["action"], "open_app");
        assert_eq!(
            procedure[0]["postconditions"][1]["selector"]["contentDescription"],
            "Add alarm"
        );
        // The picker's OK appeared after the first tap and is what the next step needs.
        assert_eq!(
            procedure[1]["postconditions"],
            json!([{"kind": "element_present", "selector": {"packageName": PKG, "resourceId": format!("{PKG}:id/material_timepicker_ok_button")}}])
        );
        // Typed text is a parameter, never a value.
        assert_eq!(procedure[3]["value"], json!({"parameter": "alarm_label"}));
        assert_eq!(procedure[3]["postconditions"][0]["kind"], "element_value");
        assert_eq!(
            c["parameters"],
            json!([{"name": "alarm_label", "type": "text", "required": true}])
        );
        assert_eq!(out.steps[0], "Open Clock");
        assert_eq!(out.steps[1], "Tap “Add alarm”");
        assert_eq!(out.steps[3], "Type into “Alarm label”");
    }

    #[test]
    fn nothing_new_on_screen_falls_back_to_a_structure_change() {
        let toggle = anchor("onoff", "Alarm on");
        let r = recording(
            vec![event("tap", Some(toggle.clone()), vec![toggle.clone()])],
            vec![toggle],
        );
        let c = compile(&r).candidate.unwrap();
        assert_eq!(
            c["procedure"][1]["postconditions"],
            json!([{"kind": "structure_changed", "scope": "active_window"}])
        );
    }

    #[test]
    fn unlearnable_steps_are_named_plainly() {
        let mut demo = alarm_demo();
        demo.events[0].target = Some(anchor("", ""));
        demo.events[1].target.as_mut().unwrap().count = 3;
        demo.events[2].password = true;
        let out = compile(&demo);
        assert!(!out.ok);
        assert!(out.candidate.is_none());
        assert!(out.problems[0].starts_with("Step 1: that control has no id"));
        assert!(out.problems[1].contains("3 controls on that screen"));
        assert!(out.problems[2].contains("password field"));
    }

    #[test]
    fn consequential_steps_and_other_apps_are_refused() {
        let send = anchor("send_button", "");
        let mut r = recording(vec![event("tap", Some(send.clone()), vec![send])], vec![]);
        assert!(compile(&r).problems[0].contains("can't be learned"));
        r.events[0].target = Some(anchor("fab", "Add alarm"));
        r.events[0].package = "com.android.settings".into();
        assert!(compile(&r).problems[0].contains("outside Clock"));
    }

    #[test]
    fn empty_long_and_truncated_recordings_explain_themselves() {
        assert!(compile(&recording(vec![], vec![])).problems[0].starts_with("Nothing was recorded"));
        let tab = anchor("tab", "Alarm");
        let many: Vec<Event> = (0..30)
            .map(|i| {
                let a = anchor(&format!("b{i}"), "");
                event("tap", Some(a.clone()), vec![a])
            })
            .collect();
        let long = compile(&recording(many, vec![tab]));
        assert!(long.problems.iter().any(|p| p.contains("at most 23")));
        let mut cut = alarm_demo();
        cut.truncated = true;
        assert!(compile(&cut).problems[0].contains("length limit"));
    }

    #[test]
    fn unsafe_names_are_caught_by_the_schema() {
        let out = compile_demonstration(&alarm_demo(), "Delete alarms", &[]);
        assert!(out.problems.contains(&"workflow name is unsafe".to_owned()));
    }

    #[test]
    fn a_saved_workflow_reads_back_as_its_review_steps() {
        let c = compile(&alarm_demo());
        let saved = c.candidate.expect("candidate");
        let lines = describe_workflow(&saved, "Clock");
        // Same words as the review screen, plus what a typed step asks for.
        assert_eq!(lines[0], "Open Clock");
        assert_eq!(lines.len(), c.steps.len());
        for (read, reviewed) in lines.iter().zip(&c.steps).skip(1) {
            assert!(read.starts_with(reviewed.as_str()), "{read} vs {reviewed}");
        }
        assert!(lines.iter().any(|l| l.ends_with(": your alarm label")));
        assert_eq!(
            describe_workflow(&saved, "")[0],
            "Open com.google.android.deskclock"
        );
        assert!(describe_workflow(&json!({}), "Clock").is_empty());
    }

    #[test]
    fn parameter_names_are_safe_and_unique() {
        let mut taken = HashSet::new();
        assert_eq!(
            parameter_name(&anchor("search_src_text", ""), 1, &taken),
            "search_src_text"
        );
        taken.insert("search_src_text".to_owned());
        assert_eq!(
            parameter_name(&anchor("search_src_text", ""), 2, &taken),
            "search_src_text_2"
        );
        assert_eq!(parameter_name(&anchor("", "PIN code"), 3, &taken), "text_3");
        assert_eq!(parameter_name(&anchor("", "123"), 4, &taken), "text_4");
    }

    #[test]
    fn steady_anchors_are_preferred_for_postconditions() {
        let tap = anchor("go", "Go");
        let clock = anchor("", "7:05 AM");
        let title = anchor("", "Details");
        let header = anchor("header", "");
        let r = recording(
            vec![event("tap", Some(tap.clone()), vec![tap])],
            vec![clock, title, header],
        );
        let c = compile(&r).candidate.unwrap();
        assert_eq!(
            c["procedure"][1]["postconditions"][0]["selector"]["resourceId"],
            format!("{PKG}:id/header")
        );
    }

    #[test]
    fn repeated_scrolls_merge_but_direction_changes_do_not() {
        let list = anchor("list", "");
        let mut a = event("scroll", Some(list.clone()), vec![list.clone()]);
        a.direction = "down".into();
        let mut b = a.clone();
        b.direction = "up".into();
        let merged = coalesce(&[a.clone(), a.clone(), b, a]);
        assert_eq!(merged.len(), 3);
    }
}
