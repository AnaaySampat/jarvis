//! Turn a recorded demonstration into a typed workflow candidate
//! (`src/brain/memory/demonstration.ts`; the recorder is `DemoRecorder.kt`).
//!
//! The recorder keeps only stable anchors: resource ids and content descriptions,
//! never visible text or typed values. Each step's postcondition comes from the
//! screen the user's NEXT action happened on, which is exactly what has to be true
//! before the replay can take that action. A typed value becomes a parameter that
//! the caller supplies on each run.
//!
//! The same compiler reads an operator trace (MASTERPLAN F6, `OperatorTrace.kt`): what the
//! operator did on a task the checker passed, recorded at execution time under the same
//! rules. A trace adds three things a demonstration doesn't have: each step's risk as the
//! operator's policy judged it (a step that needed the user's OK is never learned), Enter
//! in a search box, and a "text reference": the tapped row's words equalled a value the
//! task typed or a phrase of its goal. That becomes a `textEquals` selector, "the row whose
//! text equals {parameter}", so the words themselves are never stored, only which value
//! they matched. The candidate still has to pass
//! [`procedural::validate_workflow`] and collect three verified runs before it can run
//! on its own.

use super::atlas;
use super::procedural;
use super::CONSEQUENCE;
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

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

/// The tapped row's words equalled a value of the run (never the words themselves).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRef {
    /// `typed` (a value an earlier step typed) or `goal` (a phrase of the task's goal).
    pub source: String,
    /// For `typed`: the index, in the recording's events, of the step that typed it.
    #[serde(default)]
    pub event: Option<usize>,
    /// The resource id of the view that showed the words.
    #[serde(default)]
    pub resource_id: String,
    /// How many views with that id showed those words.
    #[serde(default)]
    pub count: u32,
}

/// One thing the user (or, in a trace, the operator) did.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    /// `tap`, `long_press`, `set_text` or `scroll`; a trace adds `open_app`, `back`,
    /// `press_enter`, and kinds that can't be replayed (`home`, `tap_point`, `drag`,
    /// `type_more`, `quick_settings`).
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
    /// A trace's step risk as the operator's policy judged it (`R0`–`R3`).
    #[serde(default)]
    pub risk: String,
    #[serde(default)]
    pub text_ref: Option<TextRef>,
}

/// Where a value of the run sat in the trace's goal (App Atlas): words `[from, to)` of the
/// goal as `wordsKey` reads it. `typed`: the value the step at `event` typed; `goal`: the
/// phrase the tap at `event` picked a row by. The words themselves are in the goal.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalSlot {
    pub source: String,
    pub event: usize,
    pub from: usize,
    pub to: usize,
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
    /// `trace` for an operator trace; empty for a demonstration.
    #[serde(default)]
    pub source: String,
    /// A trace's task, as the user asked it (`OperatorTraceStore.kt` keeps it).
    #[serde(default)]
    pub goal: String,
    /// Where the run's values sat in [`Recording::goal`].
    #[serde(default)]
    pub goal_slots: Vec<GoalSlot>,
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

/// Enter submits a search, but in a chat box it sends (see `procedural::SEARCH_FIELD`).
fn search_field(anchor: &Anchor) -> bool {
    js::test(
        r"search|query|find|url|omnibox",
        "i",
        &format!("{} {}", anchor.resource_id, anchor.content_description),
    )
}

fn consequential(anchor: &Anchor) -> bool {
    [&anchor.resource_id, &anchor.content_description]
        .iter()
        .any(|field| {
            let spaced = js::re(r"[_./:\-]+", "g").replace_all(field, " ");
            js::test(CONSEQUENCE, "i", &spaced)
        })
}

/// May this anchor be a brink tap's selector: named alone on screen, storable, and a Send
/// rather than a Pay ([`atlas::brinkable`])?
fn brink_ok(anchor: &Anchor) -> bool {
    has_anchor(anchor)
        && anchor.count == 1
        && (anchor.resource_id.is_empty() || js::test(RESOURCE, "", &anchor.resource_id))
        && js::utf16_len(&anchor.resource_id) <= 128
        && js::utf16_len(&label(anchor)) <= 40
        && !anchor.content_description.chars().any(|c| c <= '\u{1f}')
        && atlas::brinkable(&format!(
            "{} {}",
            anchor.resource_id, anchor.content_description
        ))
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
        "press_enter" => format!("Press Enter in “{shown}”"),
        "back" => "Go back".to_owned(),
        other => format!("{other} “{shown}”"),
    }
}

/// A step that picks a row by its words: "Tap the “title” row that says your contact".
fn text_line(kind: &str, shown: &str, param: &str) -> String {
    let verb = if kind == "long_press" {
        "Long-press"
    } else {
        "Tap"
    };
    format!("{verb} the “{shown}” row that says your {}", words(param))
}

/// The last tap a playbook leaves to the user: "Leave “Send” for you to press".
fn handoff_line(shown: &str) -> String {
    format!("Leave “{shown}” for you to press")
}

/// A trace's last tap on Send (or the like) that a replay asks about before pressing.
fn brink_line(shown: &str) -> String {
    format!("Ask you, then tap “{shown}”")
}

/// A step JARVIS couldn't name: "Tap an unnamed control".
fn unnamed_line(kind: &str) -> String {
    match kind {
        "tap" => "Tap an unnamed control".to_owned(),
        "long_press" => "Long-press an unnamed control".to_owned(),
        "set_text" => "Type into an unnamed control".to_owned(),
        "scroll" => "Scroll an unnamed control".to_owned(),
        other => format!("{} an unnamed control", other.replace('_', " ")),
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
    let mut lines: Vec<String> = procedure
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
            if let Some(param) = selector
                .and_then(|s| s.get("textEquals"))
                .and_then(|v| v.get("parameter"))
                .and_then(Value::as_str)
            {
                return text_line(&kind, &label(&anchor), param);
            }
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
        .collect();
    if let Some(label) = workflow
        .get("handoff")
        .and_then(|h| h.get("label"))
        .and_then(Value::as_str)
    {
        lines.push(handoff_line(label));
    }
    if let Some(label) = workflow
        .get("brink")
        .and_then(|h| h.get("label"))
        .and_then(Value::as_str)
    {
        lines.push(brink_line(label));
    }
    lines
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
    // A chat's message box asks for "your message", not "your entry".
    if js::test(
        r"^(entry|compose|composer|message|msg|chat input|message input|input message|reply|compose text|message text)$",
        "i",
        &name.replace('_', " "),
    ) && !taken.contains("message")
    {
        return "message".to_owned();
    }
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
/// bursts, one list scrolled several times in a row. Returns the kept events, the
/// recorded index of each, and, for every recorded index, the recorded index of the event
/// it was merged into.
fn coalesce(events: &[Event]) -> (Vec<Event>, Vec<usize>, Vec<usize>) {
    let mut out: Vec<Event> = Vec::new();
    let mut kept_at: Vec<usize> = Vec::new();
    let mut alias: Vec<usize> = Vec::with_capacity(events.len());
    for (i, event) in events.iter().enumerate() {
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
                alias.push(*kept_at.last().unwrap_or(&i));
                continue;
            }
        }
        out.push(event.clone());
        kept_at.push(i);
        alias.push(i);
    }
    (out, kept_at, alias)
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
    let (mut events, mut kept_at, alias) = coalesce(&recording.events);
    // A trace starts by opening the app, which the workflow's own first step does.
    if events
        .first()
        .is_some_and(|e| e.kind == "open_app" && e.package == package)
    {
        events.remove(0);
        kept_at.remove(0);
    }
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
    let trace = recording.source == "trace";

    let mut parameters: Vec<Value> = Vec::new();
    let mut taken: HashSet<String> = HashSet::new();
    let mut procedure: Vec<Value> = Vec::new();
    // Recorded index of a typing step → the parameter it became.
    let mut typed_params: HashMap<usize, String> = HashMap::new();
    // Recorded index of a tap that picked a row by a phrase of the goal → its parameter.
    let mut goal_params: HashMap<usize, String> = HashMap::new();
    // The label of a last tap the playbook leaves to the user (Send).
    let mut handoff: Option<String> = None;
    // A trace's last tap on Send that the operator asked about and the user allowed: a
    // replay asks again, every run, before pressing it (App Atlas "brink replay").
    let mut brink: Option<Value> = None;
    let mut add_parameter = |anchor: &Anchor, parameters: &mut Vec<Value>| {
        let param = parameter_name(anchor, parameters.len() + 1, &taken);
        taken.insert(param.clone());
        parameters.push(json!({"name": param, "type": "text", "required": true}));
        param
    };

    for (i, event) in events.iter().enumerate() {
        let n = i + 1;
        // The number the review screen shows: its line 1 is "Open <app>".
        let at = i + 2;
        if event.package != package {
            problems.push(format!(
                "Step {at} happened outside {app}. A learned task has to stay in one app."
            ));
            descriptions.push("Something in another app".into());
            continue;
        }
        // What the operator's policy said when it acted. A demonstration has none: the
        // user did it themselves.
        let anchor_label = event.target.as_ref().filter(|t| has_anchor(t)).map(label);
        if trace
            && event.kind == "tap"
            && event.risk == "R2"
            && i + 1 == events.len()
            && !atlas::money_app(package)
        {
            if let Some(target) = event
                .target
                .as_ref()
                .filter(|t| brink_ok(t) && !event.password)
            {
                let shown = label(target);
                descriptions.push(brink_line(&shown));
                brink = Some(json!({
                    "label": shown,
                    "selector": selector(package, target),
                    "postconditions": derived_postconditions(package, &event.before, &recording.end, None),
                }));
                continue;
            }
        }
        if ["R2", "R3"].contains(&event.risk.as_str()) {
            problems.push(format!(
                "Step {at}{} needed your OK when JARVIS did it, because it can send, pay, share or change something. Steps like that can't be learned.",
                anchor_label.as_ref().map_or(String::new(), |l| format!(" (“{l}”)"))
            ));
            descriptions.push(step_line(
                &event.kind,
                anchor_label.as_deref().unwrap_or("a control"),
                &event.direction,
            ));
            continue;
        }
        if trace && !["R0", "R1"].contains(&event.risk.as_str()) {
            problems.push(format!(
                "Step {at} wasn't checked for risk when JARVIS did it, so it can't be learned."
            ));
            descriptions.push(step_line(
                &event.kind,
                anchor_label.as_deref().unwrap_or("a control"),
                &event.direction,
            ));
            continue;
        }
        match event.kind.as_str() {
            "open_app" => {
                problems.push(format!(
                    "Step {at} opens an app partway through. A learned task has to stay in one app."
                ));
                descriptions.push("Open an app".into());
                continue;
            }
            "home" => {
                problems.push(format!(
                    "Step {at} goes to the home screen. A learned task has to stay in one app."
                ));
                descriptions.push("Go home".into());
                continue;
            }
            "tap_point" | "drag" => {
                problems.push(format!(
                    "Step {at} touched a spot on the screen, not a named control, so it can't be replayed reliably."
                ));
                descriptions.push("Touch a spot on the screen".into());
                continue;
            }
            "type_more" => {
                problems.push(format!(
                    "Step {at} added to text already in a field, so a replay couldn't know the whole value."
                ));
                descriptions.push("Type more into a field".into());
                continue;
            }
            "back" => {
                let after = events.get(i + 1).map_or(&recording.end, |e| &e.before);
                let next = events.get(i + 1).and_then(|e| e.target.as_ref());
                descriptions.push(step_line("back", "", ""));
                procedure.push(json!({
                    "stepId": format!("s{n}"),
                    "action": "back",
                    "postconditions": derived_postconditions(package, &event.before, after, next),
                }));
                continue;
            }
            _ => {}
        }
        if !["tap", "long_press", "set_text", "scroll", "press_enter"]
            .contains(&event.kind.as_str())
        {
            problems.push(format!("Step {at} is an action JARVIS can't replay."));
            descriptions.push(event.kind.replace('_', " "));
            continue;
        }

        let target = event.target.as_ref().filter(|t| has_anchor(t));
        let plain = target.filter(|t| t.count == 1 && usable(t));
        // Filtering can leave a single result with an id shared by every contact.
        let by_text = event
            .text_ref
            .as_ref()
            .filter(|_| ["tap", "long_press"].contains(&event.kind.as_str()))
            .filter(|t| {
                plain.is_none_or(|a| {
                    t.source == "typed"
                        && a.resource_id == t.resource_id
                        && a.content_description.is_empty()
                })
            })
            .filter(|t| !t.resource_id.is_empty());
        if let Some(text_ref) = by_text {
            let row = Anchor {
                resource_id: text_ref.resource_id.clone(),
                content_description: String::new(),
                count: text_ref.count,
            };
            let shown = label(&row);
            let param = match text_ref.source.as_str() {
                "typed" => text_ref
                    .event
                    .and_then(|e| alias.get(e))
                    .and_then(|e| typed_params.get(e))
                    .cloned(),
                "goal" => None,
                _ => {
                    problems.push(format!("Step {at}: JARVIS can't tell what “{shown}” said."));
                    descriptions.push(step_line(&event.kind, &shown, ""));
                    continue;
                }
            };
            let line_param = param.clone().unwrap_or_else(|| words(&shown));
            descriptions.push(text_line(&event.kind, &shown, &line_param));
            if event.password {
                problems.push(format!(
                    "Step {at} is a password field. JARVIS never learns passwords."
                ));
                continue;
            }
            if consequential(&row) || target.is_some_and(consequential) {
                problems.push(format!(
                    "Step {at} (“{shown}”) sends, deletes, pays, installs or signs in. Those steps can't be learned."
                ));
                continue;
            }
            if !usable(&row) {
                problems.push(format!(
                    "Step {at}: “{shown}” has an id JARVIS can't store."
                ));
                continue;
            }
            if text_ref.count == 0 {
                problems.push(format!(
                    "Step {at}: the “{shown}” row had already left the screen when JARVIS looked, so it can't be checked on a replay."
                ));
                continue;
            }
            if text_ref.count != 1 {
                problems.push(format!(
                    "Step {at}: {} “{shown}” rows said the same thing, so JARVIS couldn't tell which one it picked.",
                    text_ref.count
                ));
                continue;
            }
            if text_ref.source == "typed" && param.is_none() {
                problems.push(format!(
                    "Step {at} picks the row that says what an earlier step typed, but that typing can't be learned."
                ));
                continue;
            }
            let param = match param {
                Some(p) => p,
                None => {
                    let p = add_parameter(&row, &mut parameters);
                    if let Some(at) = kept_at.get(i) {
                        goal_params.insert(*at, p.clone());
                    }
                    // The review line names the value it asks for.
                    if let Some(last) = descriptions.last_mut() {
                        *last = text_line(&event.kind, &shown, &p);
                    }
                    p
                }
            };
            let mut sel = selector(package, &row);
            if let Some(fields) = sel.as_object_mut() {
                fields.insert("textEquals".into(), json!({ "parameter": param }));
            }
            let after = events.get(i + 1).map_or(&recording.end, |e| &e.before);
            let next = events.get(i + 1).and_then(|e| e.target.as_ref());
            procedure.push(json!({
                "stepId": format!("s{n}"),
                "action": event.kind,
                "selector": sel,
                "postconditions": derived_postconditions(package, &event.before, after, next),
            }));
            continue;
        }

        let Some(target) = target else {
            problems.push(if ["tap", "long_press"].contains(&event.kind.as_str()) {
                format!(
                    "Step {at}: JARVIS couldn't name what you tapped (it has no id or description, or it was gone before JARVIS could look). If it's a row you searched for, type its full name in the search so JARVIS can pick the row that says it."
                )
            } else {
                format!(
                    "Step {at}: that control has no id or description, so JARVIS couldn't find it again reliably."
                )
            });
            descriptions.push(unnamed_line(&event.kind));
            continue;
        };
        let shown = label(target);
        descriptions.push(step_line(&event.kind, &shown, &event.direction));
        if event.password {
            problems.push(format!(
                "Step {at} types into a password field. JARVIS never learns passwords."
            ));
            continue;
        }
        if consequential(target) {
            // The last tap of a demonstration, on Send and the like: the playbook does
            // everything up to it and leaves that one tap to the user, every run. It is
            // never stored as a step, so a replay can't press it.
            if !trace
                && event.kind == "tap"
                && i + 1 == events.len()
                && js::utf16_len(&shown) <= 40
                && !shown.chars().any(|c| c <= '\u{1f}')
            {
                if let Some(last) = descriptions.last_mut() {
                    *last = handoff_line(&shown);
                }
                handoff = Some(shown);
                continue;
            }
            problems.push(format!(
                "Step {at} (“{shown}”) sends, deletes, pays, installs or signs in. JARVIS never presses that itself. If it's the last thing you do, finish recording right after it: the playbook then stops there and leaves that tap to you."
            ));
            continue;
        }
        if target.count == 0 {
            problems.push(format!(
                "Step {at}: “{shown}” had already left the screen when JARVIS looked, so it can't be checked on a replay."
            ));
            continue;
        }
        if target.count != 1 {
            problems.push(format!(
                "Step {at}: {} controls on that screen look like “{shown}”, so JARVIS couldn't tell which one you meant.",
                target.count
            ));
            continue;
        }
        if !usable(target) {
            problems.push(format!(
                "Step {at}: “{shown}” has an id JARVIS can't store."
            ));
            continue;
        }
        if event.kind == "scroll"
            && !["up", "down", "left", "right"].contains(&event.direction.as_str())
        {
            problems.push(format!("Step {at}: the scroll direction wasn't recorded."));
            continue;
        }
        if event.kind == "press_enter" && !search_field(target) {
            problems.push(format!(
                "Step {at} pressed Enter in “{shown}”, which isn't a search box. Enter can send a message there, so it can't be learned."
            ));
            continue;
        }

        let after = events.get(i + 1).map_or(&recording.end, |e| &e.before);
        let next = events.get(i + 1).and_then(|e| e.target.as_ref());
        let mut step = Map::new();
        step.insert("stepId".into(), json!(format!("s{n}")));
        step.insert("action".into(), json!(event.kind));
        step.insert("selector".into(), selector(package, target));
        if event.kind == "set_text" {
            let param = add_parameter(target, &mut parameters);
            if let Some(at) = kept_at.get(i) {
                typed_params.insert(*at, param.clone());
            }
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

    let mut candidate = json!({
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

    if let (Some(label), Some(fields)) = (handoff, candidate.as_object_mut()) {
        fields.insert("handoff".into(), json!({ "label": label }));
    }
    if let (Some(brink), Some(fields)) = (brink, candidate.as_object_mut()) {
        fields.insert("brink".into(), brink);
    }
    // App Atlas: the goal with its values as parameters, so the next request in the same
    // shape can run the skill directly. Only for a trace whose every value has its place.
    if trace && problems.is_empty() && !atlas::money_app(package) {
        let slots: Vec<atlas::Slot> = recording
            .goal_slots
            .iter()
            .filter_map(|g| {
                let parameter = match g.source.as_str() {
                    "typed" => alias.get(g.event).and_then(|e| typed_params.get(e)),
                    "goal" => goal_params.get(&g.event),
                    _ => None,
                }?;
                Some(atlas::Slot {
                    from: g.from,
                    to: g.to,
                    parameter: parameter.clone(),
                })
            })
            .collect();
        let names: Vec<String> = parameters
            .iter()
            .filter_map(|p| p.get("name").and_then(Value::as_str).map(str::to_owned))
            .collect();
        let words = atlas::words_key(&recording.goal);
        if let (Some(template), Some(fields)) = (
            atlas::build_template(&words, &slots, &names),
            candidate.as_object_mut(),
        ) {
            fields.insert("atlas".into(), json!({ "template": template }));
        }
    }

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
            risk: String::new(),
            text_ref: None,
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
            source: String::new(),
            goal: String::new(),
            goal_slots: Vec::new(),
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
        // Numbered as the review screen lists them: line 1 is "Open Clock".
        assert!(out.problems[0].starts_with("Step 2: JARVIS couldn't name what you tapped"));
        assert!(out.problems[1].starts_with("Step 3: 3 controls"));
        assert_eq!(out.steps[1], "Tap an unnamed control");
        assert!(out.problems[1].contains("3 controls on that screen"));
        assert!(out.problems[2].contains("password field"));
    }

    #[test]
    fn consequential_steps_and_other_apps_are_refused() {
        let send = anchor("send_button", "");
        let fab = anchor("fab", "Add alarm");
        // Send, then something else: JARVIS would have to press Send itself.
        let mut r = recording(
            vec![
                event("tap", Some(send.clone()), vec![send.clone()]),
                event("tap", Some(fab.clone()), vec![fab.clone()]),
            ],
            vec![],
        );
        let out = compile(&r);
        assert!(out.problems[0].starts_with("Step 2 (“send button”)"));
        assert!(out.problems[0].contains("never presses that itself"));
        // A trace never leaves a step to the user: a send there needed an OK.
        let t = trace(
            vec![traced("tap", Some(send.clone()), vec![send], "R1")],
            vec![],
        );
        assert!(compile(&t).problems[0].contains("never presses"));
        r.events.truncate(1);
        r.events[0].target = Some(anchor("fab", "Add alarm"));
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
        let (merged, kept_at, alias) = coalesce(&[a.clone(), a.clone(), b, a]);
        assert_eq!(merged.len(), 3);
        assert_eq!(kept_at, vec![0, 2, 3]);
        assert_eq!(alias, vec![0, 0, 2, 3]);
    }

    // ── Operator traces (F6) ──

    fn traced(kind: &str, target: Option<Anchor>, before: Vec<Anchor>, risk: &str) -> Event {
        Event {
            risk: risk.into(),
            ..event(kind, target, before)
        }
    }

    fn text_ref(source: &str, event: Option<usize>, id: &str, count: u32) -> Option<TextRef> {
        Some(TextRef {
            source: source.into(),
            event,
            resource_id: format!("{PKG}:id/{id}"),
            count,
        })
    }

    fn trace(events: Vec<Event>, end: Vec<Anchor>) -> Recording {
        Recording {
            source: "trace".into(),
            ..recording(events, end)
        }
    }

    /// Open the app, search for a name, pick the row that says it: every row shares one id.
    fn search_and_pick() -> Recording {
        let search = anchor("search_src_text", "Search");
        let row = Anchor {
            count: 4,
            ..anchor("contact_row", "")
        };
        let header = anchor("details_header", "");
        let mut open = traced("open_app", None, vec![], "R0");
        open.target = None;
        let mut pick = traced(
            "tap",
            Some(row.clone()),
            vec![search.clone(), row.clone()],
            "R1",
        );
        pick.text_ref = text_ref("typed", Some(2), "contact_name", 1);
        trace(
            vec![
                open,
                traced("set_text", Some(search.clone()), vec![search.clone()], "R1"),
                // A second burst into the same box: merged into the first.
                traced("set_text", Some(search.clone()), vec![search.clone()], "R1"),
                pick,
            ],
            vec![header],
        )
    }

    #[test]
    fn a_single_filtered_result_still_has_to_match_the_typed_name() {
        let mut recording = message_demo();
        recording.events[2].target = Some(anchor("conversations_row_contact_name", ""));
        let out = compile(&recording);
        let wf = out.candidate.expect("candidate");
        assert_eq!(
            wf["procedure"][2]["selector"]["textEquals"],
            json!({"parameter": "search_input"})
        );
    }

    #[test]
    fn a_trace_picks_the_row_that_says_what_it_typed() {
        let out = compile(&search_and_pick());
        assert_eq!(out.problems, Vec::<String>::new());
        let wf = out.candidate.expect("candidate");
        let procedure = wf["procedure"].as_array().expect("procedure");
        // open_app (the trace's own launch folds into s0), one set_text, one tap.
        assert_eq!(procedure.len(), 3);
        assert_eq!(procedure[2]["action"], "tap");
        assert_eq!(
            procedure[2]["selector"],
            json!({"packageName": PKG, "resourceId": format!("{PKG}:id/contact_name"),
                   "textEquals": {"parameter": "search"}})
        );
        // Only the typed value is a parameter: the row reuses it.
        assert_eq!(wf["parameters"].as_array().map(Vec::len), Some(1));
        assert_eq!(
            out.steps[2],
            "Tap the “contact name” row that says your search"
        );
        let lines = describe_workflow(&wf, "Clock");
        assert_eq!(lines[2], out.steps[2]);
        // No words from the screen anywhere in it, only anchors and parameter names.
        assert!(!wf.to_string().contains("Mom"));
    }

    #[test]
    fn a_goal_phrase_becomes_its_own_parameter() {
        let row = Anchor {
            count: 3,
            ..anchor("title", "")
        };
        let mut pick = traced("tap", Some(row.clone()), vec![row.clone()], "R1");
        pick.text_ref = text_ref("goal", None, "title", 1);
        let out = compile(&trace(vec![pick], vec![anchor("switch_widget", "")]));
        assert_eq!(out.problems, Vec::<String>::new());
        let wf = out.candidate.expect("candidate");
        assert_eq!(wf["parameters"][0]["name"], "title");
        assert_eq!(
            wf["procedure"][1]["selector"]["textEquals"],
            json!({"parameter": "title"})
        );
        assert_eq!(out.steps[1], "Tap the “title” row that says your title");
    }

    #[test]
    fn a_text_reference_needs_one_matching_row() {
        let row = Anchor {
            count: 3,
            ..anchor("title", "")
        };
        let mut pick = traced("tap", Some(row.clone()), vec![row.clone()], "R1");
        pick.text_ref = text_ref("goal", None, "title", 2);
        let out = compile(&trace(vec![pick.clone()], vec![]));
        assert!(out.problems[0].contains("2 “title” rows said the same thing"));
        pick.text_ref = text_ref("goal", None, "title", 0);
        assert!(compile(&trace(vec![pick.clone()], vec![])).problems[0].contains("left the screen"));
        // A row named by words that sends something is still refused.
        pick.text_ref = text_ref("goal", None, "send_button", 1);
        assert!(
            compile(&trace(vec![pick.clone()], vec![])).problems[0].contains("can't be learned")
        );
        // A typed reference to a step that wasn't learnable.
        pick.text_ref = text_ref("typed", Some(7), "title", 1);
        assert!(compile(&trace(vec![pick], vec![])).problems[0].contains("earlier step typed"));
    }

    #[test]
    fn a_unique_anchor_beats_the_words() {
        // The control names itself: no parameter needed for its words.
        let fab = anchor("fab", "Add alarm");
        let mut tap = traced("tap", Some(fab.clone()), vec![fab.clone()], "R1");
        tap.text_ref = text_ref("goal", None, "fab", 1);
        let out = compile(&trace(vec![tap], vec![anchor("hours", "")]));
        assert_eq!(out.problems, Vec::<String>::new());
        let wf = out.candidate.expect("candidate");
        assert!(wf["procedure"][1]["selector"].get("textEquals").is_none());
        assert_eq!(wf["parameters"], json!([]));
    }

    #[test]
    fn a_trace_refuses_what_needed_an_ok_or_wasnt_checked() {
        let fab = anchor("fab", "Add alarm");
        let out = compile(&trace(
            vec![traced("tap", Some(fab.clone()), vec![fab.clone()], "R2")],
            vec![],
        ));
        assert!(out.problems[0].contains("needed your OK"));
        let out = compile(&trace(
            vec![traced("tap", Some(fab.clone()), vec![fab.clone()], "")],
            vec![],
        ));
        assert!(out.problems[0].contains("wasn't checked for risk"));
        // A demonstration has no policy verdict and needs none.
        let out = compile(&recording(
            vec![event("tap", Some(fab.clone()), vec![fab])],
            vec![anchor("hours", "")],
        ));
        assert_eq!(out.problems, Vec::<String>::new());
    }

    #[test]
    fn steps_a_replay_cant_repeat_are_named() {
        let fab = anchor("fab", "Add alarm");
        let field = anchor("edit_label", "Alarm label");
        let kinds = [
            ("tap_point", "touched a spot"),
            ("drag", "touched a spot"),
            ("home", "home screen"),
            ("open_app", "opens an app partway"),
            ("type_more", "added to text"),
            ("quick_settings", "can't replay"),
        ];
        for (kind, says) in kinds {
            let out = compile(&trace(
                vec![
                    traced("tap", Some(fab.clone()), vec![fab.clone()], "R1"),
                    traced(kind, None, vec![], "R0"),
                ],
                vec![],
            ));
            assert!(
                out.problems.iter().any(|p| p.contains(says)),
                "{kind}: {:?}",
                out.problems
            );
        }
        // Enter outside a search box could send.
        let out = compile(&trace(
            vec![traced(
                "press_enter",
                Some(field.clone()),
                vec![field],
                "R1",
            )],
            vec![],
        ));
        assert!(out.problems[0].contains("isn't a search box"));
    }

    #[test]
    fn back_and_enter_in_a_search_box_compile() {
        let search = anchor("search_src_text", "Search");
        let results = anchor("results", "");
        let out = compile(&trace(
            vec![
                traced("set_text", Some(search.clone()), vec![search.clone()], "R1"),
                traced(
                    "press_enter",
                    Some(search.clone()),
                    vec![search.clone()],
                    "R1",
                ),
                traced("back", None, vec![search.clone(), results.clone()], "R0"),
            ],
            vec![search.clone()],
        ));
        assert_eq!(out.problems, Vec::<String>::new());
        assert_eq!(
            out.steps,
            vec![
                "Open Clock",
                "Type into “Search”",
                "Press Enter in “Search”",
                "Go back"
            ]
        );
        let wf = out.candidate.expect("candidate");
        assert_eq!(wf["procedure"][3]["action"], "back");
        assert!(wf["procedure"][3].get("selector").is_none());
        let lines = describe_workflow(&wf, "Clock");
        assert_eq!(lines[2], "Press Enter in “Search”");
        assert_eq!(lines[3], "Go back");
    }

    // ── Messaging someone (WhatsApp) ──

    /// Search for a contact, open their chat by the row that says the name, type a
    /// message, press Send. The row and Send were gone before the recorder could read
    /// them; it named the row by the words it showed (the value step 1 typed).
    fn message_demo() -> Recording {
        let search = anchor("search_input", "");
        let row = anchor("conversations_row_contact_name", "");
        let entry = anchor("entry", "");
        let send = anchor("send", "Send");
        let mut pick = event("tap", None, vec![search.clone(), row.clone()]);
        pick.text_ref = Some(TextRef {
            source: "typed".into(),
            event: Some(1),
            resource_id: row.resource_id.clone(),
            count: 1,
        });
        recording(
            vec![
                event("set_text", Some(search.clone()), vec![search.clone()]),
                event("set_text", Some(search.clone()), vec![search.clone()]),
                pick,
                event(
                    "tap",
                    Some(entry.clone()),
                    vec![entry.clone(), send.clone()],
                ),
                event(
                    "set_text",
                    Some(entry.clone()),
                    vec![entry.clone(), send.clone()],
                ),
                event("tap", Some(send.clone()), vec![entry.clone(), send.clone()]),
            ],
            vec![entry, send],
        )
    }

    #[test]
    fn a_message_playbook_stops_before_send_and_leaves_it_to_you() {
        let out = compile(&message_demo());
        assert_eq!(out.problems, Vec::<String>::new());
        assert_eq!(
            out.steps,
            vec![
                "Open Clock",
                "Type into “search input”",
                "Tap the “conversations row contact name” row that says your search input",
                "Tap “entry”",
                "Type into “entry”",
                "Leave “Send” for you to press",
            ]
        );
        let wf = out.candidate.expect("candidate");
        // Send is never a step: only its label, for the card.
        assert_eq!(wf["handoff"], json!({"label": "Send"}));
        assert!(!wf["procedure"].to_string().contains("send"));
        let procedure = wf["procedure"].as_array().expect("procedure");
        assert_eq!(procedure.len(), 5);
        assert_eq!(
            procedure[2]["selector"]["textEquals"],
            json!({"parameter": "search_input"})
        );
        assert_eq!(procedure[4]["value"], json!({"parameter": "message"}));
        assert_eq!(
            wf["parameters"],
            json!([
                {"name": "search_input", "type": "text", "required": true},
                {"name": "message", "type": "text", "required": true}
            ])
        );
        let lines = describe_workflow(&wf, "WhatsApp");
        assert_eq!(
            lines.last().map(String::as_str),
            Some("Leave “Send” for you to press")
        );
        assert_eq!(lines.len(), out.steps.len());
    }

    /// The same message task, done by the operator: the user allowed the Send.
    fn message_trace() -> Recording {
        let mut r = message_demo();
        r.source = "trace".into();
        for (i, e) in r.events.iter_mut().enumerate() {
            e.risk = if i == 5 { "R2" } else { "R1" }.into();
        }
        r.goal = "Message Dad saying hi there".into();
        r.goal_slots = vec![
            GoalSlot {
                source: "typed".into(),
                event: 1,
                from: 1,
                to: 2,
            },
            GoalSlot {
                source: "typed".into(),
                event: 4,
                from: 3,
                to: 5,
            },
        ];
        r
    }

    #[test]
    fn a_traced_send_becomes_a_step_jarvis_asks_about() {
        let out = compile_demonstration(&message_trace(), "Message Dad", &["message dad".into()]);
        // In a payment app the same Send is a payment: never learned.
        let mut upi = message_trace();
        upi.package = "com.phonepe.app".into();
        for e in upi.events.iter_mut() {
            e.package = upi.package.clone();
        }
        let refused = compile(&upi);
        assert!(refused
            .problems
            .iter()
            .any(|p| p.contains("needed your OK")));
        assert_eq!(out.problems, Vec::<String>::new());
        assert_eq!(
            out.steps.last().map(String::as_str),
            Some("Ask you, then tap “Send”")
        );
        let wf = out.candidate.expect("candidate");
        assert!(wf.get("handoff").is_none());
        assert_eq!(wf["brink"]["label"], "Send");
        assert_eq!(
            wf["brink"]["selector"],
            json!({"packageName": PKG, "resourceId": format!("{PKG}:id/send"), "contentDescription": "Send"})
        );
        // Send is still never one of the steps a replay runs on its own.
        assert!(!wf["procedure"].to_string().contains("id/send"));
        assert_eq!(
            wf["atlas"],
            json!({"template": "message {search_input} saying {message}"})
        );
        assert_eq!(
            describe_workflow(&wf, "WhatsApp")
                .last()
                .map(String::as_str),
            Some("Ask you, then tap “Send”")
        );
    }

    #[test]
    fn a_traced_pay_or_a_send_partway_is_never_learned() {
        let mut r = message_trace();
        if let Some(last) = r.events.last_mut() {
            last.target = Some(anchor("pay_button", "Pay"));
        }
        let out = compile(&r);
        assert!(out.problems.iter().any(|p| p.contains("needed your OK")));
        // A Send that isn't the last step can't be a brink either.
        let mut r = message_trace();
        let extra = r.events[3].clone();
        r.events.push(Event {
            risk: "R1".into(),
            ..extra
        });
        let out = compile(&r);
        assert!(out.problems.iter().any(|p| p.contains("needed your OK")));
        // A demonstration still leaves Send to you.
        let out = compile(&message_demo());
        assert!(out.candidate.expect("candidate").get("brink").is_none());
    }

    #[test]
    fn a_template_needs_every_value_in_the_goal() {
        let mut r = message_trace();
        r.goal_slots.pop();
        let wf = compile(&r).candidate.expect("candidate");
        assert!(wf.get("atlas").is_none());
    }

    #[test]
    fn a_step_left_to_you_must_be_a_bare_label() {
        let wf = compile(&message_demo()).candidate.expect("candidate");
        let mut playbook = wf.as_object().cloned().unwrap_or_default();
        playbook.insert("schemaVersion".into(), json!(2));
        playbook.insert("workflowId".into(), json!("wf_demo"));
        playbook.insert("revision".into(), json!(1));
        let ok = procedural::validate_workflow(&Value::Object(playbook.clone()), true);
        assert!(ok.ok, "{:?}", ok.errors);
        playbook.insert(
            "handoff".into(),
            json!({"label": "Send", "selector": {"resourceId": "send"}}),
        );
        let bad = procedural::validate_workflow(&Value::Object(playbook), true);
        assert!(bad
            .errors
            .contains(&"the step left to you is malformed".to_owned()));
    }

    #[test]
    fn a_message_box_asks_for_your_message() {
        let taken = HashSet::new();
        assert_eq!(parameter_name(&anchor("entry", ""), 1, &taken), "message");
        assert_eq!(parameter_name(&anchor("", "Message"), 1, &taken), "message");
        assert_eq!(
            parameter_name(&anchor("entry_point", ""), 1, &taken),
            "entry_point"
        );
    }
}
