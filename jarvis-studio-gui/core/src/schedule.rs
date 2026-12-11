//! The `schedule` domain: saved routines (`routines.rs`), the on-device agenda
//! (`agenda.rs`) and standing intents (`intents.rs`, event-conditioned reminders). Ports
//! of `src/brain/schedule/routines.ts` and `store.ts`; `intents.rs` was written here.
//!
//! Everything here is a decision over facts passed in. Storage, timers, the native
//! alarm scheduler and the system clock stay in TypeScript, and so does anything that
//! needs a time zone: the facade passes local wall-clock facts (a `YYYY-MM-DD` string,
//! a `getDay()` number, minutes since midnight) and turns wall-clock answers back into
//! epochs, so daylight-saving behaviour is exactly what `Date` gives.

mod agenda;
mod intents;
pub(crate) mod routines;

use crate::bridge::{unknown, CoreError};
use crate::js;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    if let Some(answer) = routines::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = agenda::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = intents::dispatch(name, &args) {
        return answer;
    }
    unknown(name)
}

// ── Shared helpers ──────────────────────────────────────────────────────────

/// A stored string field: anything else (a hand-edited or old row) reads as absent.
pub(crate) fn lenient_string<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::String(s) => Some(s),
        _ => None,
    })
}

/// Like [`lenient_string`] but absent reads as `""`.
pub(crate) fn lenient_text<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(lenient_string(d)?.unwrap_or_default())
}

/// A stored number field; anything else reads as absent.
pub(crate) fn lenient_number<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    Ok(Value::deserialize(d)?.as_f64())
}

/// JavaScript `Number(string)` for the plain decimal forms that occur here.
pub(crate) fn js_number(s: &str) -> f64 {
    let t = js::trim(s);
    if t.is_empty() {
        return 0.0;
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '+' | '-' | '.' | 'e' | 'E'))
    {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// JavaScript `Number(value)` for a JSON value.
pub(crate) fn js_number_of(v: Option<&Value>) -> f64 {
    match v {
        None | Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => js_number(s),
        Some(_) => f64::NAN,
    }
}

/// JavaScript `String(value ?? "")`.
pub(crate) fn js_string_of(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(_) => "[object Object]".to_owned(),
    }
}

/// JavaScript truthiness of a JSON value.
pub(crate) fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// JavaScript `a < b` on strings compares UTF-16 code units.
pub(crate) fn cmp_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `s.trim().slice(0, n)` — the clamp every user-typed name and prompt gets.
pub(crate) fn clamp_trimmed(s: &str, n: usize) -> String {
    js::utf16_slice(js::trim(s), 0, n)
}
