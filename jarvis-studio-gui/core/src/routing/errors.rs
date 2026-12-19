//! Provider-error classification for the route ladder.
//! Port of `src/brain/errorClass.ts` (`quota.test.ts` and `modelRemap.test.ts` run
//! against it).
//!
//! Trimmed from the freellmapi gateway's `lib/error-classify.ts` to the classes
//! Groq / Gemini / Vertex actually emit. The distinctions matter because they lead
//! to different recovery:
//!
//! * a real 429 means the QUOTA is spent → escalating bench, rotate keys
//! * a timeout or 5xx means the provider is BUSY → short bench, never escalate
//! * a 401/403/404, or Google's 400 for a bad key, won't fix itself in a cooldown → park
//!   it for the day
//!
//! Collapsing these (which is what a `/429|rate.?limit|.../.test(msg)` catch-all
//! does) escalates a slow answer into a day-long quarantine, and re-tries a dead
//! key every ninety seconds forever.
//!
//! An error is an `Error` object in TypeScript; it arrives here as [`ErrorFacts`].

use super::quota::header_number;
use super::wire::{self, JsNum};
use crate::js;
use serde::{Deserialize, Serialize};

/// What the classifiers read from a thrown value (`errorClass.ts` `factsOf`).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ErrorFacts {
    /// `ProviderError.status`: the HTTP status, 0 when the request never reached a
    /// server. Always 0 for any other error.
    pub status: JsNum,
    /// `String(err?.message ?? err)`.
    pub message: String,
    /// `ProviderError.detail`, the raw (truncated) response body — where providers
    /// state their real limits. `None` for any other error.
    pub detail: Option<String>,
    /// `err.name` when it is a string (`"AbortError"` for a cancelled request).
    pub name: Option<String>,
}

impl ErrorFacts {
    /// The lower-cased text the message checks read: message and body for a
    /// `ProviderError`, the message alone otherwise.
    fn text(&self) -> String {
        match &self.detail {
            Some(detail) => format!("{} {}", self.message, detail).to_lowercase(),
            None => self.message.to_lowercase(),
        }
    }

    fn status(&self) -> f64 {
        self.status.0
    }
}

/// The quota window a rate-limit failure names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Window {
    Minute,
    Day,
}

/// A genuine provider QUOTA signal. Deliberately much narrower than
/// [`is_retryable`]: timeouts, 5xx and transport failures are all worth retrying
/// elsewhere but say nothing about quota, and only a real quota signal may feed the
/// escalating bench ladder.
///
/// 413 counts: Groq answers an over-budget request with "Request too large ... on
/// tokens per minute (TPM): Limit 30000", which is a ceiling, not a bad request.
pub fn is_rate_limit_signal(err: &ErrorFacts) -> bool {
    let status = err.status();
    if status != 0.0 {
        return status == 429.0 || status == 413.0;
    }
    let msg = err.text();
    [
        "429",
        "rate limit",
        "too many requests",
        "quota",
        "resource_exhausted",
    ]
    .iter()
    .any(|needle| msg.contains(needle))
}

/// Which quota WINDOW a rate-limit failure belongs to, or `None` when the body
/// doesn't say. A per-minute ceiling clears in seconds; a daily one doesn't.
///
/// Treating both alike is what made the free tier feel broken: Groq's tokens-per-
/// minute 429s (which reset in ~8s) went onto the 2m → 10m → 1h → day ladder, so one
/// burst of operator steps parked every route for minutes and the next few parked
/// them for hours (2026-09-23). Reads Groq's "on tokens per minute (TPM)" / "per day"
/// wording and Gemini's quotaId ("…PerMinutePerProject…" / "…PerDay…").
pub fn limit_window(err: &ErrorFacts) -> Option<Window> {
    let msg = err.text();
    if js::test(DAY_LIMIT, "", &msg) {
        return Some(Window::Day);
    }
    if js::test(MINUTE_LIMIT, "", &msg) {
        return Some(Window::Minute);
    }
    None
}

// The provider wording these read is mirrored, pattern for pattern, by the native
// operator's `RoutePacer.kt` (it runs while the WebView may be paused, so it can't ask
// the core). `src/brain/providerLimits.test.ts` fails when the two copies differ.

/// A per-day limit in a provider's 429 (lowercased text).
pub(crate) const DAY_LIMIT: &str = r"per\s*day|perday|\b(?:rpd|tpd)\b";
/// A per-minute limit. OpenRouter's ":free" pool ("temporarily rate-limited upstream.
/// Please retry shortly") is the shared pool, not the user's quota: it climbed to
/// hour-long benches when it wasn't read as one.
pub(crate) const MINUTE_LIMIT: &str =
    r"per\s*min(?:ute)?|perminute|\b(?:rpm|tpm)\b|rate-limited upstream";
/// Gemini's `"retryDelay": "42s"` field.
pub(crate) const RETRY_DELAY: &str = r#""retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s""#;
/// Groq: "Please try again in 7.66s." / "in 2m59.56s"; Gemini: "Please retry in 7.6s."
pub(crate) const RETRY_PROSE: &str =
    r"(?:try again|retry) in ((?:\d+(?:\.\d+)?\s*(?:ms|s|m|h)\s*)+)";

/// Google's 400 for a key that is wrong or has expired, read from the error's own message
/// or reason (lowercased text). Anchored to those fields: a 400 can also quote the model's
/// reply (Groq's `failed_generation`), and that reply may be about API keys.
const BAD_KEY_BODY: &str = r#"^\s*api key (?:not valid|expired)|"message"\s*:\s*"api key (?:not valid|expired)|"reason"\s*:\s*"api_key_invalid""#;

/// The provider refused the key itself: 401 or 403, or the 400 Gemini answers instead
/// (`API_KEY_INVALID`: "API key not valid" / "API key expired. Please renew the API key.").
pub fn is_key_rejected(err: &ErrorFacts) -> bool {
    let status = err.status();
    [401.0, 403.0].contains(&status)
        || (status == 400.0
            && js::test(
                BAD_KEY_BODY,
                "",
                &err.detail.as_deref().unwrap_or_default().to_lowercase(),
            ))
}

/// Won't recover within any sane cooldown: a rejected key, or a model this tier
/// can't reach. Park it for the day and move on — saving keys in Settings clears
/// the bench, which is the one action that actually fixes these.
pub fn is_fatal_for_route(err: &ErrorFacts) -> bool {
    is_key_rejected(err) || is_model_gone(err)
}

/// MODEL-level, not key-level: every key on this provider fails a missing model
/// identically, so the ladder skips its sibling keys instead of burning an attempt
/// per key on a route that cannot work.
pub fn is_model_gone(err: &ErrorFacts) -> bool {
    // 410: NVIDIA answers a model the key can no longer call with Gone, not Not Found.
    [404.0, 410.0].contains(&err.status())
}

/// The replacement model Google names in its own retirement 404, or `None`.
///
/// Google retires model ids on a schedule and answers a retired one with, verbatim:
/// "This model models/gemini-2.0-flash is no longer available.
///  Please update your code to use models/gemini-3.6-flash"
///
/// That has now bitten this project three times — a pinned id silently dies, every
/// request falls to the other provider, and the first visible symptom is the
/// fallback provider's rate limit. The error carries the fix, so read it instead of
/// waiting for a human to notice and re-pin a constant that will rot the same way.
pub fn retired_model_replacement(err: &ErrorFacts) -> Option<String> {
    if err.status() != 404.0 {
        return None;
    }
    // The text is lower-cased, so the TypeScript's `i` flag changes nothing and is
    // left off (see `wire::captures_ascii_ci` for why it isn't free here).
    let text = err.text();
    let found = js::re(
        r"no longer available[\s\S]*?use\s+models\/([a-z0-9.-]+)",
        "",
    )
    .captures(&text)?;
    let raw = found.get(1)?.as_str();
    let id = js::re(r"[.,)]+$", "").replace(raw, "");
    (!id.is_empty() && js::test(r"^(gemini|gemma)", "", &id)).then(|| id.into_owned())
}

/// Worth trying another route at all. False for a client abort — the user
/// cancelled, so failing over would be answering a question nobody asked.
pub fn is_retryable(err: &ErrorFacts) -> bool {
    if is_abort(err) {
        return false;
    }
    if is_key_rejected(err) {
        return true;
    }
    let status = err.status();
    if status != 0.0 {
        return [408.0, 409.0, 413.0, 422.0, 429.0, 404.0, 410.0].contains(&status)
            || status >= 500.0;
    }
    let msg = err.text();
    [
        "rate limit",
        "quota",
        "resource_exhausted",
        "timeout",
        "network",
        "failed to fetch",
        "fetch failed",
        "load failed",
        "connection",
        "unavailable",
        "native http",
        "cors",
        "not found",
    ]
    .iter()
    .any(|needle| msg.contains(needle))
}

/// The caller hung up (AbortSignal). Never a provider's fault, never benched.
/// Reads the message alone, not a `ProviderError`'s body.
pub fn is_abort(err: &ErrorFacts) -> bool {
    if err.name.as_deref() == Some("AbortError") {
        return true;
    }
    let msg = err.message.to_lowercase();
    msg.contains("aborted") || msg.contains("abortsignal")
}

/// Retry-After as ms. Providers send either a seconds count or, in Google's error
/// bodies, a `"retryDelay": "42s"` field — check both rather than trust one.
///
/// `retry_after` is the `retry-after` header when present and non-empty.
pub fn retry_after_ms_from(retry_after: Option<&str>, body: Option<&str>) -> Option<f64> {
    if let Some(raw) = retry_after.filter(|raw| !raw.is_empty()) {
        let seconds = wire::string_to_number(raw);
        if seconds.is_finite() {
            return Some(seconds * 1000.0);
        }
    }
    let body = body.filter(|body| !body.is_empty())?;
    if let Some(found) = js::re(RETRY_DELAY, "").captures(body) {
        return Some(wire::string_to_number(found.get(1)?.as_str()) * 1000.0);
    }
    let prose = wire::captures_ascii_ci(RETRY_PROSE, body)?;
    let wait = prose.get(1).copied().flatten()?;
    header_number(Some(js::trim(wait))).map(|seconds| seconds * 1000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(status: f64, message: &str, detail: Option<&str>) -> ErrorFacts {
        ErrorFacts {
            status: JsNum(status),
            message: message.into(),
            detail: Some(detail.unwrap_or(message).into()),
            name: Some("ProviderError".into()),
        }
    }

    fn plain(message: &str) -> ErrorFacts {
        ErrorFacts {
            message: message.into(),
            name: Some("Error".into()),
            ..ErrorFacts::default()
        }
    }

    #[test]
    fn separates_a_real_quota_signal_from_mere_retryability() {
        assert!(is_rate_limit_signal(&provider(429.0, "groq 429", None)));
        assert!(is_rate_limit_signal(&provider(413.0, "groq 413", None)));
        assert!(!is_rate_limit_signal(&provider(503.0, "groq 503", None)));
        assert!(!is_rate_limit_signal(&plain("network timeout")));
        assert!(is_retryable(&provider(503.0, "groq 503", None)));
        assert!(is_retryable(&plain("Failed to fetch")));
    }

    #[test]
    fn marks_a_rejected_key_or_missing_model_as_fatal() {
        assert!(is_fatal_for_route(&provider(401.0, "401", None)));
        assert!(is_fatal_for_route(&provider(404.0, "404", None)));
        assert!(!is_fatal_for_route(&provider(429.0, "429", None)));
        assert!(is_model_gone(&provider(410.0, "gone", None)));
    }

    #[test]
    fn reads_googles_400_for_a_bad_key_as_a_rejected_key() {
        for body in [
            r#"{"error": {"code": 400, "message": "API key expired. Please renew the API key.", "status": "INVALID_ARGUMENT"}}"#,
            r#"{"error": {"message": "API key not valid. Please pass a valid API key."}}"#,
            r#"{"error": {"message": "Bad key", "details": [{"reason": "API_KEY_INVALID"}]}}"#,
            "API key not valid. Please pass a valid API key.",
        ] {
            let err = provider(400.0, "Gemini 400", Some(body));
            assert!(is_key_rejected(&err), "{body}");
            assert!(is_fatal_for_route(&err) && is_retryable(&err), "{body}");
            assert!(!is_model_gone(&err) && !is_rate_limit_signal(&err));
            assert!(!is_key_rejected(&provider(500.0, "x", Some(body))));
        }
        assert!(is_key_rejected(&provider(401.0, "groq 401", None)));
        assert!(is_key_rejected(&provider(403.0, "groq 403", None)));
        // Any other 400 stays what it was: that model's reply or request, not the key. The
        // last one quotes a reply about keys.
        for body in [
            "Gemini returned no answer",
            r#"{"error": {"message": "Request contains an invalid argument."}}"#,
            r#"{"error":{"code":"tool_use_failed","failed_generation":"API key expired. {\"message\": \"API key not valid\", \"reason\": \"API_KEY_INVALID\"}"}}"#,
        ] {
            let err = provider(400.0, "400", Some(body));
            assert!(!is_key_rejected(&err), "{body}");
            assert!(!is_fatal_for_route(&err) && !is_retryable(&err), "{body}");
        }
    }

    #[test]
    fn tells_a_per_minute_limit_from_a_daily_one() {
        let tpm = provider(
            429.0,
            "groq 429",
            Some("… on tokens per minute (TPM): Limit 8000"),
        );
        let rpd = provider(
            429.0,
            "groq 429",
            Some("… on requests per day (RPD): Limit 1000"),
        );
        let gemini_day = provider(
            429.0,
            "gemini 429",
            Some(r#"{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}"#),
        );
        let upstream = provider(429.0, "x", Some("temporarily rate-limited upstream"));
        assert_eq!(limit_window(&tpm), Some(Window::Minute));
        assert_eq!(limit_window(&rpd), Some(Window::Day));
        assert_eq!(limit_window(&gemini_day), Some(Window::Day));
        assert_eq!(limit_window(&upstream), Some(Window::Minute));
        assert_eq!(
            limit_window(&provider(429.0, "gemini 429", Some("quota exceeded"))),
            None
        );
    }

    #[test]
    fn reads_the_replacement_from_a_retirement_404() {
        let body = r#"{"error":{"message":"This model models/gemini-2.0-flash is no longer available. Please update your code to use models/gemini-3.6-flash."}}"#;
        let retired = provider(404.0, "Gemini failed", Some(body));
        assert_eq!(
            retired_model_replacement(&retired).as_deref(),
            Some("gemini-3.6-flash")
        );
        assert_eq!(
            retired_model_replacement(&provider(429.0, "x", Some(body))),
            None
        );
        let evil = provider(
            404.0,
            "x",
            Some("is no longer available. Please update your code to use models/evil-thing"),
        );
        assert_eq!(retired_model_replacement(&evil), None);
    }

    #[test]
    fn reads_the_wait_from_header_or_body() {
        assert_eq!(retry_after_ms_from(Some("7"), None), Some(7000.0));
        assert_eq!(retry_after_ms_from(Some(" 0 "), None), Some(0.0));
        assert_eq!(
            retry_after_ms_from(None, Some(r#""retryDelay": "7s""#)),
            Some(7000.0)
        );
        let close = |got: Option<f64>, want: f64| got.is_some_and(|g| (g - want).abs() < 1e-6);
        assert!(close(
            retry_after_ms_from(None, Some("Please try again in 6.3s.")),
            6300.0
        ));
        assert!(close(
            retry_after_ms_from(None, Some("try again in 2m59.56s.")),
            179_560.0
        ));
        assert!(close(
            retry_after_ms_from(None, Some("Please RETRY in 7.6s.")),
            7600.0
        ));
        // The unit is read case-sensitively, as headerNumber does.
        assert_eq!(retry_after_ms_from(None, Some("retry in 7.6S")), None);
        assert_eq!(retry_after_ms_from(None, Some("no hint here")), None);
    }

    #[test]
    fn never_fails_over_on_a_user_abort() {
        let mut abort = plain("The operation was aborted");
        abort.name = Some("AbortError".into());
        assert!(is_abort(&abort) && !is_retryable(&abort));
        assert!(is_abort(&plain("signal is aborted without reason")));
        // A ProviderError's body is not read for an abort.
        assert!(!is_abort(&provider(0.0, "x", Some("aborted"))));
    }
}
