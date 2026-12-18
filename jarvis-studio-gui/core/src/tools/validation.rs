//! Port of `validateToolCall` (`src/brain/tools/validation.ts`): check one call against
//! the authorized palette's declaration for it.
//!
//! `parseToolArguments` stays in TypeScript: it is `JSON.parse` plus a prototype check
//! (`isObject`), both properties of the JS engine.
//!
//! JSON cannot carry everything a JS arguments object can, so the facade sends the
//! top-level entries in `Object.entries` order (which fixes the order of the error
//! messages) as `[key, value, native]`: `value` is the JSON value, or `native` says
//! what a non-JSON value is (`undefined`, a function, `NaN`, `Infinity`...). Whether
//! `args` was a plain object at all is decided there too (`null` here = not one).

use super::jsval::{is_safe_integer, json_type_of, number_to_string, Native, Val};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

/// One declared parameter (`ToolParam`).
#[derive(Debug, Clone, Deserialize)]
pub struct Param {
    #[serde(rename = "type")]
    pub ty: String,
    #[serde(default, rename = "enum")]
    pub allowed: Option<Vec<String>>,
    #[serde(default)]
    pub minimum: Option<f64>,
    #[serde(default)]
    pub maximum: Option<f64>,
    /// An `array` parameter's element type.
    #[serde(default)]
    pub items: Option<Items>,
    #[serde(default, rename = "maxItems")]
    pub max_items: Option<usize>,
}

/// `items` of an `array` parameter (the tools declare lists of strings: `list()` in
/// `definitions/define.ts`), optionally from a fixed set.
#[derive(Debug, Clone, Deserialize)]
pub struct Items {
    #[serde(rename = "type")]
    pub ty: String,
    #[serde(default, rename = "enum")]
    pub allowed: Option<Vec<String>>,
}

/// The parts of a `ToolDeclaration` validation reads.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Declaration {
    #[serde(default)]
    pub properties: BTreeMap<String, Param>,
    #[serde(default)]
    pub required: Vec<String>,
}

/// One top-level argument as the facade sends it.
#[derive(Debug, Clone, Deserialize)]
pub struct Entry(String, Option<Value>, Option<Native>);

/// A rejected call, shaped like the `ToolResult` the loop hands back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Rejection {
    pub ok: bool,
    pub error: &'static str,
    pub summary: String,
}

/// Facade entry point: `(name, entries | null, argumentError | null, declaration | null)`.
#[allow(clippy::type_complexity)]
pub fn validate_tool_call_args(
    (name, entries, argument_error, declaration): (
        String,
        Option<Vec<Entry>>,
        Option<String>,
        Option<Declaration>,
    ),
) -> Option<Rejection> {
    validate_tool_call(
        &name,
        entries.as_deref(),
        argument_error.as_deref(),
        declaration.as_ref(),
    )
}

/// The arguments by key.
struct Args<'a> {
    entries: Vec<(&'a str, Val)>,
}

impl Args<'_> {
    /// `a[key]`, with a missing key and `undefined` the same thing.
    fn get(&self, key: &str) -> Option<&Val> {
        self.entries
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, v)| v)
            .filter(|v| !v.is_undefined())
    }

    /// `Object.hasOwn(args, key)`.
    fn has(&self, key: &str) -> bool {
        self.entries.iter().any(|(k, _)| *k == key)
    }

    /// `a.key === "text"`.
    fn is(&self, key: &str, text: &str) -> bool {
        self.get(key).and_then(Val::as_str) == Some(text)
    }

    /// `String(a.key)`.
    fn text(&self, key: &str) -> String {
        self.get(key)
            .map_or_else(|| "undefined".to_owned(), Val::to_js_string)
    }

    /// `String(a.key ?? "")`.
    fn text_or_empty(&self, key: &str) -> String {
        match self.get(key) {
            Some(v) if !v.is_nullish() => v.to_js_string(),
            _ => String::new(),
        }
    }

    /// `a.key === true`.
    fn flag(&self, key: &str) -> bool {
        matches!(self.get(key), Some(Val::Json(Value::Bool(true))))
    }

    /// A non-empty list.
    fn has_items(&self, key: &str) -> bool {
        matches!(self.get(key), Some(Val::Json(Value::Array(list))) if !list.is_empty())
    }

    /// Is `String(a.key)` one of `options`?
    fn text_in(&self, key: &str, options: &[&str]) -> bool {
        options.contains(&self.text(key).as_str())
    }
}

/// Validate against the authorized full palette, including groups not yet advertised.
/// `declaration` is the palette's entry for the call (`None`: no such tool); `entries`
/// the call's arguments (`None`: not an object). Returns the rejection, or `None`
/// when the call may run.
pub fn validate_tool_call(
    name: &str,
    entries: Option<&[Entry]>,
    argument_error: Option<&str>,
    declaration: Option<&Declaration>,
) -> Option<Rejection> {
    let argument_error = argument_error.filter(|e| !e.is_empty());
    let mut errors: Vec<String> = Vec::new();
    if declaration.is_none() {
        errors.push("Unknown or unavailable tool.".into());
    }
    if let Some(e) = argument_error {
        errors.push(e.to_owned());
    }
    if entries.is_none() {
        errors.push("Arguments must be an object.".into());
    }
    if let (Some(declaration), Some(entries), None) = (declaration, entries, argument_error) {
        let args = Args {
            entries: entries
                .iter()
                .map(|Entry(key, value, native)| {
                    let val = match native {
                        Some(n) => Val::Native(n.clone()),
                        None => Val::Json(value.clone().unwrap_or(Value::Null)),
                    };
                    (key.as_str(), val)
                })
                .collect(),
        };
        check_declared(declaration, &args, &mut errors);
        check_actions(name, &args, &mut errors);
    }
    if errors.is_empty() {
        return None;
    }
    Some(Rejection {
        ok: false,
        error: "invalid_tool_call",
        summary: format!(
            "Not run: {} Correct the call using the tool's declared arguments.",
            errors.join(" ")
        ),
    })
}

/// Required keys, accepted keys, types, enums and ranges from the declaration.
fn check_declared(declaration: &Declaration, args: &Args, errors: &mut Vec<String>) {
    let mut seen = HashSet::new();
    let required: Vec<&String> = declaration
        .required
        .iter()
        .filter(|key| seen.insert(key.as_str()))
        .collect();
    for key in &required {
        if !args.has(key) {
            errors.push(format!("{key} is required."));
        }
    }
    for (key, value) in &args.entries {
        let Some(schema) = declaration.properties.get(*key) else {
            errors.push(format!("{key} is not an accepted argument."));
            continue;
        };
        if !has_declared_type(schema, value) {
            match &schema.items {
                Some(items) if schema.ty == "array" => {
                    errors.push(format!("{key} must be a list of {}s.", items.ty));
                }
                _ => errors.push(format!("{key} must be {}.", schema.ty)),
            }
            continue;
        }
        if let Val::Json(Value::Array(list)) = value {
            if schema.max_items.is_some_and(|max| list.len() > max) {
                let max = schema.max_items.unwrap_or_default();
                errors.push(format!("{key} takes at most {max} items."));
            }
            let allowed = schema.items.as_ref().and_then(|i| i.allowed.as_ref());
            if let Some(allowed) = allowed {
                if !list
                    .iter()
                    .all(|v| v.as_str().is_some_and(|s| allowed.iter().any(|a| a == s)))
                {
                    errors.push(format!("{key} may only hold: {}.", allowed.join(", ")));
                }
            }
        }
        if required.iter().any(|r| r.as_str() == *key)
            && value.as_str().is_some_and(|s| js::trim(s).is_empty())
        {
            errors.push(format!("{key} must not be empty."));
        }
        if let Some(allowed) = &schema.allowed {
            if !value
                .as_str()
                .is_some_and(|s| allowed.iter().any(|a| a == s))
            {
                errors.push(format!("{key} must be one of: {}.", allowed.join(", ")));
            }
        }
        if let Some(n) = value.as_finite() {
            let below = schema.minimum.is_some_and(|min| n < min);
            let above = schema.maximum.is_some_and(|max| n > max);
            if below || above {
                errors.push(format!(
                    "{key} must be between {} and {}.",
                    schema.minimum.map_or_else(|| "-∞".into(), number_to_string),
                    schema.maximum.map_or_else(|| "∞".into(), number_to_string),
                ));
            }
        }
    }
}

/// Does `value` have the declared type? Numbers must be finite, integers safe; a list's
/// every element must have its `items` type.
fn has_declared_type(schema: &Param, value: &Val) -> bool {
    if schema.ty == "array" {
        let Val::Json(Value::Array(list)) = value else {
            return false;
        };
        let item = schema.items.as_ref().map_or("string", |i| i.ty.as_str());
        return list.iter().all(|v| json_type_of(v) == item);
    }
    if schema.ty == "number" || schema.ty == "integer" {
        return value
            .as_finite()
            .is_some_and(|n| schema.ty != "integer" || is_safe_integer(n));
    }
    value.type_of() == schema.ty
}

/// `need(...keys)`: each must be a non-blank string.
fn need(args: &Args, keys: &[&str], errors: &mut Vec<String>) {
    for key in keys {
        if args
            .get(key)
            .and_then(Val::as_str)
            .is_none_or(|s| js::trim(s).is_empty())
        {
            errors.push(format!("{key} is required for this action."));
        }
    }
}

/// Cross-field rules for tools whose arguments depend on their `action`.
fn check_actions(name: &str, a: &Args, errors: &mut Vec<String>) {
    match name {
        "set_my_location" if a.is("action", "set") => need(a, &["place"], errors),
        "device_control" if a.text_in("action", &["volume_up", "volume_down"]) => {
            if let Some(value) = a.get("value") {
                let positive = match value {
                    Val::Json(_) => value.as_finite().is_some_and(|n| n >= 1.0),
                    // NaN < 1 is false in JS; only -Infinity is below.
                    Val::Native(n) if n.js_type == "number" => n.text != "-Infinity",
                    Val::Native(_) => false,
                };
                if !positive {
                    errors.push("Volume steps must be positive.".into());
                }
            }
        }
        "manage_routine" if !a.is("action", "list") => {
            need(a, &["name"], errors);
            if a.is("action", "add") {
                need(a, &["prompt"], errors);
                if a.flag("at_home") && a.has("time") {
                    errors.push("Give time or at_home, not both.".to_owned());
                }
            }
        }
        "manage_standing_reminder" if a.is("action", "add") => {
            need(a, &["remind", "when"], errors);
            match a.text_or_empty("when").as_str() {
                "message" => need(a, &["from"], errors),
                "routine" => need(a, &["routine"], errors),
                "mention" if !a.has_items("about") => {
                    errors.push("about is required for this action.".into());
                }
                _ => {}
            }
        }
        "manage_standing_reminder" if a.is("action", "cancel") && !a.flag("all") => {
            need(a, &["match"], errors);
        }
        "manage_mission" if a.is("action", "add") => need(a, &["objective", "time"], errors),
        "manage_mission" if a.is("action", "stop") => need(a, &["match"], errors),
        "manage_playbook" if !a.is("action", "list") => {
            need(a, &["name"], errors);
            if a.is("action", "add") {
                need(a, &["steps"], errors);
            }
        }
        "manage_schedule" if a.text_in("action", &["add", "edit", "remove"]) => {
            need(a, &["task"], errors);
            if a.is("action", "edit")
                && js::trim(&a.text_or_empty("new_time")).is_empty()
                && js::trim(&a.text_or_empty("new_task")).is_empty()
            {
                errors.push("An edit requires new_time or new_task.".into());
            }
        }
        // Words, a file JARVIS made, or photos the user picks (WhatsApp); a send of none of
        // them says nothing, and a file and a pick at once is two different sends.
        "send_message" => {
            let file = !js::trim(&a.text_or_empty("file")).is_empty();
            let pick = a.flag("pick_photos");
            if file && pick {
                errors.push("Give file or pick_photos, not both.".into());
            } else if !file && !pick {
                need(a, &["text"], errors);
            }
        }
        "customize_screen" => customize_screen(a, errors),
        "tv_control" => tv_control(a, errors),
        "set_reminder" => set_reminder(a, errors),
        _ => {}
    }
    // Times and dates are a declared machine format, never words to interpret.
    match name {
        "manage_schedule" => {
            clock(a, "time", errors);
            clock(a, "new_time", errors);
        }
        "manage_routine" => clock(a, "time", errors),
        "manage_mission" => {
            clock(a, "time", errors);
            date(a, "until", errors);
        }
        "set_reminder" => {
            clock(a, "time", errors);
            date(a, "date", errors);
        }
        _ => {}
    }
}

/// `key`, when given, is a 24-hour clock time, `HH:MM`.
fn clock(a: &Args, key: &str, errors: &mut Vec<String>) {
    if let Some(v) = a.get(key).and_then(Val::as_str).filter(|v| !v.is_empty()) {
        if crate::schedule::clock_time(v).is_none() {
            errors.push(format!("{key} must be a 24-hour time, HH:MM."));
        }
    }
}

/// `key`, when given, is a calendar date that exists, `YYYY-MM-DD`.
fn date(a: &Args, key: &str, errors: &mut Vec<String>) {
    if let Some(v) = a.get(key).and_then(Val::as_str).filter(|v| !v.is_empty()) {
        if crate::schedule::iso_date(v).is_none() {
            errors.push(format!("{key} must be a real date, YYYY-MM-DD."));
        }
    }
}

/// A reminder is a countdown (`in_seconds`) or a time of day (`time`, with `date` for a
/// later day), never both.
fn set_reminder(a: &Args, errors: &mut Vec<String>) {
    let countdown = a.get("in_seconds").is_some();
    let at = a
        .get("time")
        .and_then(Val::as_str)
        .is_some_and(|t| !t.is_empty());
    if countdown == at {
        errors
            .push("Give in_seconds for a countdown, or time (and date) for a time of day.".into());
    }
    if countdown
        && a.get("date")
            .and_then(Val::as_str)
            .is_some_and(|d| !d.is_empty())
    {
        errors.push("date goes with time, not in_seconds.".into());
    }
}

/// Each action names the one setting it changes; the settings themselves are declared
/// choices (or a hex code), so nothing reads a value out of a phrase.
fn customize_screen(a: &Args, errors: &mut Vec<String>) {
    if a.text_in(
        "action",
        &["show_panel", "hide_panel", "toggle_panel", "move_panel"],
    ) {
        need(a, &["panel"], errors);
    }
    let either = |one: &str, other: &str, errors: &mut Vec<String>| {
        let given = |k: &str| {
            a.get(k)
                .and_then(Val::as_str)
                .is_some_and(|s| !s.is_empty())
        };
        if !given(one) && !given(other) {
            errors.push(format!("{one} or {other} is required for this action."));
        }
    };
    match a.text_or_empty("action").as_str() {
        "set_theme" => either("colour", "hex", errors),
        "set_style" => either("style", "preset", errors),
        "set_background" => need(a, &["background"], errors),
        "set_density" => need(a, &["density"], errors),
        "move_panel" => need(a, &["direction"], errors),
        _ => {}
    }
    if let Some(hex) = a.get("hex").and_then(Val::as_str).filter(|h| !h.is_empty()) {
        if !js::test(r"^#?[0-9a-f]{6}$", "i", hex) {
            errors.push("hex must be a colour code, #RRGGBB.".into());
        }
    }
}

fn tv_control(a: &Args, errors: &mut Vec<String>) {
    if a.is("action", "open_app") && !a.get("target").is_some_and(Val::truthy) {
        need(a, &["app"], errors);
    }
    if a.text_in("action", &["task", "key", "set_volume"]) {
        need(a, &["target"], errors);
        if a.is("action", "set_volume") && !js::test(r"^(?:100|[1-9]?\d)$", "", &a.text("target")) {
            errors.push("target must be a volume from 0 to 100.".into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn declaration(value: Value) -> Declaration {
        serde_json::from_value(value).unwrap()
    }

    fn entries(args: Value) -> Vec<Entry> {
        let Value::Object(map) = args else {
            panic!("object")
        };
        map.into_iter()
            .map(|(k, v)| Entry(k, Some(v), None))
            .collect()
    }

    fn native(key: &str, js_type: &str, text: &str) -> Entry {
        Entry(
            key.into(),
            None,
            Some(Native {
                js_type: js_type.into(),
                text: text.into(),
            }),
        )
    }

    fn summary(
        name: &str,
        args: Option<Vec<Entry>>,
        err: Option<&str>,
        d: Option<&Declaration>,
    ) -> Option<String> {
        validate_tool_call(name, args.as_deref(), err, d).map(|r| r.summary)
    }

    fn volume() -> Declaration {
        declaration(json!({
            "properties": {"level": {"type": "integer", "minimum": 0, "maximum": 100}},
            "required": ["level"]
        }))
    }

    #[test]
    fn a_valid_call_passes() {
        let d = volume();
        assert_eq!(
            summary(
                "set_volume",
                Some(entries(json!({"level": 40}))),
                None,
                Some(&d)
            ),
            None
        );
    }

    #[test]
    fn unknown_tool_and_non_object_arguments() {
        assert_eq!(
            summary("nope", None, None, None).unwrap(),
            "Not run: Unknown or unavailable tool. Arguments must be an object. Correct the call using the tool's declared arguments."
        );
    }

    #[test]
    fn malformed_wire_arguments_report_their_error() {
        let d = volume();
        let msg = summary(
            "set_volume",
            Some(vec![]),
            Some("Arguments must be a valid JSON object."),
            Some(&d),
        )
        .unwrap();
        assert!(msg.contains("Arguments must be a valid JSON object."));
        assert!(!msg.contains("is required"));
    }

    #[test]
    fn missing_extra_and_mistyped_arguments() {
        let d = volume();
        let msg = summary("set_volume", Some(vec![]), None, Some(&d)).unwrap();
        assert!(msg.contains("level is required."));
        let msg = summary(
            "set_volume",
            Some(entries(json!({"level": 1.5, "x": 1}))),
            None,
            Some(&d),
        )
        .unwrap();
        assert!(msg.contains("level must be integer."));
        assert!(msg.contains("x is not an accepted argument."));
        let msg = summary(
            "set_volume",
            Some(entries(json!({"level": 101}))),
            None,
            Some(&d),
        )
        .unwrap();
        assert!(msg.contains("level must be between 0 and 100."));
    }

    #[test]
    fn non_json_values_fail_like_in_javascript() {
        let d = volume();
        let msg = summary(
            "set_volume",
            Some(vec![native("level", "number", "NaN")]),
            None,
            Some(&d),
        )
        .unwrap();
        assert!(msg.contains("level must be integer."));
        // `{level: undefined}` has the key (so it isn't "required") but the wrong type.
        let msg = summary(
            "set_volume",
            Some(vec![native("level", "undefined", "undefined")]),
            None,
            Some(&d),
        )
        .unwrap();
        assert!(msg.contains("level must be integer."));
        assert!(!msg.contains("is required."));
    }

    #[test]
    fn enums_and_blank_required_strings() {
        let d = declaration(json!({
            "properties": {
                "mode": {"type": "string", "enum": ["a", "b"]},
                "name": {"type": "string"}
            },
            "required": ["name"]
        }));
        let msg = summary(
            "t",
            Some(entries(json!({"mode": "c", "name": "  "}))),
            None,
            Some(&d),
        )
        .unwrap();
        assert!(msg.contains("mode must be one of: a, b."));
        assert!(msg.contains("name must not be empty."));
    }

    #[test]
    fn lists_of_strings() {
        let d = declaration(json!({
            "properties": {"about": {"type": "array", "items": {"type": "string"}, "maxItems": 2}}
        }));
        let call = |args: Value| summary("t", Some(entries(args)), None, Some(&d));
        assert_eq!(call(json!({"about": ["pharmacy", "chemist"]})), None);
        assert_eq!(call(json!({"about": []})), None);
        let msg = call(json!({"about": "pharmacy, chemist"})).unwrap();
        assert!(msg.contains("about must be a list of strings."));
        let msg = call(json!({"about": ["pharmacy", 3]})).unwrap();
        assert!(msg.contains("about must be a list of strings."));
        let msg = call(json!({"about": ["a", "b", "c"]})).unwrap();
        assert!(msg.contains("about takes at most 2 items."));
    }

    #[test]
    fn a_standing_reminder_names_its_event_and_what_that_event_needs() {
        let d = loose(json!({
            "action": {"type": "string"}, "remind": {"type": "string"},
            "when": {"type": "string"}, "from": {"type": "string"},
            "about": {"type": "array", "items": {"type": "string"}},
            "routine": {"type": "string"}, "match": {"type": "string"},
            "all": {"type": "boolean"}
        }));
        let call = |args: Value| {
            summary(
                "manage_standing_reminder",
                Some(entries(args)),
                None,
                Some(&d),
            )
        };
        let msg = call(json!({"action": "add", "remind": "x", "from": "Mum"})).unwrap();
        assert!(msg.contains("when is required for this action."));
        let msg = call(json!({"action": "add", "remind": "x", "when": "message"})).unwrap();
        assert!(msg.contains("from is required for this action."));
        let msg = call(json!({"action": "add", "remind": "x", "when": "mention", "about": []}));
        assert!(msg.unwrap().contains("about is required for this action."));
        assert_eq!(
            call(json!({"action": "add", "remind": "x", "when": "mention", "about": ["car"]})),
            None
        );
        let msg = call(json!({"action": "cancel"})).unwrap();
        assert!(msg.contains("match is required for this action."));
        assert_eq!(call(json!({"action": "cancel", "all": true})), None);
    }

    #[test]
    fn list_items_from_a_fixed_set() {
        let d = declaration(json!({"properties": {"days": {
            "type": "array", "items": {"type": "string", "enum": ["mon", "tue"]}
        }}}));
        let call = |args: Value| summary("t", Some(entries(args)), None, Some(&d));
        assert_eq!(call(json!({"days": ["mon", "tue"]})), None);
        let msg = call(json!({"days": ["mon", "monday"]})).unwrap();
        assert!(msg.contains("days may only hold: mon, tue."));
    }

    #[test]
    fn a_routine_runs_at_a_time_or_on_getting_home() {
        let d = loose(json!({
            "action": {"type": "string"}, "name": {"type": "string"},
            "prompt": {"type": "string"}, "time": {"type": "string"},
            "at_home": {"type": "boolean"}
        }));
        let call = |args: Value| summary("manage_routine", Some(entries(args)), None, Some(&d));
        let base = json!({"action": "add", "name": "n", "prompt": "p"});
        let with = |extra: Value| {
            let mut v = base.clone();
            if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
                o.extend(e.clone());
            }
            v
        };
        assert_eq!(call(with(json!({"time": "07:30"}))), None);
        assert_eq!(call(with(json!({"at_home": true}))), None);
        let both = call(with(json!({"time": "07:30", "at_home": true}))).unwrap();
        assert!(both.contains("Give time or at_home, not both."));
        let words = call(with(json!({"time": "home"}))).unwrap();
        assert!(words.contains("time must be a 24-hour time, HH:MM."));
    }

    #[test]
    fn a_mission_has_an_objective_a_daily_time_and_a_real_last_day() {
        let d = loose(json!({
            "action": {"type": "string"}, "objective": {"type": "string"},
            "time": {"type": "string"}, "until": {"type": "string"},
            "match": {"type": "string"}
        }));
        let call = |args: Value| summary("manage_mission", Some(entries(args)), None, Some(&d));
        assert_eq!(
            call(json!({"action": "add", "objective": "x", "time": "20:00"})),
            None
        );
        assert_eq!(call(json!({"action": "list"})), None);
        let msg = call(json!({"action": "add", "objective": "x"})).unwrap();
        assert!(msg.contains("time is required for this action."));
        let msg = call(json!({"action": "add", "objective": "x", "time": "evening"})).unwrap();
        assert!(msg.contains("time must be a 24-hour time, HH:MM."));
        let msg = call(
            json!({"action": "add", "objective": "x", "time": "20:00", "until": "2027-02-30"}),
        );
        assert!(msg.is_some());
        let msg = call(json!({"action": "stop"})).unwrap();
        assert!(msg.contains("match is required for this action."));
    }

    #[test]
    fn a_reminder_is_a_countdown_or_a_time_of_day() {
        let d = loose(json!({
            "text": {"type": "string"}, "in_seconds": {"type": "integer"},
            "time": {"type": "string"}, "date": {"type": "string"}
        }));
        let call = |args: Value| summary("set_reminder", Some(entries(args)), None, Some(&d));
        assert_eq!(call(json!({"text": "x", "in_seconds": 600})), None);
        assert_eq!(call(json!({"text": "x", "time": "15:00"})), None);
        assert_eq!(
            call(json!({"text": "x", "time": "9:30", "date": "2028-02-29"})),
            None
        );
        let both = call(json!({"text": "x", "in_seconds": 60, "time": "15:00"})).unwrap();
        assert!(both.contains("Give in_seconds for a countdown, or time"));
        assert!(call(json!({"text": "x"}))
            .unwrap()
            .contains("Give in_seconds"));
        let words = call(json!({"text": "x", "time": "3pm"})).unwrap();
        assert!(words.contains("time must be a 24-hour time, HH:MM."));
        for bad in ["tomorrow", "2027-02-29", "2026-13-01", "11/12/2026"] {
            let msg = call(json!({"text": "x", "time": "09:00", "date": bad})).unwrap();
            assert!(
                msg.contains("date must be a real date, YYYY-MM-DD."),
                "{bad}"
            );
        }
        let dated = call(json!({"text": "x", "in_seconds": 60, "date": "2026-12-25"}));
        assert!(dated.unwrap().contains("date goes with time"));
    }

    #[test]
    fn a_screen_change_names_its_setting() {
        let d = loose(json!({
            "action": {"type": "string"}, "colour": {"type": "string"},
            "hex": {"type": "string"}, "style": {"type": "string"},
            "preset": {"type": "string"}, "background": {"type": "string"},
            "density": {"type": "string"}, "panel": {"type": "string"},
            "direction": {"type": "string"}
        }));
        let call = |args: Value| summary("customize_screen", Some(entries(args)), None, Some(&d));
        assert_eq!(
            call(json!({"action": "set_theme", "colour": "amber"})),
            None
        );
        assert_eq!(call(json!({"action": "set_theme", "hex": "#12ab9F"})), None);
        let msg = call(json!({"action": "set_theme"})).unwrap();
        assert!(msg.contains("colour or hex is required"));
        let msg = call(json!({"action": "set_theme", "hex": "teal"})).unwrap();
        assert!(msg.contains("hex must be a colour code"));
        assert!(call(json!({"action": "set_style"}))
            .unwrap()
            .contains("style or preset"));
        assert!(call(json!({"action": "move_panel", "panel": "weather"}))
            .unwrap()
            .contains("direction is required"));
    }

    fn loose(properties: Value) -> Declaration {
        declaration(json!({ "properties": properties }))
    }

    #[test]
    fn action_rules() {
        let any = loose(json!({
            "action": {"type": "string"}, "task": {"type": "string"},
            "target": {"type": "string"}, "days": {"type": "string"},
            "value": {"type": "number"}, "new_time": {"type": "string"}
        }));
        let run = |name: &str, args: Value| summary(name, Some(entries(args)), None, Some(&any));
        assert!(run("manage_schedule", json!({"action": "add"}))
            .unwrap()
            .contains("task is required for this action."));
        assert!(
            run("manage_schedule", json!({"action": "edit", "task": "x"}))
                .unwrap()
                .contains("An edit requires new_time or new_task.")
        );
        assert!(run(
            "manage_schedule",
            json!({"action": "edit", "task": "x", "new_time": "9:05"})
        )
        .is_none());
        // A time is HH:MM, never words to read: "9", "9am", "after lunch" are refused.
        for said in ["9", "9am", "after lunch", "24:00"] {
            assert!(run(
                "manage_schedule",
                json!({"action": "edit", "task": "x", "new_time": said})
            )
            .unwrap()
            .contains("new_time must be a 24-hour time, HH:MM."));
        }
        assert!(run(
            "tv_control",
            json!({"action": "set_volume", "target": "101"})
        )
        .unwrap()
        .contains("target must be a volume from 0 to 100."));
        assert!(run(
            "tv_control",
            json!({"action": "set_volume", "target": "100"})
        )
        .is_none());
        assert!(
            run("device_control", json!({"action": "volume_up", "value": 0}))
                .unwrap()
                .contains("Volume steps must be positive.")
        );
        assert!(run("device_control", json!({"action": "volume_up", "value": 2})).is_none());
    }

    #[test]
    fn a_message_is_words_a_file_or_a_pick_of_photos() {
        let any = loose(json!({
            "to": {"type": "string"}, "text": {"type": "string"},
            "file": {"type": "string"}, "pick_photos": {"type": "boolean"}
        }));
        let run = |args: Value| summary("send_message", Some(entries(args)), None, Some(&any));
        assert!(run(json!({"to": "Papa"}))
            .unwrap()
            .contains("text is required for this action."));
        assert!(run(json!({"to": "Papa", "text": "hi"})).is_none());
        assert!(run(json!({"to": "Papa", "file": "abc123"})).is_none());
        // The user picks them: no words, no file.
        assert!(run(json!({"to": "Papa", "pick_photos": true})).is_none());
        assert!(run(json!({"to": "Papa", "pick_photos": false}))
            .unwrap()
            .contains("text is required for this action."));
        assert!(
            run(json!({"to": "Papa", "file": "abc123", "pick_photos": true}))
                .unwrap()
                .contains("Give file or pick_photos, not both.")
        );
    }
}
