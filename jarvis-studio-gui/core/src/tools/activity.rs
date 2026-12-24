//! Port of the projection half of `src/brain/toolActivity.ts` (ARCHITECTURE §3, "Tool
//! activity in chat"). This is a **security allowlist**: only titles from the fixed
//! table, only explicitly harmless numeric inputs, and fixed summary sentences ever
//! leave the execution layer. Never arbitrary arguments, payloads or exception text.
//!
//! The observer calls (`emitToolActivity`), `Date.now()` and `resultId()` stay in
//! TypeScript; each function here returns what to emit.

use super::jsval::{is_safe_integer, js_string, number_to_string};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// What a tool activity row is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolActivityState {
    Queued,
    Running,
    WaitingForApproval,
    Completed,
    Failed,
    Stopped,
    Unconfirmed,
    NotRun,
}

const STATES: [&str; 8] = [
    "queued",
    "running",
    "waiting_for_approval",
    "completed",
    "failed",
    "stopped",
    "unconfirmed",
    "not_run",
];

const TITLES: [(&str, &str); 62] = [
    ("web_search", "Search the web"),
    ("read_webpage", "Read a web page"),
    ("get_weather", "Check weather"),
    ("get_news", "Read news"),
    ("get_time", "Check the time"),
    ("get_day", "Check the date"),
    ("set_volume", "Set media volume"),
    ("set_timer", "Set a timer"),
    ("set_alarm", "Set an alarm"),
    ("manage_clock", "Check or change Clock"),
    ("device_control", "Control the phone"),
    ("open_application", "Open an app"),
    ("close_application", "Close an app"),
    ("open_website", "Open a website"),
    ("send_message", "Send a message"),
    ("call_contact", "Place a call"),
    ("navigate_to", "Start navigation"),
    ("play_media", "Play media"),
    ("read_notifications", "Read notifications"),
    ("act_on_notification", "Act on a notification"),
    ("what_did_i_miss", "Check what you missed"),
    ("forget_from_log", "Forget from the event log"),
    ("read_clipboard", "Read clipboard"),
    ("read_file", "Read a file"),
    ("list_directory", "List a folder"),
    ("open_saved_file", "Open a saved file"),
    ("manage_schedule", "Manage the agenda"),
    ("set_reminder", "Set a reminder"),
    ("manage_routine", "Manage a routine"),
    ("manage_standing_reminder", "Manage a standing reminder"),
    ("manage_mission", "Manage a mission"),
    ("class_timetable", "Look at your timetable"),
    ("manage_playbook", "Manage a playbook"),
    ("remember_fact", "Remember information"),
    ("forget_fact", "Forget information"),
    ("generate_image", "Generate an image"),
    ("make_qr_code", "Create a QR code"),
    ("make_artifact", "Make a page, document or code"),
    ("edit_artifact", "Edit a page, document or code"),
    ("take_screenshot", "Take a screenshot"),
    ("customize_screen", "Customize JARVIS"),
    ("control_interface", "Control JARVIS"),
    ("clear_conversation", "Clear the chat"),
    ("phone_task", "Run a phone task"),
    ("run_workflow", "Run a learned task"),
    ("pc_task", "Run a PC task"),
    ("pc_screenshot", "Check the PC screen"),
    ("pc_tool", "Read with a PC tool"),
    ("mcp_tool", "Use an MCP tool"),
    ("tv_control", "Control the TV"),
    ("wake_pc", "Wake the PC"),
    ("devices", "Use your devices"),
    ("device_plan", "Run a plan across devices"),
    ("find_places", "Find places"),
    ("get_directions", "Get directions"),
    ("set_my_location", "Set location"),
    ("consult_agent", "Consult an agent"),
    ("read_agent_result", "Read saved results"),
    ("check_action_outcome", "Check an action outcome"),
    ("request_tool_access", "Request tool access"),
    ("enable_phone_control", "Set up phone control"),
    ("load_tools", "Load tool group"),
];

/// Action-spec `type` → the tool name the model knows it by: the one reverse of each tool's
/// lowering (`ToolDef.lower`), also used for the availability gate (`availabilityForSpec`).
/// A type missing here is shown, and gated, under its own name.
const NAMES: [(&str, &str); 37] = [
    ("search_web", "web_search"),
    ("weather", "get_weather"),
    ("news", "get_news"),
    ("time", "get_time"),
    ("day", "get_day"),
    ("open_app", "open_application"),
    ("close_app", "close_application"),
    ("open_url", "open_website"),
    ("device", "device_control"),
    ("message", "send_message"),
    ("call", "call_contact"),
    ("navigate", "navigate_to"),
    ("notifications", "read_notifications"),
    ("notification_act", "act_on_notification"),
    ("missed", "what_did_i_miss"),
    ("log_forget", "forget_from_log"),
    ("clipboard", "read_clipboard"),
    ("list_dir", "list_directory"),
    ("open_file", "open_saved_file"),
    ("schedule", "manage_schedule"),
    ("reminder", "set_reminder"),
    ("routine", "manage_routine"),
    ("intent", "manage_standing_reminder"),
    ("mission", "manage_mission"),
    ("timetable", "class_timetable"),
    ("playbook", "manage_playbook"),
    ("remember", "remember_fact"),
    ("forget", "forget_fact"),
    ("screenshot", "take_screenshot"),
    ("qr_code", "make_qr_code"),
    ("artifact", "make_artifact"),
    ("screen", "customize_screen"),
    ("ui", "control_interface"),
    ("open_a11y_settings", "enable_phone_control"),
    ("set_location", "set_my_location"),
    ("places", "find_places"),
    ("directions", "get_directions"),
];

fn lookup(table: &[(&'static str, &'static str)], key: &str) -> Option<&'static str> {
    table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// The tool name an action spec is shown under.
pub fn activity_tool_name(spec_type: &str, do_text: &str) -> String {
    if spec_type == "clock" {
        return match do_text {
            "timer" => "set_timer",
            "alarm" => "set_alarm",
            _ => "manage_clock",
        }
        .to_owned();
    }
    lookup(&NAMES, spec_type).unwrap_or(spec_type).to_owned()
}

/// The only argument values `toolActivity` looks at; the facade picks them out of the
/// call's arguments (anything else never crosses into the core).
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct InputProbe {
    pub level: Value,
    pub seconds: Value,
    pub hour: Value,
    pub minute: Value,
    /// `String(args.agent)`.
    pub agent: Option<String>,
}

/// A tool's identity in the chat, minus the invocation id the facade adds.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Projection {
    pub tool: String,
    pub title: String,
    pub input: String,
}

/// `integer(value, min, max)`: a safe integer in range, else nothing.
fn integer(value: &Value, min: f64, max: f64) -> Option<i64> {
    let n = value.as_f64()?;
    (is_safe_integer(n) && n >= min && n <= max).then_some(n as i64)
}

/// Only explicitly harmless numeric inputs leave the execution layer. Never raw arguments.
pub fn tool_activity(name: &Value, probe: &InputProbe) -> Projection {
    let known = name.as_str().filter(|n| lookup(&TITLES, n).is_some());
    let tool = known.unwrap_or("unknown_tool");
    let volume = integer(&probe.level, 0.0, 100.0);
    let seconds = integer(&probe.seconds, 1.0, 2_147_483_647.0);
    let hour = integer(&probe.hour, 0.0, 23.0);
    let minute = integer(&probe.minute, 0.0, 59.0);
    let agent = probe
        .agent
        .as_deref()
        .filter(|a| matches!(*a, "research" | "files" | "scheduling" | "content"));
    let input = match (tool, volume, seconds, hour, minute, agent) {
        ("set_volume", Some(v), ..) => format!("Media volume: {v}%"),
        ("set_timer", _, Some(s), ..) => format!("Duration: {s} seconds"),
        ("set_alarm", _, _, Some(h), Some(m), _) => format!("Time: {h:02}:{m:02}"),
        ("consult_agent", .., Some(a)) => format!("Agent: {a}"),
        ("get_time" | "get_day" | "get_weather", ..) => "No input required".to_owned(),
        _ => "Inputs kept private".to_owned(),
    };
    Projection {
        tool: tool.to_owned(),
        title: lookup(&TITLES, tool)
            .unwrap_or("Unrecognized tool")
            .to_owned(),
        input,
    }
}

fn state_summary(state: &str) -> &'static str {
    match state {
        "queued" => "Waiting to run.",
        "running" => "The tool is running.",
        "waiting_for_approval" => "Waiting for your decision.",
        "completed" => "The tool's result was confirmed.",
        "failed" => "The tool reported a failure.",
        "stopped" => "Stopped; check any already-started action.",
        "unconfirmed" => "The outcome is unconfirmed. Check before retrying.",
        _ => "The call was not run.",
    }
}

const PROGRESS_KINDS: [&str; 9] = [
    "plan", "tap", "type", "scroll", "open", "search", "wait", "check", "step",
];

/// An identifier safe to keep: short, with no spaces or punctuation beyond `_:.-`.
fn safe_id(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
        .filter(|s| js::test(r"^[a-zA-Z0-9_:.-]{1,200}$", "", s))
}

/// `Number.isFinite(v)` for a value that crossed JSON.
fn finite(v: Option<&Value>) -> Option<&serde_json::Number> {
    v.and_then(|v| v.as_number())
}

/// Re-project on storage as well as emission; never trust arbitrary metadata.
pub fn sanitize_activity(event: &Value) -> Option<Value> {
    let id = safe_id(event.get("id"))?;
    let at = finite(event.get("at"))?;
    let state = event
        .get("state")
        .and_then(Value::as_str)
        .filter(|s| STATES.contains(s))?;
    let mut base = tool_activity(
        event.get("tool").unwrap_or(&Value::Null),
        &InputProbe::default(),
    );
    if let Some(input) = event.get("input") {
        if js::test(
            r"^(Media volume: (?:100|\d{1,2})%|Duration: \d{1,10} seconds|Time: (?:[01]\d|2[0-3]):[0-5]\d|Agent: (?:research|files|scheduling|content)|No input required)$",
            "",
            &js_string(input),
        ) {
            base.input = js_string(input);
        }
    }
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    out.insert("tool".into(), json!(base.tool));
    out.insert("title".into(), json!(base.title));
    out.insert("input".into(), json!(base.input));
    out.insert("state".into(), json!(state));
    out.insert("at".into(), Value::Number(at.clone()));
    if base.tool == "send_message"
        && state == "unconfirmed"
        && event.get("attached") == Some(&Value::Bool(true))
    {
        out.insert("attached".into(), json!(true));
        out.insert("summary".into(), json!("Attached. Tap Send in WhatsApp."));
    } else {
        out.insert("summary".into(), json!(state_summary(state)));
    }
    if let Some(parent) = safe_id(event.get("parentId")) {
        out.insert("parentId".into(), json!(parent));
    }
    if let Some(task) = safe_id(event.get("taskId")) {
        out.insert("taskId".into(), json!(task));
    }
    // A send parked on its notification: its row is settled when that decision is
    // (decisions.ts), instead of reading "Not run" after it went (device run 2026-12-17).
    if let Some(decision) = safe_id(event.get("decisionId")) {
        out.insert("decisionId".into(), json!(decision));
    }
    if let Some(elapsed) = finite(event.get("elapsedMs")) {
        if elapsed.as_f64().is_some_and(|ms| ms >= 0.0) {
            let capped = if elapsed.as_f64().is_some_and(|ms| ms > 604_800_000.0) {
                json!(604_800_000)
            } else {
                Value::Number(elapsed.clone())
            };
            out.insert("elapsedMs".into(), capped);
        }
    }
    if let Some(progress) = event.get("progress").and_then(sanitize_progress) {
        out.insert("progress".into(), progress);
    }
    Some(Value::Object(out))
}

fn sanitize_progress(progress: &Value) -> Option<Value> {
    let id = safe_id(progress.get("id"))?;
    let kind = progress
        .get("kind")
        .and_then(Value::as_str)
        .filter(|k| PROGRESS_KINDS.contains(k))?;
    let state = progress
        .get("state")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "reported" | "failed" | "planned"))?;
    let at = finite(progress.get("at"))?;
    Some(json!({"id": id, "kind": kind, "state": state, "at": at}))
}

/// The state and sentence a finished tool call is shown with.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Outcome {
    pub state: ToolActivityState,
    pub summary: &'static str,
}

/// Classify a finished call from its receipt. `error` is the tool's error code,
/// `acted` whether it reported having acted, `status`/`ok` the normalized receipt's.
///
/// Do not echo message bodies, file contents, model responses, URLs or exception
/// payloads: the summaries are fixed sentences keyed by the error code.
pub fn finish_activity(
    ran: bool,
    error: Option<&str>,
    acted: bool,
    status: &str,
    ok: bool,
) -> Outcome {
    let error_text = error.unwrap_or("");
    let refused = !acted
        && js::test(
            r"^(blocked|not_offered|not_implemented|permission_required|capability_unavailable|approval_denied|approval_unavailable|accessibility_disabled)$",
            "",
            error_text,
        );
    let state = if !ran {
        ToolActivityState::NotRun
    } else if error == Some("cancelled") {
        ToolActivityState::Stopped
    } else if acted && !ok {
        ToolActivityState::Unconfirmed
    } else if refused {
        ToolActivityState::NotRun
    } else if status == "unverified" || status == "partial" {
        ToolActivityState::Unconfirmed
    } else if status == "blocked" {
        ToolActivityState::NotRun
    } else if ok {
        ToolActivityState::Completed
    } else {
        ToolActivityState::Failed
    };
    let summary = match state {
        ToolActivityState::Completed => "The tool returned a verified result.",
        ToolActivityState::Unconfirmed => {
            "The requested outcome is not confirmed. Check before retrying."
        }
        ToolActivityState::Stopped => {
            "Stopped. Any already-started action still needs its receipt."
        }
        ToolActivityState::NotRun => not_run_reason(error_text),
        _ => "The tool reported a failure.",
    };
    Outcome { state, summary }
}

fn not_run_reason(error: &str) -> &'static str {
    match error {
        "invalid_tool_call" => "Not run. The tool name or arguments were rejected.",
        "not_offered" => "Not run. This tool is unavailable for this request.",
        "permission_required" => "Not run. Access is required before this tool can run.",
        "capability_unavailable" => "Not run. This tool is unavailable on this installation.",
        "approval_denied" => "Not run. You did not approve this action.",
        "approval_unavailable" => "Not run. Approval could not be requested.",
        "approval_parked" => "Not run yet. It is waiting for your OK on a notification.",
        "question_parked" => "Choose a person under “Waiting for you” in JARVIS.",
        "duplicate_operation" => "Not run. This action was already attempted.",
        "retry_refused" => "Not run. Repeating the earlier action could duplicate its effects.",
        "uncertain_previous_effect" => "Not run. An earlier action still needs confirmation.",
        "observe_before_continue" => "Not run. Current state must be checked before continuing.",
        _ => "Not run. The call was blocked or already completed.",
    }
}

/// Only call with a receipt already normalized and committed by the workflow journal.
pub fn reconcile_activity(status: &str) -> Outcome {
    match status {
        "succeeded" => Outcome {
            state: ToolActivityState::Completed,
            summary: "The original action's result was confirmed.",
        },
        "failed" => Outcome {
            state: ToolActivityState::Failed,
            summary: "The original action returned a failure.",
        },
        _ => Outcome {
            state: ToolActivityState::Unconfirmed,
            summary: "The original outcome is still unconfirmed.",
        },
    }
}

/// What `taskProgress` should do with one task event.
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Step {
    /// Not a step; nothing to show.
    Ignore,
    /// The task is running.
    Running,
    /// The task is waiting for the user's approval.
    WaitingForApproval,
    /// A step happened: its classified kind and state, never its text.
    Progress {
        id: String,
        kind: &'static str,
        state: &'static str,
    },
}

/// `(event.event, event.data, event.seq, sequence, context.id)`.
pub fn task_progress_args(
    (event, data, seq, sequence, context_id): (String, Value, Value, f64, String),
) -> Step {
    task_progress(&event, &data, &seq, sequence, &context_id)
}

/// `value` when it is an object or array (what `typeof x === "object"` plus truthiness
/// accepts), else nothing.
fn as_object(value: &Value) -> Option<&Value> {
    matches!(value, Value::Object(_) | Value::Array(_)).then_some(value)
}

/// `a ?? b ?? c ...`: the first value that is neither `null` nor `undefined`.
fn first_present<'a>(values: &[&'a Value]) -> Option<&'a Value> {
    values.iter().copied().find(|v| !v.is_null())
}

fn prop<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or(&Value::Null)
}

/// Classifies a task step without forwarding its screen text or message body.
pub fn task_progress(
    event_name: &str,
    data: &Value,
    seq: &Value,
    sequence: f64,
    context_id: &str,
) -> Step {
    let empty = json!({});
    let data = as_object(data).unwrap_or(&empty);
    let event_value = json!(event_name);
    let kind_name = js_string(
        first_present(&[
            prop(data, "event"),
            prop(data, "type"),
            prop(data, "kind"),
            &event_value,
        ])
        .unwrap_or(&event_value),
    );
    let payload = as_object(prop(data, "payload"))
        .or_else(|| as_object(prop(data, "data")))
        .unwrap_or(data);
    let action = as_object(prop(payload, "action")).unwrap_or(&empty);
    let blank = json!("");
    let line = js_string(
        first_present(&[
            prop(payload, "line"),
            prop(action, "type"),
            prop(action, "action"),
            prop(payload, "action"),
            prop(payload, "description"),
            &blank,
        ])
        .unwrap_or(&blank),
    )
    .to_lowercase();

    if matches!(event_name, "agent_task" | "task.accepted" | "task.status") {
        return Step::Running;
    }
    if js::test("approval.challenge|waiting_for_approval", "", &kind_name)
        || payload.get("state").and_then(Value::as_str) == Some("waiting_for_approval")
    {
        return Step::WaitingForApproval;
    }
    if !js::test("agent_step|step|progress", "", &kind_name) {
        return Step::Ignore;
    }
    let kind = step_kind(&line);
    let cursor = positive_safe_integer(seq)
        .or_else(|| positive_safe_integer(prop(data, "stepSeq")))
        .unwrap_or(sequence);
    let state = if kind == "plan" {
        "planned"
    } else if payload.get("ok") == Some(&Value::Bool(false))
        || js::test("failed|failure|error", "", &kind_name)
    {
        "failed"
    } else {
        "reported"
    };
    Step::Progress {
        id: format!("{context_id}:step:{}", number_to_string(cursor)),
        kind,
        state,
    }
}

/// `Number.isSafeInteger(v) && v > 0`.
fn positive_safe_integer(v: &Value) -> Option<f64> {
    v.as_f64().filter(|n| is_safe_integer(*n) && *n > 0.0)
}

fn step_kind(line: &str) -> &'static str {
    if js::test("^plan:", "", line) {
        "plan"
    } else if js::test("tap|click", "", line) {
        "tap"
    } else if js::test("type|input", "", line) {
        "type"
    } else if js::test("scroll|swipe", "", line) {
        "scroll"
    } else if js::test("open|navigat", "", line) {
        "open"
    } else if js::test("search", "", line) {
        "search"
    } else if js::test("wait", "", line) {
        "wait"
    } else if js::test("check|verif|look|observe", "", line) {
        "check"
    } else {
        "step"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe(v: Value) -> InputProbe {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn spec_types_map_to_tool_names() {
        assert_eq!(
            activity_tool_name("open_app", "undefined"),
            "open_application"
        );
        assert_eq!(activity_tool_name("clock", "timer"), "set_timer");
        assert_eq!(activity_tool_name("clock", "alarm"), "set_alarm");
        assert_eq!(activity_tool_name("clock", "other"), "manage_clock");
        assert_eq!(activity_tool_name("phone_task", "undefined"), "phone_task");
        // Run directly (a HUD button, a direct command), not only as a model's call.
        assert_eq!(
            activity_tool_name("open_a11y_settings", "undefined"),
            "enable_phone_control"
        );
        assert_eq!(activity_tool_name("set_location", "set"), "set_my_location");
    }

    #[test]
    fn only_allowlisted_numeric_inputs_are_shown() {
        let vol = tool_activity(&json!("set_volume"), &probe(json!({"level": 40})));
        assert_eq!(vol.input, "Media volume: 40%");
        assert_eq!(vol.title, "Set media volume");
        let timer = tool_activity(&json!("set_timer"), &probe(json!({"seconds": 300})));
        assert_eq!(timer.input, "Duration: 300 seconds");
        let alarm = tool_activity(&json!("set_alarm"), &probe(json!({"hour": 7, "minute": 5})));
        assert_eq!(alarm.input, "Time: 07:05");
        let agent = tool_activity(
            &json!("consult_agent"),
            &probe(json!({"agent": "research"})),
        );
        assert_eq!(agent.input, "Agent: research");
        // out of range, fractional, or a free-text field: kept private
        assert_eq!(
            tool_activity(&json!("set_volume"), &probe(json!({"level": 101}))).input,
            "Inputs kept private"
        );
        assert_eq!(
            tool_activity(&json!("set_volume"), &probe(json!({"level": 4.5}))).input,
            "Inputs kept private"
        );
        assert_eq!(
            tool_activity(&json!("consult_agent"), &probe(json!({"agent": "SECRET"}))).input,
            "Inputs kept private"
        );
        assert_eq!(
            tool_activity(&json!("get_weather"), &InputProbe::default()).input,
            "No input required"
        );
    }

    #[test]
    fn unknown_tools_are_not_named() {
        let p = tool_activity(&json!("rm -rf"), &InputProbe::default());
        assert_eq!(p.tool, "unknown_tool");
        assert_eq!(p.title, "Unrecognized tool");
    }

    #[test]
    fn sanitized_attachment_keeps_the_manual_step() {
        let file = json!({"id":"f", "tool":"send_message", "state":"unconfirmed", "at":1,
                          "attached":true, "summary":"private"});
        let clean = sanitize_activity(&file).unwrap();
        assert_eq!(clean["summary"], "Attached. Tap Send in WhatsApp.");
        assert_eq!(clean["attached"], true);
    }

    #[test]
    fn sanitize_reprojects_untrusted_events() {
        let event = json!({
            "id": "a:b", "tool": "send_message", "title": "SECRET TITLE",
            "input": "SECRET BODY", "state": "completed", "at": 5,
            "summary": "SECRET", "taskId": "bad id!", "elapsedMs": 9_999_999_999u64,
            "progress": {"id": "p1", "kind": "tap", "state": "reported", "at": 6, "extra": 1}
        });
        let clean = sanitize_activity(&event).unwrap();
        assert_eq!(clean["title"], "Send a message");
        assert_eq!(clean["input"], "Inputs kept private");
        assert_eq!(clean["summary"], "The tool's result was confirmed.");
        assert_eq!(clean["elapsedMs"], 604_800_000);
        assert!(clean.get("taskId").is_none());
        assert_eq!(
            clean["progress"],
            json!({"id": "p1", "kind": "tap", "state": "reported", "at": 6})
        );
        let parked = json!({"id": "a", "tool": "send_message", "state": "not_run", "at": 1, "decisionId": "d-7f3a"});
        assert_eq!(sanitize_activity(&parked).unwrap()["decisionId"], "d-7f3a");
        let odd = json!({"id": "a", "tool": "send_message", "state": "not_run", "at": 1, "decisionId": "<b>"});
        assert!(sanitize_activity(&odd).unwrap().get("decisionId").is_none());
        let kept = json!({"id": "a", "tool": "set_volume", "input": "Media volume: 40%", "state": "running", "at": 1});
        assert_eq!(
            sanitize_activity(&kept).unwrap()["input"],
            "Media volume: 40%"
        );
    }

    #[test]
    fn sanitize_rejects_malformed_events() {
        assert!(sanitize_activity(&json!(null)).is_none());
        assert!(sanitize_activity(&json!({"id": "a b", "state": "running", "at": 1})).is_none());
        assert!(sanitize_activity(&json!({"id": "a", "state": "weird", "at": 1})).is_none());
        assert!(sanitize_activity(&json!({"id": "a", "state": "running", "at": "1"})).is_none());
    }

    #[test]
    fn finished_calls_are_classified_from_the_receipt() {
        let done = finish_activity(true, None, false, "succeeded", true);
        assert_eq!(done.state, ToolActivityState::Completed);
        assert_eq!(done.summary, "The tool returned a verified result.");
        assert_eq!(
            finish_activity(true, None, false, "unverified", false).state,
            ToolActivityState::Unconfirmed
        );
        assert_eq!(
            finish_activity(true, Some("cancelled"), false, "failed", false).state,
            ToolActivityState::Stopped
        );
        let denied = finish_activity(true, Some("approval_denied"), false, "blocked", false);
        assert_eq!(denied.state, ToolActivityState::NotRun);
        assert_eq!(denied.summary, "Not run. You did not approve this action.");
        // F4: an approval left on its Send / Cancel notification is waiting, not refused.
        let parked = finish_activity(true, Some("approval_parked"), false, "blocked", false);
        assert_eq!(parked.state, ToolActivityState::NotRun);
        assert_eq!(
            parked.summary,
            "Not run yet. It is waiting for your OK on a notification."
        );
        // an action that ran and lost its proof is unconfirmed, not "not run"
        assert_eq!(
            finish_activity(true, Some("blocked"), true, "failed", false).state,
            ToolActivityState::Unconfirmed
        );
        assert_eq!(
            finish_activity(false, None, false, "succeeded", true).state,
            ToolActivityState::NotRun
        );
        assert_eq!(
            finish_activity(true, Some("boom"), false, "failed", false).summary,
            "The tool reported a failure."
        );
    }

    #[test]
    fn reconciled_receipts() {
        assert_eq!(
            reconcile_activity("succeeded").state,
            ToolActivityState::Completed
        );
        assert_eq!(
            reconcile_activity("failed").state,
            ToolActivityState::Failed
        );
        assert_eq!(
            reconcile_activity("partial").state,
            ToolActivityState::Unconfirmed
        );
    }

    fn progress(event: &str, data: Value, seq: Value) -> Step {
        task_progress(event, &data, &seq, 3.0, "ctx")
    }

    #[test]
    fn task_events_become_running_waiting_or_a_classified_step() {
        assert_eq!(
            progress("task.accepted", json!(null), json!(null)),
            Step::Running
        );
        assert_eq!(
            progress("x", json!({"event": "approval.challenge"}), json!(null)),
            Step::WaitingForApproval
        );
        assert_eq!(
            progress("x", json!({"event": "chatter"}), json!(null)),
            Step::Ignore
        );
        let tap = progress(
            "agent_step",
            json!({"payload": {"line": "Tap the SECRET button"}}),
            json!(7),
        );
        assert_eq!(
            tap,
            Step::Progress {
                id: "ctx:step:7".into(),
                kind: "tap",
                state: "reported"
            }
        );
        let plan = progress(
            "agent_step",
            json!({"line": "plan: do things"}),
            json!(null),
        );
        assert_eq!(
            plan,
            Step::Progress {
                id: "ctx:step:3".into(),
                kind: "plan",
                state: "planned"
            }
        );
        let failed = progress(
            "agent_step",
            json!({"stepSeq": 9, "payload": {"ok": false, "action": {"type": "scroll"}}}),
            json!(null),
        );
        assert_eq!(
            failed,
            Step::Progress {
                id: "ctx:step:9".into(),
                kind: "scroll",
                state: "failed"
            }
        );
    }
}
