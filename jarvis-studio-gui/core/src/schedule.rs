//! The `schedule` domain: saved routines (`routines.rs`) and the plans the phone runs
//! for some of them (`plan.rs`, MASTERPLAN F2), the on-device agenda
//! (`agenda.rs`), standing intents (`intents.rs`, event-conditioned reminders),
//! missions (`mission.rs`, MASTERPLAN idea 4: a read-only goal checked once a day) and
//! the chief of staff's alarm rule (`alarm_clash.rs`, MASTERPLAN idea 8). Ports
//! of `src/brain/schedule/routines.ts` and `store.ts`; `intents.rs` was written here.
//!
//! Everything here is a decision over facts passed in. Storage, timers, the native
//! alarm scheduler and the system clock stay in TypeScript, and so does anything that
//! needs a time zone: the facade passes local wall-clock facts (a `YYYY-MM-DD` string,
//! a `getDay()` number, minutes since midnight) and turns wall-clock answers back into
//! epochs, so daylight-saving behaviour is exactly what `Date` gives.

pub(crate) mod agenda;
pub(crate) mod alarm_clash;
mod intents;
pub(crate) mod mission;
pub(crate) mod plan;
pub(crate) mod routines;

use crate::bridge::{unknown, CoreError};
use crate::js;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        // A declared tool argument's parts: the facade builds the moment with `Date`.
        "clock_time" => {
            return crate::bridge::run(args, |(s,): (String,)| {
                clock_time(&s)
                    .map(|(hour, minute)| serde_json::json!({"hour": hour, "minute": minute}))
            })
        }
        // The weekday lists, for the TypeScript mirror's test (define.ts).
        "weekdays" => {
            return Ok(serde_json::json!({"codes": WEEKDAYS, "names": DAY_NAMES}));
        }
        "iso_date" => {
            return crate::bridge::run(args, |(s,): (String,)| {
                iso_date(&s).map(|(year, month, day)| {
                    serde_json::json!({"year": year, "month": month, "day": day})
                })
            })
        }
        _ => {}
    }
    if let Some(answer) = routines::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = plan::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = alarm_clash::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = agenda::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = intents::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = mission::dispatch(name, &args) {
        return answer;
    }
    unknown(name)
}

// ── Shared helpers ──────────────────────────────────────────────────────────

/// The weekday codes the tools declare (a `days` list), Monday first.
pub(crate) const WEEKDAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/// The weekday names, Monday first: the agenda's day keys, the schedule tool's `day`
/// choices, and what a stored routine's day spec spells out. The one list of them
/// (`define.ts` mirrors it, checked by `weekdays.test.ts`).
pub(crate) const DAY_NAMES: [&str; 7] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
];

/// The weekday name for a `getDay()` number (0 = Sunday).
pub(crate) fn day_name(get_day: u8) -> &'static str {
    DAY_NAMES
        .get((usize::from(get_day) + 6) % 7)
        .copied()
        .unwrap_or("")
}

/// A 24-hour clock time as the tools declare it, `H:MM` or `HH:MM` → (hour, minute).
pub(crate) fn clock_time(s: &str) -> Option<(u32, u32)> {
    agenda::agenda_time_parts(s)
}

/// A calendar date as the tools declare it, `YYYY-MM-DD`, that exists → (year, month,
/// day). 2027-02-29 doesn't.
pub(crate) fn iso_date(s: &str) -> Option<(i64, u32, u32)> {
    let m = js::re(r"^(\d{4})-(\d{2})-(\d{2})$", "").captures(js::trim(s))?;
    let year: i64 = m.get(1)?.as_str().parse().ok()?;
    let month: u32 = m.get(2)?.as_str().parse().ok()?;
    let day: u32 = m.get(3)?.as_str().parse().ok()?;
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let last = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return None,
    };
    (1..=last).contains(&day).then_some((year, month, day))
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_times_are_24_hour() {
        assert_eq!(clock_time("07:05"), Some((7, 5)));
        assert_eq!(clock_time("7:05"), Some((7, 5)));
        assert_eq!(clock_time("23:59"), Some((23, 59)));
        for bad in ["24:00", "7", "7pm", "07:5", "noon", ""] {
            assert_eq!(clock_time(bad), None, "{bad}");
        }
    }

    #[test]
    fn dates_must_exist() {
        assert_eq!(iso_date("2026-12-25"), Some((2026, 12, 25)));
        assert_eq!(iso_date("2028-02-29"), Some((2028, 2, 29)));
        assert_eq!(iso_date("2000-02-29"), Some((2000, 2, 29)));
        for bad in [
            "2027-02-29",
            "2100-02-29",
            "2026-04-31",
            "2026-00-10",
            "2026-1-5",
            "25/12/2026",
        ] {
            assert_eq!(iso_date(bad), None, "{bad}");
        }
    }
}
