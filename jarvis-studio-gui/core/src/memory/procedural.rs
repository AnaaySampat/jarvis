//! Fail-closed schema and evidence checks for procedural learning v2
//! (`src/brain/memory/proceduralValidation.ts`; the types are in `proceduralTypes.ts`).
//!
//! A learned workflow is model-written JSON, so it is validated as untyped
//! [`Value`] data — a typed `struct` would reject a malformed workflow at decode
//! time with one opaque message instead of the list of reasons the user sees. The
//! JavaScript quirks the TypeScript relied on (`undefined` vs `null`, `String(x)`
//! coercions, strict `===`) are kept on purpose: this is the app's safety check.
//!
//! One thing stays in JavaScript: the *version-name pattern* is a JavaScript regular
//! expression written by a model, so the caller compiles and runs it (`new RegExp`)
//! and passes in the verdicts (`version_pattern_ok`, `pattern_matches`).

use super::CONSEQUENCE;
use crate::js;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

const ID: &str = r"^[A-Za-z][A-Za-z0-9_.:-]{0,127}$";
const PACKAGE: &str = r"^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$";
const RESOURCE: &str = r"^(?:[A-Za-z][A-Za-z0-9_.]*:id\/)?[A-Za-z][A-Za-z0-9_.:-]{0,127}$";
const PROOF: &str = r"^[A-Za-z0-9_-]{16,128}$";
const ROLES: &[&str] = &[
    "button",
    "field",
    "list",
    "list_item",
    "tab",
    "switch",
    "text",
];
const SELECTOR_ACTIONS: &[&str] = &[
    "tap",
    "long_press",
    "set_text",
    "clear_text",
    "scroll",
    "wait_for",
    "read_element",
    "press_enter",
];
/// Actions whose selector may name its control by the words it shows (`textEquals`).
const TEXT_SELECTOR_ACTIONS: &[&str] = &["tap", "long_press", "wait_for"];
/// Enter submits a search, but in a chat box it sends: it is learnable only in a field
/// whose own anchor says it is a search or address box.
pub(super) const SEARCH_FIELD: &str = r"search|query|find|url|omnibox";
const SENSITIVE_PARAMETER: &str =
    r"\b(password|passcode|pin|otp|token|secret|credential|api key|card|cvv|account number|auth)\b";
const BANNED_KEYS: &[&str] = &[
    "x",
    "y",
    "left",
    "top",
    "right",
    "bottom",
    "bounds",
    "coordinate",
    "coordinates",
    "index",
    "path",
    "rawtext",
    "literaltext",
    "message",
    "secret",
];
const CONDITION_KINDS: &[&str] = &[
    "element_present",
    "element_absent",
    "element_state",
    "element_value",
];
const ELEMENT_STATES: &[&str] = &["enabled", "selected", "checked", "focused", "scrollable"];
const PARAMETER_TYPES: &[&str] = &["text", "number", "boolean", "url"];
/// Verified replays a workflow needs before it runs on its own (`REQUIRED_VERIFIED_SUCCESSES`).
pub const REQUIRED_SUCCESSES: usize = 3;
const VERIFIERS: &[&str] = &["native_accessibility", "deterministic_adapter"];
const DIRECTIONS: &[&str] = &["up", "down", "left", "right"];

// ── JavaScript semantics over JSON values ──

/// `value[key]` for an object; `None` is JavaScript's `undefined` (JSON `null` is `Some`).
fn get<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.as_object().and_then(|o| o.get(key))
}

fn get_in<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value.and_then(|v| get(v, key))
}

/// JavaScript truthiness of a possibly-`undefined` value.
fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `String(value)` (`undefined` is "undefined"; arrays join with commas).
fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".to_owned(),
        Some(Value::Null) => "null".to_owned(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|v| match v {
                Value::Null => String::new(),
                other => js_string(Some(other)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".to_owned(),
    }
}

/// `Number(value)` for the cases a comparison can meet.
fn to_number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::String(s)) => match js::trim(s) {
            "" => 0.0,
            t => t.parse().unwrap_or(f64::NAN),
        },
        _ => f64::NAN,
    }
}

/// `Number.isInteger(value)`.
fn is_integer(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(n)) if n.as_f64().is_some_and(|f| f.is_finite() && f.fract() == 0.0))
}

/// `a === b`: primitives by value, objects and arrays never (they are distinct
/// references), and two `undefined`s are equal.
fn strict_eq(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Number(x)), Some(Value::Number(y))) => x.as_f64() == y.as_f64(),
        (Some(Value::Null), Some(Value::Null)) => true,
        (Some(Value::Bool(x)), Some(Value::Bool(y))) => x == y,
        (Some(Value::String(x)), Some(Value::String(y))) => x == y,
        _ => false,
    }
}

fn as_str(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

fn is_id(text: &str) -> bool {
    js::test(ID, "", text)
}

/// Does `value` satisfy `isRecordId`: a stable record id.
pub fn is_record_id(value: &str) -> bool {
    is_id(value)
}

/// A non-empty single-line string of at most `max` UTF-16 units (no control characters).
fn metadata(value: Option<&Value>, max: usize) -> bool {
    let Some(text) = as_str(value) else {
        return false;
    };
    let len = js::utf16_len(text);
    len > 0 && len <= max && !text.chars().any(|c| c <= '\u{1f}')
}

/// What `for (const x of value || [])` visits: an array's items, or a (truthy) string's
/// characters. Anything else is not iterable (JavaScript throws; here it is empty, and
/// the caller has already reported the bad shape).
fn iterated(value: Option<&Value>) -> Vec<Value> {
    match value {
        Some(Value::Array(items)) => items.clone(),
        Some(Value::String(s)) => s.chars().map(|c| Value::String(c.to_string())).collect(),
        _ => Vec::new(),
    }
}

/// Separators read as spaces, so `delete_account` is judged like "delete account".
pub(super) fn semantic(value: &str) -> String {
    js::re(r"[_./:\-]+", "g")
        .replace_all(value, " ")
        .into_owned()
}

pub(super) fn consequential(value: &str) -> bool {
    js::test(CONSEQUENCE, "i", &semantic(value))
}

/// Does any object key at any depth name a coordinate, index, path or raw text?
fn has_banned_shape(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Array(items)) => items.iter().any(|v| has_banned_shape(Some(v))),
        Some(Value::Object(map)) => map.iter().any(|(k, v)| {
            BANNED_KEYS.contains(&k.to_lowercase().as_str()) || has_banned_shape(Some(v))
        }),
        _ => false,
    }
}

// ── Validation ──

/// What the workflow is checked against while walking it.
struct Scope<'a> {
    /// `app.packageName || ""`, compared with strict equality like the TypeScript.
    package: &'a Value,
    /// Declared parameter names (`undefined` for a nameless one).
    parameters: &'a [Option<Value>],
}

/// `text_ok`: the selector may carry `textEquals`, a declared parameter the control's
/// words must equal at run time (MASTERPLAN F6: "the row whose text equals {parameter}").
/// The words themselves are never stored, only the parameter's name.
fn validate_selector(
    value: Option<&Value>,
    scope: &Scope,
    at: &str,
    errors: &mut Vec<String>,
    text_ok: bool,
) {
    let Some(Value::Object(selector)) = value else {
        errors.push(format!("{at} needs a stable selector"));
        return;
    };
    const ALLOWED: &[&str] = &[
        "packageName",
        "resourceId",
        "contentDescription",
        "testTag",
        "role",
    ];
    let allowed = |k: &str| ALLOWED.contains(&k) || (text_ok && k == "textEquals");
    if selector.keys().any(|k| !allowed(k)) {
        errors.push(format!("{at} contains a non-stable selector field"));
    }
    if text_ok && selector.contains_key("textEquals") {
        validate_parameter_ref(
            selector.get("textEquals"),
            scope,
            &format!("{at}.textEquals"),
            errors,
        );
        // Words alone could be anywhere on screen (a button saying the same thing): the
        // row must also be a control the app named.
        if !truthy(selector.get("resourceId")) {
            errors.push(format!(
                "{at} matches by text, so it needs a resource id too"
            ));
        }
    }
    if !strict_eq(selector.get("packageName"), Some(scope.package)) {
        errors.push(format!("{at} package does not match the workflow"));
    }
    let anchors = [
        ("resource id", selector.get("resourceId")),
        ("content description", selector.get("contentDescription")),
        ("test tag", selector.get("testTag")),
    ];
    if !anchors.iter().any(|(_, field)| truthy(*field)) {
        errors.push(format!(
            "{at} needs a resource id, test tag, or content description"
        ));
    }
    for (label, field) in anchors {
        let Some(field) = field else { continue };
        if !metadata(Some(field), 128) {
            errors.push(format!("{at} has an invalid {label}"));
        }
        if field.as_str().is_some_and(consequential) {
            errors.push(format!("{at} targets a consequential action"));
        }
    }
    if let Some(resource) = selector.get("resourceId") {
        if !resource.as_str().is_some_and(|r| js::test(RESOURCE, "", r)) {
            errors.push(format!("{at} has an invalid resource id"));
        }
    }
    if let Some(role) = selector.get("role") {
        if !ROLES.contains(&js_string(Some(role)).as_str()) {
            errors.push(format!("{at} has an unsupported role"));
        }
    }
}

fn validate_parameter_ref(
    value: Option<&Value>,
    scope: &Scope,
    at: &str,
    errors: &mut Vec<String>,
) {
    let declared = match value {
        Some(Value::Object(map)) if map.len() == 1 => match map.get("parameter") {
            Some(Value::String(name)) => scope
                .parameters
                .iter()
                .any(|p| matches!(p, Some(Value::String(s)) if s == name)),
            _ => false,
        },
        _ => false,
    };
    if !declared {
        errors.push(format!("{at} must reference one declared parameter"));
    }
}

fn validate_condition(value: Option<&Value>, scope: &Scope, at: &str, errors: &mut Vec<String>) {
    let kind = as_str(get_in(value, "kind"));
    let (Some(condition), Some(kind)) = (value.filter(|v| v.is_object()), kind) else {
        errors.push(format!("{at} must be a typed condition"));
        return;
    };
    match kind {
        "app_foreground" => {
            if !strict_eq(get(condition, "packageName"), Some(scope.package)) {
                errors.push(format!("{at} checks the wrong package"));
            }
            return;
        }
        "structure_changed" => {
            if !matches!(
                as_str(get(condition, "scope")),
                Some("active_window" | "target_window")
            ) {
                errors.push(format!("{at} has an invalid structure scope"));
            }
            return;
        }
        k if !CONDITION_KINDS.contains(&k) => {
            errors.push(format!("{at} has an unsupported condition kind"));
            return;
        }
        _ => {}
    }
    validate_selector(
        get(condition, "selector"),
        scope,
        &format!("{at}.selector"),
        errors,
        false,
    );
    if kind == "element_state" {
        let state_ok = ELEMENT_STATES.contains(&js_string(get(condition, "state")).as_str());
        let equals_ok = matches!(get(condition, "equals"), Some(Value::Bool(_)));
        if !state_ok || !equals_ok {
            errors.push(format!("{at} has an invalid element state assertion"));
        }
    }
    if kind == "element_value" {
        validate_parameter_ref(
            get(condition, "value"),
            scope,
            &format!("{at}.value"),
            errors,
        );
    }
}

fn validate_conditions(list: Option<&Value>, scope: &Scope, at: &str, errors: &mut Vec<String>) {
    if let Some(Value::Array(items)) = list {
        for (index, condition) in items.iter().enumerate() {
            validate_condition(Some(condition), scope, &format!("{at}[{index}]"), errors);
        }
    }
}

/// The declared parameters; reports the bad ones. Returns the names for reference checks.
fn validate_parameters(workflow: &Value, errors: &mut Vec<String>) -> Vec<Option<Value>> {
    let list = get(workflow, "parameters");
    if !matches!(list, Some(Value::Array(items)) if items.len() <= 16) {
        errors.push("invalid parameter list".into());
    }
    let mut names: Vec<Option<Value>> = Vec::new();
    for parameter in &iterated(list) {
        let name = get(parameter, "name");
        let shown = if truthy(name) {
            js_string(name)
        } else {
            String::new()
        };
        if !is_id(&shown) || js::test(SENSITIVE_PARAMETER, "i", &semantic(&shown)) {
            errors.push("parameter names cannot represent secrets or credentials".into());
        }
        if !as_str(get(parameter, "type")).is_some_and(|t| PARAMETER_TYPES.contains(&t)) {
            errors.push("invalid parameter type".into());
        }
        if !matches!(get(parameter, "required"), Some(Value::Bool(_))) {
            errors.push("parameter required flag is missing".into());
        }
        if names.iter().any(|seen| strict_eq(seen.as_ref(), name)) {
            errors.push("duplicate parameter name".into());
        }
        names.push(name.cloned());
    }
    names
}

fn validate_step(
    raw: &Value,
    index: usize,
    scope: &Scope,
    seen: &mut HashSet<String>,
    errors: &mut Vec<String>,
) {
    let at = format!("procedure[{index}]");
    let Value::Object(step) = raw else {
        errors.push(format!("{at} must be an object"));
        return;
    };
    const ALLOWED: &[&str] = &[
        "stepId",
        "action",
        "packageName",
        "selector",
        "value",
        "direction",
        "postconditions",
    ];
    if step.keys().any(|k| !ALLOWED.contains(&k.as_str())) {
        errors.push(format!("{at} has unsupported or unsafe fields"));
    }
    let step_id = as_str(step.get("stepId")).unwrap_or("");
    if !is_id(step_id) || seen.contains(step_id) {
        errors.push(format!("{at} needs a unique stable step id"));
    }
    seen.insert(step_id.to_owned());
    let action = if truthy(step.get("action")) {
        js_string(step.get("action"))
    } else {
        String::new()
    };
    let known = action == "open_app"
        || action == "back"
        || action == "home"
        || SELECTOR_ACTIONS.contains(&action.as_str());
    if !known {
        errors.push(format!("{at} has an unsafe action"));
    }
    if SELECTOR_ACTIONS.contains(&action.as_str()) {
        validate_selector(
            step.get("selector"),
            scope,
            &format!("{at}.selector"),
            errors,
            TEXT_SELECTOR_ACTIONS.contains(&action.as_str()),
        );
        if action == "press_enter" {
            let selector = step.get("selector");
            let named = ["resourceId", "contentDescription", "testTag"]
                .iter()
                .filter_map(|k| as_str(get_in(selector, k)))
                .collect::<Vec<_>>()
                .join(" ");
            if !js::test(SEARCH_FIELD, "i", &named) {
                errors.push(format!(
                    "{at} presses Enter outside a search field, where it could send"
                ));
            }
        }
    } else if step.contains_key("selector") {
        errors.push(format!("{at} does not accept a selector"));
    }
    if action == "open_app" {
        if !strict_eq(step.get("packageName"), Some(scope.package)) {
            errors.push(format!("{at} opens the wrong package"));
        }
    } else if step.contains_key("packageName") {
        errors.push(format!("{at} has an unexpected packageName"));
    }
    if action == "set_text" {
        validate_parameter_ref(step.get("value"), scope, &format!("{at}.value"), errors);
    } else if step.contains_key("value") {
        errors.push(format!("{at} cannot contain literal or captured text"));
    }
    if action == "scroll" {
        if !DIRECTIONS.contains(&js_string(step.get("direction")).as_str()) {
            errors.push(format!("{at} needs a scroll direction"));
        }
    } else if step.contains_key("direction") {
        errors.push(format!("{at} has an unexpected direction"));
    }
    let postconditions = match step.get("postconditions") {
        Some(Value::Array(items)) => items.as_slice(),
        _ => &[],
    };
    if postconditions.is_empty() {
        errors.push(format!("{at} needs a deterministic postcondition"));
    }
    for (i, condition) in postconditions.iter().enumerate() {
        validate_condition(
            Some(condition),
            scope,
            &format!("{at}.postconditions[{i}]"),
            errors,
        );
    }
}

/// A trace's last tap on Send, which a replay asks about before pressing (App Atlas
/// "brink replay"): the one place a selector may name a consequential control, and only
/// one that sends or shares ([`atlas::brinkable`]), never one that pays, deletes or signs
/// in. Its postconditions are checked after the press, apart from the receipt's count.
fn validate_brink(workflow: &Value, scope: &Scope, errors: &mut Vec<String>) {
    let Some(brink) = get(workflow, "brink").filter(|b| !b.is_null()) else {
        return;
    };
    if get(workflow, "handoff").is_some_and(|h| !h.is_null()) {
        errors.push("a workflow can't both leave its last tap to you and ask before it".into());
    }
    let Value::Object(fields) = brink else {
        errors.push("the step JARVIS asks about is malformed".into());
        return;
    };
    if fields
        .keys()
        .any(|k| !["label", "selector", "postconditions"].contains(&k.as_str()))
        || !metadata(fields.get("label"), 40)
    {
        errors.push("the step JARVIS asks about is malformed".into());
    }
    let mut found = Vec::new();
    validate_selector(
        fields.get("selector"),
        scope,
        "brink.selector",
        &mut found,
        false,
    );
    errors.extend(
        found
            .into_iter()
            .filter(|e| !e.ends_with("targets a consequential action")),
    );
    let selector = fields.get("selector");
    let named = ["resourceId", "contentDescription", "testTag"]
        .iter()
        .filter_map(|k| as_str(get_in(selector, k)))
        .collect::<Vec<_>>()
        .join(" ");
    if !super::atlas::brinkable(&named)
        || super::atlas::money_app(&js_string(get_in(get(workflow, "app"), "packageName")))
    {
        errors.push(
            "the step JARVIS asks about must send or share, never pay, delete or sign in, and never in a payment app".into(),
        );
    }
    match fields.get("postconditions") {
        Some(Value::Array(items)) if !items.is_empty() => {
            for (i, condition) in items.iter().enumerate() {
                validate_condition(
                    Some(condition),
                    scope,
                    &format!("brink.postconditions[{i}]"),
                    errors,
                );
            }
        }
        _ => errors.push("the step JARVIS asks about needs a postcondition".into()),
    }
    if has_banned_shape(Some(brink)) {
        errors.push(
            "coordinates, indexes, paths, raw text, and captured messages are forbidden".into(),
        );
    }
}

fn asks_first(workflow: &Value) -> bool {
    get(workflow, "brink").is_some_and(|b| !b.is_null())
}

/// App Atlas's own record on a workflow: the request template it answers to, its shadow
/// record, and the revision it repaired.
fn validate_atlas(workflow: &Value, parameters: &[Option<Value>], errors: &mut Vec<String>) {
    let Some(atlas) = get(workflow, "atlas").filter(|a| !a.is_null()) else {
        return;
    };
    let Value::Object(fields) = atlas else {
        errors.push("the App Atlas record is malformed".into());
        return;
    };
    if fields.keys().any(|k| {
        !["template", "revision", "shadow", "healedFrom", "approvedAt"].contains(&k.as_str())
    }) {
        errors.push("the App Atlas record is malformed".into());
    }
    if let Some(template) = fields.get("template") {
        let text = template.as_str().unwrap_or("");
        let mut asked = super::atlas::template_parameters(text);
        let mut declared: Vec<String> = parameters
            .iter()
            .filter_map(|p| p.as_ref().and_then(Value::as_str).map(str::to_owned))
            .collect();
        asked.sort();
        declared.sort();
        if !metadata(Some(template), 160) || asked != declared {
            errors.push("the App Atlas request template doesn't match the parameters".into());
        }
        // A request that sends runs only a workflow that asks before the send.
        if consequential(text) && !asks_first(workflow) {
            errors
                .push("a request template that sends needs a step JARVIS asks about first".into());
        }
    }
    if let Some(shadow) = fields.get("shadow") {
        let ok = matches!(shadow, Value::Array(items)
            if items.len() <= super::atlas::SHADOW_WINDOW && items.iter().all(Value::is_boolean));
        if !ok {
            errors.push("the App Atlas record is malformed".into());
        }
    }
    if fields.get("approvedAt").is_some_and(|a| !a.is_number())
        || fields.get("revision").is_some_and(|r| !is_integer(Some(r)))
    {
        errors.push("the App Atlas record is malformed".into());
    }
    if let Some(healed) = fields.get("healedFrom") {
        let ok = matches!(healed, Value::Object(h)
            if h.len() == 2 && is_integer(h.get("revision")) && is_integer(h.get("heals")));
        if !ok {
            errors.push("the App Atlas record is malformed".into());
        }
    }
}

/// The verdict of [`validate_workflow`]: `ok` exactly when `errors` is empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Validation {
    pub ok: bool,
    pub errors: Vec<String>,
}

/// The app constraint's own checks (package, version range, name pattern).
fn validate_app(app: Option<&Value>, version_pattern_ok: bool, errors: &mut Vec<String>) {
    let present = truthy(app);
    if !present || !js::test(PACKAGE, "", &js_string(get_in(app, "packageName"))) {
        errors.push("a valid package name is required".into());
    }
    let min = get_in(app, "minVersionCode");
    if !present || !is_integer(min) || to_number(min) < 1.0 {
        errors.push("minVersionCode must be a positive integer".into());
    }
    if let Some(max) = get_in(app, "maxVersionCode") {
        if !is_integer(Some(max)) || to_number(Some(max)) < to_number(min) {
            errors.push("maxVersionCode must be at least minVersionCode".into());
        }
    }
    if let Some(pattern) = get_in(app, "versionNamePattern") {
        if !metadata(Some(pattern), 80) || !version_pattern_ok {
            errors.push("invalid version name pattern".into());
        }
    }
}

/// Validate a learned workflow (a `Playbook`): safe metadata, a stable selector per
/// step, a declared parameter for every typed value, deterministic postconditions, no
/// coordinates or raw text. Only R0/R1 workflows can be learned.
///
/// `version_pattern_ok` is whether `app.versionNamePattern` compiles as a JavaScript
/// regular expression (the caller's `new RegExp`); it is only read when a pattern is set.
pub fn validate_workflow(workflow: &Value, version_pattern_ok: bool) -> Validation {
    let mut errors: Vec<String> = Vec::new();
    let app = get(workflow, "app");
    validate_app(app, version_pattern_ok, &mut errors);

    let risk = as_str(get(workflow, "risk"));
    let idempotency = as_str(get(workflow, "idempotency"));
    if !matches!(risk, Some("R0" | "R1")) {
        errors.push("only R0/R1 workflows can be learned".into());
    }
    if !matches!(idempotency, Some("repeatable" | "verify_before_retry")) {
        errors.push("an idempotency rule is required".into());
    }
    if risk == Some("R1") && idempotency != Some("verify_before_retry") {
        errors.push("R1 workflows must verify before retrying".into());
    }
    // A workflow that asks before its last tap (a brink) may be named for what that tap
    // does, "Send Dad a message": the send still waits for the user's yes on every run.
    let brink = asks_first(workflow);
    let name = get(workflow, "name");
    if !metadata(name, 80) || (!brink && as_str(name).is_some_and(consequential)) {
        errors.push("workflow name is unsafe".into());
    }
    let triggers = get(workflow, "triggers");
    if !matches!(triggers, Some(Value::Array(items)) if items.len() <= 12) {
        errors.push("invalid trigger list".into());
    }
    for trigger in &iterated(triggers) {
        if !metadata(Some(trigger), 100) || (!brink && trigger.as_str().is_some_and(consequential))
        {
            errors.push("unsafe trigger metadata".into());
        }
    }

    // A demonstration's last tap on Send (or the like) is left to the user: only its
    // label is kept, for the card, never a selector a replay could press.
    if let Some(handoff) = get(workflow, "handoff").filter(|h| !h.is_null()) {
        let shaped = matches!(handoff, Value::Object(fields) if fields.len() == 1);
        if !shaped || !metadata(get(handoff, "label"), 40) {
            errors.push("the step left to you is malformed".into());
        }
    }

    let parameters = validate_parameters(workflow, &mut errors);
    let empty = Value::String(String::new());
    let package = match get_in(app, "packageName") {
        Some(p) if truthy(Some(p)) => p,
        _ => &empty,
    };
    let scope = Scope {
        package,
        parameters: &parameters,
    };

    validate_brink(workflow, &scope, &mut errors);
    validate_atlas(workflow, &parameters, &mut errors);

    let preconditions = get(workflow, "preconditions");
    if !matches!(preconditions, Some(Value::Array(items)) if !items.is_empty()) {
        errors.push("at least one typed precondition is required".into());
    }
    validate_conditions(preconditions, &scope, "preconditions", &mut errors);

    let procedure = get(workflow, "procedure");
    let steps = match procedure {
        Some(Value::Array(items)) if (1..=24).contains(&items.len()) => items.as_slice(),
        Some(Value::Array(items)) => {
            errors.push("a workflow needs 1-24 typed steps".into());
            items.as_slice()
        }
        _ => {
            errors.push("a workflow needs 1-24 typed steps".into());
            &[]
        }
    };
    let mut seen = HashSet::new();
    for (index, raw) in steps.iter().enumerate() {
        validate_step(raw, index, &scope, &mut seen, &mut errors);
    }
    if has_banned_shape(preconditions) || has_banned_shape(procedure) {
        errors.push(
            "coordinates, indexes, paths, raw text, and captured messages are forbidden".into(),
        );
    }

    let mut once = HashSet::new();
    errors.retain(|e| once.insert(e.clone()));
    Validation {
        ok: errors.is_empty(),
        errors,
    }
}

/// Make a reference text safe to keep: at most 2000 units, with `password: x` style
/// secrets and six-digit codes redacted.
pub fn safe_reference(text: &str) -> String {
    let cut = js::utf16_slice(text, 0, 2000);
    let secrets = js::re(
        r"\b(api.?key|password|passcode|token|secret|otp)\s*[:=]\s*\S+",
        "gi",
    )
    .replace_all(&cut, "${1}=[redacted]")
    .into_owned();
    js::re(r"\b\d{6}\b", "g")
        .replace_all(&secrets, "[redacted-code]")
        .into_owned()
}

/// Does the app the run happened on fit the workflow's constraint: same package,
/// version code in range, and (when a pattern is set) a matching version name?
/// `pattern_matches` is the caller's `new RegExp(pattern).test(versionName)` verdict
/// (false if the pattern doesn't compile); it is only read when a pattern is set.
pub fn app_matches(app: &Value, environment: &Value, pattern_matches: bool) -> bool {
    let version = get(environment, "versionCode");
    if !strict_eq(get(environment, "packageName"), get(app, "packageName"))
        || !is_integer(version)
        || to_number(version) < to_number(get(app, "minVersionCode"))
    {
        return false;
    }
    if let Some(max) = get(app, "maxVersionCode") {
        if to_number(version) > to_number(Some(max)) {
            return false;
        }
    }
    !truthy(get(app, "versionNamePattern")) || pattern_matches
}

fn postcondition_count(workflow: &Value) -> usize {
    match get(workflow, "procedure") {
        Some(Value::Array(steps)) => steps
            .iter()
            .map(|s| match get(s, "postconditions") {
                Some(Value::Array(items)) => items.len(),
                _ => 0,
            })
            .sum(),
        _ => 0,
    }
}

/// `receipt.field || ""`, as the regex tests receive it.
fn or_empty(receipt: &Value, key: &str) -> String {
    let value = get(receipt, key);
    if truthy(value) {
        js_string(value)
    } else {
        String::new()
    }
}

/// Is `receipt` independent, deterministic evidence that this revision of the workflow
/// worked? The executor and the verifier must differ, the verifier must be native or a
/// deterministic adapter (never a model), and every postcondition must have been checked.
pub fn valid_success(workflow: &Value, receipt: &Value, pattern_matches: bool) -> bool {
    let checked = get(receipt, "checkedPostconditions");
    let verifier = as_str(get(receipt, "verifier"));
    let Some(app) = get(workflow, "app").filter(|a| truthy(Some(a))) else {
        return false;
    };
    strict_eq(get(receipt, "workflowRevision"), get(workflow, "revision"))
        && is_id(&or_empty(receipt, "runId"))
        && js::test(PROOF, "", &or_empty(receipt, "proofDigest"))
        && matches!(
            get(receipt, "independentlyVerified"),
            Some(Value::Bool(true))
        )
        && matches!(get(receipt, "deterministic"), Some(Value::Bool(true)))
        && verifier.is_some_and(|v| VERIFIERS.contains(&v))
        && is_id(&or_empty(receipt, "executorId"))
        && is_id(&or_empty(receipt, "verifierId"))
        && !strict_eq(get(receipt, "executorId"), get(receipt, "verifierId"))
        && is_integer(checked)
        && to_number(checked) >= postcondition_count(workflow) as f64
        && app_matches(app, receipt, pattern_matches)
}

/// Which of the workflow's recorded successes count: valid ones, with each run id and
/// each proof digest used once. Returns indices into `successHistory`, so the caller
/// keeps its own objects. `pattern_matches[i]` is receipt `i`'s version-name verdict.
pub fn qualifying_successes(workflow: &Value, pattern_matches: &[bool]) -> Vec<usize> {
    let Some(Value::Array(history)) = get(workflow, "successHistory") else {
        return Vec::new();
    };
    let mut runs: HashSet<&str> = HashSet::new();
    let mut proofs: HashSet<&str> = HashSet::new();
    let mut out = Vec::new();
    for (index, receipt) in history.iter().enumerate() {
        let verdict = pattern_matches.get(index).copied().unwrap_or(false);
        if !valid_success(workflow, receipt, verdict) {
            continue;
        }
        let run = as_str(get(receipt, "runId"));
        let proof = as_str(get(receipt, "proofDigest"));
        if run.is_some_and(|r| runs.contains(r)) || proof.is_some_and(|p| proofs.contains(p)) {
            continue;
        }
        runs.extend(run);
        proofs.extend(proof);
        out.push(index);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn selector() -> Value {
        json!({"packageName": "com.example.app", "resourceId": "com.example.app:id/search", "role": "field"})
    }

    fn present() -> Value {
        json!({"kind": "element_present", "selector": selector()})
    }

    fn workflow() -> Value {
        json!({
            "schemaVersion": 2, "workflowId": "w1", "revision": 1,
            "name": "Search notes", "triggers": ["find my notes"],
            "app": {"packageName": "com.example.app", "minVersionCode": 10},
            "parameters": [{"name": "query", "type": "text", "required": true}],
            "preconditions": [{"kind": "app_foreground", "packageName": "com.example.app"}],
            "procedure": [
                {"stepId": "type", "action": "set_text", "selector": selector(),
                 "value": {"parameter": "query"}, "postconditions": [present()]},
                {"stepId": "open", "action": "open_app", "packageName": "com.example.app",
                 "postconditions": [present()]},
            ],
            "risk": "R0", "idempotency": "repeatable",
            "successHistory": [],
        })
    }

    fn errors_of(wf: &Value) -> Vec<String> {
        validate_workflow(wf, true).errors
    }

    fn brink(desc: &str) -> Value {
        json!({
            "label": desc,
            "selector": {"packageName": "com.example.app", "resourceId": "com.example.app:id/send", "contentDescription": desc},
            "postconditions": [{"kind": "structure_changed", "scope": "active_window"}],
        })
    }

    #[test]
    fn a_send_jarvis_asks_about_is_the_only_consequential_selector() {
        let mut wf = workflow();
        wf["brink"] = brink("Send");
        wf["name"] = json!("Send a note");
        wf["atlas"] = json!({"template": "send note {query}", "shadow": [true, false]});
        assert_eq!(errors_of(&wf), Vec::<String>::new());
        let mut pay = wf.clone();
        pay["brink"] = brink("Pay");
        pay["brink"]["selector"]["resourceId"] = json!("com.example.app:id/pay");
        assert!(errors_of(&pay).iter().any(|e| e.contains("never pay")));
        let mut upi = wf.clone();
        upi["app"]["packageName"] = json!("com.phonepe.app");
        assert!(errors_of(&upi).iter().any(|e| e.contains("payment app")));
        let mut both = wf.clone();
        both["handoff"] = json!({"label": "Send"});
        assert!(errors_of(&both).iter().any(|e| e.contains("both leave")));
        let mut bare = wf.clone();
        bare["brink"]["postconditions"] = json!([]);
        assert!(errors_of(&bare)
            .iter()
            .any(|e| e.contains("needs a postcondition")));
        // Without the ask, a name or a request that sends is refused as before.
        let mut silent = wf.clone();
        silent.as_object_mut().map(|o| o.remove("brink"));
        let errors = errors_of(&silent);
        assert!(errors.iter().any(|e| e == "workflow name is unsafe"));
        assert!(errors
            .iter()
            .any(|e| e.contains("request template that sends")));
    }

    #[test]
    fn an_atlas_template_names_exactly_the_parameters() {
        let mut wf = workflow();
        wf["atlas"] = json!({"template": "find {query} in notes"});
        assert_eq!(errors_of(&wf), Vec::<String>::new());
        wf["atlas"] = json!({"template": "find notes"});
        assert!(errors_of(&wf).iter().any(|e| e.contains("template")));
        wf["atlas"] = json!({"template": "find {query} in notes", "shadow": [1]});
        assert!(errors_of(&wf)
            .iter()
            .any(|e| e.contains("App Atlas record")));
        wf["atlas"] = json!({"template": "find {query} in notes", "secret": true});
        assert!(errors_of(&wf)
            .iter()
            .any(|e| e.contains("App Atlas record")));
    }

    #[test]
    fn a_good_workflow_passes() {
        assert_eq!(errors_of(&workflow()), Vec::<String>::new());
        assert!(validate_workflow(&workflow(), true).ok);
    }

    #[test]
    fn rejects_consequential_and_unstable_things() {
        let mut wf = workflow();
        wf["name"] = json!("Delete everything");
        wf["procedure"][0]["selector"]["bounds"] = json!([0, 0, 1, 1]);
        wf["procedure"][1]["x"] = json!(5);
        let errors = errors_of(&wf);
        assert!(errors.contains(&"workflow name is unsafe".to_owned()));
        assert!(errors
            .contains(&"procedure[0].selector contains a non-stable selector field".to_owned()));
        assert!(errors.contains(&"procedure[1] has unsupported or unsafe fields".to_owned()));
        assert!(errors.iter().any(|e| e.starts_with("coordinates, indexes")));
    }

    #[test]
    fn selector_and_parameter_rules() {
        let mut wf = workflow();
        wf["procedure"][0]["selector"] =
            json!({"packageName": "other.pkg", "contentDescription": "Send"});
        wf["procedure"][0]["value"] = json!({"parameter": "missing"});
        wf["parameters"] = json!([{"name": "password", "type": "text", "required": true}]);
        let errors = errors_of(&wf);
        assert!(errors
            .contains(&"procedure[0].selector package does not match the workflow".to_owned()));
        assert!(errors.contains(&"procedure[0].selector targets a consequential action".to_owned()));
        assert!(
            errors.contains(&"procedure[0].value must reference one declared parameter".to_owned())
        );
        assert!(
            errors.contains(&"parameter names cannot represent secrets or credentials".to_owned())
        );
    }

    #[test]
    fn a_row_named_by_a_parameter() {
        let row = |extra: Value| {
            let mut sel = json!({"packageName": "com.example.app",
                "resourceId": "com.example.app:id/title",
                "textEquals": {"parameter": "query"}});
            for (k, v) in extra.as_object().unwrap() {
                sel[k] = v.clone();
            }
            sel
        };
        let mut wf = workflow();
        wf["procedure"][1] = json!({"stepId": "pick", "action": "tap", "selector": row(json!({})),
            "postconditions": [present()]});
        assert_eq!(errors_of(&wf), Vec::<String>::new());

        // The words need a named control under them, and a declared parameter.
        wf["procedure"][1]["selector"] = json!({"packageName": "com.example.app",
            "contentDescription": "Notes", "textEquals": {"parameter": "query"}});
        assert!(errors_of(&wf).contains(
            &"procedure[1].selector matches by text, so it needs a resource id too".to_owned()
        ));
        wf["procedure"][1]["selector"] = row(json!({"textEquals": {"parameter": "nope"}}));
        assert!(errors_of(&wf).contains(
            &"procedure[1].selector.textEquals must reference one declared parameter".to_owned()
        ));
        // A literal is captured text, not a parameter.
        wf["procedure"][1]["selector"] = row(json!({"textEquals": "Mom"}));
        assert!(!errors_of(&wf).is_empty());

        // Only a step that picks a control may name it by its words: never set_text, never
        // a postcondition.
        let mut wf = workflow();
        wf["procedure"][0]["selector"] = row(json!({}));
        assert!(errors_of(&wf)
            .contains(&"procedure[0].selector contains a non-stable selector field".to_owned()));
        let mut wf = workflow();
        wf["procedure"][0]["postconditions"] =
            json!([{"kind": "element_present", "selector": row(json!({}))}]);
        assert!(errors_of(&wf).contains(
            &"procedure[0].postconditions[0].selector contains a non-stable selector field"
                .to_owned()
        ));
    }

    #[test]
    fn enter_only_in_a_search_field() {
        let mut wf = workflow();
        wf["procedure"][1] = json!({"stepId": "go", "action": "press_enter", "selector": selector(),
            "postconditions": [present()]});
        assert_eq!(errors_of(&wf), Vec::<String>::new());
        wf["procedure"][1]["selector"] =
            json!({"packageName": "com.example.app", "resourceId": "com.example.app:id/entry"});
        assert!(errors_of(&wf).contains(
            &"procedure[1] presses Enter outside a search field, where it could send".to_owned()
        ));
        wf["procedure"][1]
            .as_object_mut()
            .unwrap()
            .remove("selector");
        assert!(
            errors_of(&wf).contains(&"procedure[1].selector needs a stable selector".to_owned())
        );
    }

    #[test]
    fn app_and_risk_rules() {
        let mut wf = workflow();
        wf["app"] = json!({"packageName": "nodots", "minVersionCode": 0, "maxVersionCode": -1});
        wf["risk"] = json!("R2");
        wf["idempotency"] = json!("nope");
        let errors = errors_of(&wf);
        assert!(errors.contains(&"a valid package name is required".to_owned()));
        assert!(errors.contains(&"minVersionCode must be a positive integer".to_owned()));
        assert!(errors.contains(&"maxVersionCode must be at least minVersionCode".to_owned()));
        assert!(errors.contains(&"only R0/R1 workflows can be learned".to_owned()));
        assert!(errors.contains(&"an idempotency rule is required".to_owned()));

        let mut r1 = workflow();
        r1["risk"] = json!("R1");
        assert!(errors_of(&r1).contains(&"R1 workflows must verify before retrying".to_owned()));

        let mut pattern = workflow();
        pattern["app"]["versionNamePattern"] = json!("^1\\.");
        assert!(validate_workflow(&pattern, true).ok);
        assert_eq!(
            validate_workflow(&pattern, false).errors,
            ["invalid version name pattern"]
        );
        assert!(!validate_workflow(&json!({}), true).ok);
    }

    #[test]
    fn safe_reference_redacts() {
        assert_eq!(
            safe_reference("Password: hunter2 and code 123456 ok, API key=abc"),
            "Password=[redacted] and code [redacted-code] ok, API key=[redacted]"
        );
        assert_eq!(safe_reference(&"a".repeat(2500)).len(), 2000);
        assert!(is_record_id("abc.def:1"));
        assert!(!is_record_id("1abc"));
    }

    #[test]
    fn app_matching() {
        let app = json!({"packageName": "p.q", "minVersionCode": 5, "maxVersionCode": 9});
        let env = |code: i32| json!({"packageName": "p.q", "versionCode": code});
        assert!(app_matches(&app, &env(5), true));
        assert!(!app_matches(&app, &env(4), true));
        assert!(!app_matches(&app, &env(10), true));
        assert!(!app_matches(
            &app,
            &json!({"packageName": "x.y", "versionCode": 6}),
            true
        ));
        assert!(!app_matches(
            &app,
            &json!({"packageName": "p.q", "versionCode": 6.5}),
            true
        ));
        let with = json!({"packageName": "p.q", "minVersionCode": 5, "versionNamePattern": "^1"});
        assert!(app_matches(&with, &env(6), true));
        assert!(!app_matches(&with, &env(6), false));
    }

    fn receipt(run: &str, proof: &str) -> Value {
        json!({
            "runId": run, "workflowRevision": 1, "proofDigest": proof,
            "independentlyVerified": true, "deterministic": true,
            "verifier": "native_accessibility", "executorId": "exec", "verifierId": "verify",
            "packageName": "com.example.app", "versionCode": 10, "checkedPostconditions": 2,
            "verifiedAt": 1,
        })
    }

    #[test]
    fn successes_must_be_independent_distinct_and_complete() {
        let wf = workflow();
        let good = receipt("run1", "proof-proof-proof-1");
        assert!(valid_success(&wf, &good, true));
        let mut same_actor = good.clone();
        same_actor["verifierId"] = json!("exec");
        assert!(!valid_success(&wf, &same_actor, true));
        let mut model = good.clone();
        model["verifier"] = json!("model");
        assert!(!valid_success(&wf, &model, true));
        let mut few = good.clone();
        few["checkedPostconditions"] = json!(1);
        assert!(!valid_success(&wf, &few, true));
        let mut short_proof = good.clone();
        short_proof["proofDigest"] = json!("short");
        assert!(!valid_success(&wf, &short_proof, true));
        let mut stale = good.clone();
        stale["workflowRevision"] = json!(2);
        assert!(!valid_success(&wf, &stale, true));

        let mut with_history = workflow();
        with_history["successHistory"] = json!([
            good,
            receipt("run1", "proof-proof-proof-2"),
            receipt("run2", "proof-proof-proof-1"),
            receipt("run3", "proof-proof-proof-3"),
            same_actor,
        ]);
        assert_eq!(qualifying_successes(&with_history, &[true; 5]), [0, 3]);
    }
}
