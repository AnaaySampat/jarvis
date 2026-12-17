//! Port of the summarising half of `src/brain/toolMetrics.ts` (`toolPerformance`) and
//! of `src/brain/turnTiming.ts` (`timingLine`): where one request's time went,
//! measured on the device. Release builds keep the WebView console out of logcat, so
//! the Tasks sheet shows these instead.
//!
//! `newMetrics` (reads the clock) and `count` (mutates a metrics object in place, on a
//! hot path) stay in TypeScript.

use super::jsval::{number_to_string, Val};
use crate::js;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

/// `Number(value ?? 0)` for a JSON value.
fn to_number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => {
            let t = js::trim(s);
            if t.is_empty() {
                0.0
            } else {
                t.parse().unwrap_or(f64::NAN)
            }
        }
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

/// The counters `toolPerformance` sums, as stored (any JSON value: they come from
/// persisted tasks).
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct MetricsFacts {
    pub instrumentation_version: Value,
    pub choosing_ms: Value,
    pub executing_ms: Value,
    pub verifying_ms: Value,
    pub proposed_calls: Value,
    pub invalid_calls: Value,
    pub duplicates_prevented: Value,
    pub model_requests: Value,
    pub fallbacks: Value,
    pub hedges: Value,
}

/// One task as `toolPerformance` sees it.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
#[serde(rename_all = "camelCase")]
pub struct TaskFacts {
    pub source: Option<String>,
    pub has_work: Value,
    pub status: Option<String>,
    pub metrics: Option<MetricsFacts>,
}

/// Totals over the measured tasks.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Performance {
    pub tasks: usize,
    pub verified: usize,
    pub choosing_ms: f64,
    pub executing_ms: f64,
    pub verifying_ms: f64,
    pub proposed: f64,
    pub invalid: f64,
    pub duplicates: f64,
    pub requests: f64,
    pub fallbacks: f64,
    pub hedges: f64,
}

/// Finished workflow tasks that did work and carry version-2 instrumentation, summed.
pub fn tool_performance(tasks: &[TaskFacts]) -> Performance {
    let measured: Vec<(&TaskFacts, &MetricsFacts)> = tasks
        .iter()
        .filter(|t| {
            t.source.as_deref() == Some("workflow")
                && Val::Json(t.has_work.clone()).truthy()
                && !matches!(t.status.as_deref(), Some("running" | "cancelling"))
        })
        .filter_map(|t| Some((t, t.metrics.as_ref()?)))
        .filter(|(_, m)| m.instrumentation_version.as_f64() == Some(2.0))
        .collect();
    let sum = |pick: fn(&MetricsFacts) -> &Value| -> f64 {
        measured.iter().map(|(_, m)| to_number(pick(m))).sum()
    };
    Performance {
        tasks: measured.len(),
        verified: measured
            .iter()
            .filter(|(t, _)| t.status.as_deref() == Some("succeeded"))
            .count(),
        choosing_ms: sum(|m| &m.choosing_ms),
        executing_ms: sum(|m| &m.executing_ms),
        verifying_ms: sum(|m| &m.verifying_ms),
        proposed: sum(|m| &m.proposed_calls),
        invalid: sum(|m| &m.invalid_calls),
        duplicates: sum(|m| &m.duplicates_prevented),
        requests: sum(|m| &m.model_requests),
        fallbacks: sum(|m| &m.fallbacks),
        hedges: sum(|m| &m.hedges),
    }
}

/// `null` (what JSON makes of `NaN`) reads back as `NaN`.
fn nan_if_null<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> {
    Ok(Option::<f64>::deserialize(d)?.unwrap_or(f64::NAN))
}

/// Timestamps (epoch ms) of one request's stages (`TurnMarks`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnMarks {
    pub text: String,
    /// Voice only: end of speech was detected (after `silenceMs` of quiet).
    #[serde(default)]
    pub heard_at: Option<f64>,
    #[serde(default)]
    pub transcribed_at: Option<f64>,
    #[serde(default)]
    pub silence_ms: Option<f64>,
    #[serde(deserialize_with = "nan_if_null")]
    pub sent_at: f64,
    #[serde(deserialize_with = "nan_if_null")]
    pub answered_at: f64,
    /// Speech was asked to start (absent when muted or typed with no reply).
    #[serde(default)]
    pub speaking_at: Option<f64>,
    /// Said in the listening window after a spoken reply, with no wake word or tap.
    #[serde(default)]
    pub follow_up: bool,
    /// Said over a reply being read, which it cut off (barge-in, earbuds).
    #[serde(default)]
    pub cut_in: bool,
}

/// The `ToolMetrics` counters the timing line shows.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct TimingMetrics {
    pub choosing_ms: Option<f64>,
    pub executing_ms: Option<f64>,
    pub verifying_ms: Option<f64>,
    pub model_requests: Option<f64>,
    pub fallbacks: Option<f64>,
    pub hedges: Option<f64>,
    pub rechecks: Option<f64>,
    pub empty_retries: Option<f64>,
    pub attempts: Option<Vec<String>>,
}

/// JavaScript truthiness of a number that may be absent.
fn truthy(n: Option<f64>) -> bool {
    n.is_some_and(|n| n != 0.0 && !n.is_nan())
}

/// `n.toFixed(1)`: round-half-up on the exact binary value, where Rust's formatter
/// rounds exact ties to even. A tie needs `n * 10` to end in exactly .5, which among
/// doubles means an odd multiple of 0.25.
fn to_fixed1(n: f64) -> String {
    if !n.is_finite() {
        return number_to_string(n);
    }
    let quarters = n * 4.0;
    if n >= 0.0 && quarters.fract() == 0.0 && quarters % 2.0 == 1.0 {
        let tenths = (n * 10.0 + 0.5).floor() as u64;
        return format!("{}.{}", tenths / 10, tenths % 10);
    }
    format!("{n:.1}")
}

/// Milliseconds as seconds with one decimal; never negative (`Math.max(0, ms)`).
fn seconds(ms: f64) -> String {
    let clamped = if ms.is_nan() { ms } else { ms.max(0.0) };
    to_fixed1(clamped / 1000.0)
}

/// `, 2 fallbacks`: a rate-limit trouble count, or nothing when zero.
fn count_note(k: Option<f64>, one: &str, many: &str) -> String {
    match k {
        Some(k) if truthy(Some(k)) => format!(
            ", {} {}",
            number_to_string(k),
            if k == 1.0 { one } else { many }
        ),
        _ => String::new(),
    }
}

/// `"3.9 s — silence 1.4 · speech-to-text 0.5 · model 1.6 (2 calls) · …"` for one request.
pub fn timing_line(m: &TurnMarks, metrics: Option<&TimingMetrics>) -> String {
    let heard = m.heard_at.filter(|h| truthy(Some(*h)));
    let silence = heard.map_or(0.0, |_| m.silence_ms.unwrap_or(0.0));
    let from = heard.map_or(m.sent_at, |h| h - silence);
    let total = m.speaking_at.unwrap_or(m.answered_at) - from;
    let answer = m.answered_at - m.sent_at;
    let value = |pick: fn(&TimingMetrics) -> Option<f64>| metrics.and_then(pick).unwrap_or(0.0);
    let model = value(|t| t.choosing_ms);
    let tools = value(|t| t.executing_ms);
    let review = value(|t| t.verifying_ms);
    let calls = value(|t| t.model_requests);
    // Fallbacks and hedges are rate-limit trouble: the usual reason one action takes 20 s.
    let extra = [
        count_note(metrics.and_then(|t| t.fallbacks), "fallback", "fallbacks"),
        count_note(metrics.and_then(|t| t.hedges), "hedge", "hedges"),
        count_note(metrics.and_then(|t| t.rechecks), "recheck", "rechecks"),
        count_note(
            metrics.and_then(|t| t.empty_retries),
            "empty retry",
            "empty retries",
        ),
    ]
    .concat();
    let mut parts: Vec<String> = Vec::new();
    if let Some(h) = heard {
        if truthy(Some(silence)) {
            parts.push(format!("silence {}", seconds(silence)));
        }
        if let Some(t) = m.transcribed_at.filter(|t| truthy(Some(*t))) {
            parts.push(format!("speech-to-text {}", seconds(t - h)));
        }
    }
    if metrics.is_some() {
        parts.push(format!(
            "model {} ({} call{}{extra})",
            seconds(model),
            number_to_string(calls),
            if calls == 1.0 { "" } else { "s" }
        ));
        if truthy(Some(tools)) {
            parts.push(format!("tools {}", seconds(tools)));
        }
        if truthy(Some(review)) {
            parts.push(format!("review {}", seconds(review)));
        }
    }
    let accounted = if metrics.is_some() {
        model + tools + review
    } else {
        0.0
    };
    parts.push(format!("other {}", seconds(answer - accounted)));
    if let Some(speaking) = m.speaking_at.filter(|s| truthy(Some(*s))) {
        parts.push(format!("voice {}", seconds(speaking - m.answered_at)));
    }
    let said = if js::utf16_len(&m.text) > 32 {
        format!("{}…", js::utf16_slice(&m.text, 0, 31))
    } else {
        m.text.clone()
    };
    let tried = metrics
        .and_then(|t| t.attempts.as_ref())
        .filter(|a| !a.is_empty())
        .map_or_else(String::new, |a| format!(" — tried: {}", a.join("; ")));
    let follow_up = if m.follow_up {
        " (follow-up)"
    } else if m.cut_in {
        " (cut in)"
    } else {
        ""
    };
    format!(
        "“{said}”{follow_up} {} s — {}{tried}",
        seconds(total),
        parts.join(" · ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn marks(v: Value) -> TurnMarks {
        serde_json::from_value(v).unwrap()
    }

    fn metrics(v: Value) -> TimingMetrics {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn a_typed_request_with_no_metrics() {
        let m = marks(json!({"text": "hello", "sentAt": 1000, "answeredAt": 3900}));
        assert_eq!(timing_line(&m, None), "“hello” 2.9 s — other 2.9");
    }

    #[test]
    fn a_follow_up_is_marked() {
        let m = marks(
            json!({"text": "and tomorrow?", "sentAt": 1000, "answeredAt": 2000, "followUp": true}),
        );
        assert_eq!(
            timing_line(&m, None),
            "“and tomorrow?” (follow-up) 1.0 s — other 1.0"
        );
    }

    #[test]
    fn a_request_that_cut_a_reply_off_is_marked() {
        let m = marks(json!({"text": "stop", "sentAt": 1000, "answeredAt": 2000, "cutIn": true}));
        assert_eq!(timing_line(&m, None), "“stop” (cut in) 1.0 s — other 1.0");
    }

    #[test]
    fn a_spoken_request_shows_every_stage() {
        let m = marks(json!({
            "text": "turn the lights off please, right now and quickly",
            "heardAt": 5000, "silenceMs": 1400, "transcribedAt": 5500,
            "sentAt": 5600, "answeredAt": 9000, "speakingAt": 9300
        }));
        let t = metrics(json!({
            "choosing_ms": 1600, "executing_ms": 800, "verifying_ms": 400,
            "model_requests": 2, "fallbacks": 1, "empty_retries": 2,
            "attempts": ["a ok", "b 429"]
        }));
        assert_eq!(
            timing_line(&m, Some(&t)),
            "“turn the lights off please, rig…” 5.7 s — silence 1.4 · speech-to-text 0.5 · \
             model 1.6 (2 calls, 1 fallback, 2 empty retries) · tools 0.8 · review 0.4 · \
             other 0.6 · voice 0.3 — tried: a ok; b 429"
        );
    }

    #[test]
    fn one_call_is_singular_and_zero_stages_are_skipped() {
        let m = marks(json!({"text": "x", "sentAt": 0, "answeredAt": 1000}));
        let t = metrics(json!({"model_requests": 1, "choosing_ms": 1000}));
        assert_eq!(
            timing_line(&m, Some(&t)),
            "“x” 1.0 s — model 1.0 (1 call) · other 0.0"
        );
    }

    #[test]
    fn to_fixed_rounds_ties_up_like_javascript() {
        assert_eq!(to_fixed1(0.25), "0.3");
        assert_eq!(to_fixed1(0.75), "0.8");
        assert_eq!(to_fixed1(2.25), "2.3");
        assert_eq!(to_fixed1(0.05), "0.1");
        assert_eq!(to_fixed1(0.0), "0.0");
        assert_eq!(to_fixed1(12.0), "12.0");
        assert_eq!(seconds(-5.0), "0.0");
    }

    #[test]
    fn performance_sums_only_finished_measured_workflow_tasks() {
        let tasks: Vec<TaskFacts> = serde_json::from_value(json!([
            {"source": "workflow", "hasWork": true, "status": "succeeded",
             "metrics": {"instrumentation_version": 2, "choosing_ms": 100, "model_requests": 2, "hedges": "1"}},
            {"source": "workflow", "hasWork": true, "status": "failed",
             "metrics": {"instrumentation_version": 2, "choosing_ms": 50, "invalid_calls": 3}},
            {"source": "workflow", "hasWork": true, "status": "running",
             "metrics": {"instrumentation_version": 2, "choosing_ms": 999}},
            {"source": "chat", "hasWork": true, "status": "succeeded",
             "metrics": {"instrumentation_version": 2, "choosing_ms": 999}},
            {"source": "workflow", "hasWork": false, "status": "succeeded",
             "metrics": {"instrumentation_version": 2, "choosing_ms": 999}},
            {"source": "workflow", "hasWork": true, "status": "succeeded",
             "metrics": {"choosing_ms": 999}},
            {"source": "workflow", "hasWork": true, "status": "succeeded"}
        ]))
        .unwrap();
        let p = tool_performance(&tasks);
        assert_eq!((p.tasks, p.verified), (2, 1));
        assert_eq!(p.choosing_ms, 150.0);
        assert_eq!((p.requests, p.invalid, p.hedges), (2.0, 3.0, 1.0));
        assert_eq!(tool_performance(&[]), Performance::default());
    }
}
