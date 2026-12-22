//! Free-tier quota memory: what just failed, and when it comes back.
//! Port of `src/brain/quota.ts` (`quota.test.ts` and `ask.test.ts` run against it).
//!
//! Mirrors the desktop app's `llm/quota.py` (`aura/jarvis-studio-backend`) — same
//! ladder, same header parsing, same wording — so the two apps behave identically
//! on the same free-tier key. Keep them in sync when either changes.
//!
//! Before this, `loop.ts` answered a 429 with one 3.5s sleep and a retry on the
//! SAME model and the SAME key, then a single cross-provider hop. Nothing was
//! remembered, so the next turn walked straight back into the same dead route.
//!
//! Three ideas, ported from the freellmapi gateway:
//! 1. Groq reports remaining quota on EVERY response via x-ratelimit-* headers, so
//!    we can know a route is spent BEFORE wasting a call on it. (Gemini publishes
//!    none — its ceilings are learned from failures instead.)
//! 2. A failed route is benched on an escalating ladder — 2m, 10m, 1h, a day — so a
//!    genuinely spent daily quota stops eating a fallback slot every turn. A success
//!    clears the ladder.
//! 3. Providers state their real limit in the error body ("Limit 30000"), so we can
//!    learn it rather than rediscover it.
//!
//! State is keyed on a route (provider, model, key index). It lives in a
//! [`QuotaBook`] the TypeScript shell holds and persists (a 24h bench the app forgets
//! on relaunch is not a bench); every operation here takes the book and `now` and
//! returns the changed book.

use super::errors::Window;
use super::wire::{self, JsNum, Json, Table};
use crate::js;
use serde::{Deserialize, Serialize};

pub const MINUTE: f64 = 60_000.0;
pub const HOUR: f64 = 60.0 * MINUTE;
pub const DAY: f64 = 24.0 * HOUR;

/// Field separator for the composite route key. A control character, because model
/// ids legitimately contain '/', ':' and '.' — any of those would split a key like
/// 'openai/gpt-oss-120b' in the wrong place on the way back in.
const SEP: char = '\u{1f}';

/// Escalate per route over a rolling 24h window so a spent daily quota quarantines
/// for the rest of the day rather than looping through a 2-minute bench 20 times.
const LADDER: [f64; 4] = [2.0 * MINUTE, 10.0 * MINUTE, HOUR, DAY];

/// A failure carrying NO quota information (timeout, 5xx, transport) gets this
/// fixed short bench and never advances the ladder — otherwise two slow answers
/// would escalate a healthy route to a day-long quarantine for being slow. Short,
/// because the common case is Gemini's 503 "high demand", which passes in seconds.
const TRANSIENT: f64 = 20_000.0;
/// ...but a route that KEEPS timing out is not "briefly busy": on 2026-09-25 a Gemma
/// route timed out at 30s, was back in 20s, and would cost the next turn another 30s.
/// Repeats within [`SLOW_WINDOW`] climb this short ladder instead. Capped at 10
/// minutes, never the day ladder, and any success resets it ([`QuotaBook::on_success`]).
const TRANSIENT_LADDER: [f64; 3] = [TRANSIENT, 2.0 * MINUTE, 10.0 * MINUTE];
const SLOW_WINDOW: f64 = 30.0 * MINUTE;

/// A PER-MINUTE ceiling (TPM/RPM) clears within its minute. Bench for exactly what
/// the provider asked, clamped to this range, and never climb the day ladder for it.
const MINUTE_WINDOW_DEFAULT: f64 = 20_000.0;
const MINUTE_WINDOW_MIN: f64 = 2_000.0;
const MINUTE_WINDOW_MAX: f64 = 65_000.0;

/// One concrete way to answer a turn.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub provider: String,
    pub model: String,
    /// Position in the provider's key list.
    pub key_index: JsNum,
}

/// `routeKey`: the composite key a route's state is stored under.
pub fn route_key(r: &Route) -> String {
    format!(
        "{}{SEP}{}{SEP}{}",
        r.provider,
        r.model,
        wire::number_to_string(r.key_index.0)
    )
}

/// Learned limits are per model, not per key: "provider␟model".
fn model_key(r: &Route) -> String {
    format!("{}{SEP}{}", r.provider, r.model)
}

/// A stored key is a route key: three fields, the last an integer (`Number()`
/// semantics, so an empty index reads as 0, as it always has).
fn is_route_key(s: &str) -> bool {
    let parts: Vec<&str> = s.split(SEP).collect();
    let [_, _, index] = parts.as_slice() else {
        return false;
    };
    let n = wire::string_to_number(index);
    n.is_finite() && n.trunc() == n
}

/// What a provider's headers last said about a route.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    /// The tightest of remaining requests / tokens.
    pub remaining: JsNum,
    /// When that axis resets (epoch ms).
    pub reset_at: JsNum,
    /// Tokens left in the per-minute token window (Groq `x-ratelimit-remaining-tokens`),
    /// kept apart from `remaining`: requests and tokens are different units, so the
    /// tightest of the two is nearly always the request count (a day's ~1,000 against a
    /// minute's thousands of tokens) and says nothing about whether a prompt fits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<JsNum>,
    /// When that token window resets (epoch ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens_reset_at: Option<JsNum>,
}

/// Characters per token for [`tokens_needed`]: the usual rough figure for English and JSON.
const CHARS_PER_TOKEN: f64 = 4.0;
/// Room [`tokens_needed`] leaves for the reply, which a token window counts too.
const REPLY_TOKENS: f64 = 512.0;

/// Roughly how many tokens a chat call of `prompt_chars` takes from a per-minute token
/// window: its prompt, at about four characters a token, and room for the reply. It only
/// orders routes ([`QuotaBook::tokens_first`]), never rules one out, so a rough figure
/// costs little when it is off.
pub fn tokens_needed(prompt_chars: f64) -> f64 {
    (wire::max(0.0, prompt_chars) / CHARS_PER_TOKEN).ceil() + REPLY_TOKENS
}

/// The quota-relevant headers of one response, as strings (`Headers.get`).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ResponseHeaders {
    pub remaining_requests: Option<String>,
    pub reset_requests: Option<String>,
    pub remaining_tokens: Option<String>,
    pub reset_tokens: Option<String>,
    pub retry_after: Option<String>,
}

/// How to bench a failed route (`quota.ts` `BenchOpts`).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BenchOpts {
    /// The provider's own requested wait, in ms. Honoured as a FLOOR.
    pub retry_after_ms: Option<JsNum>,
    /// False for failures carrying no quota information (timeout, 5xx, transport).
    /// Those get the short fixed bench and never advance the ladder. Default true.
    pub quota_signal: Option<bool>,
    /// Force a specific bench, for failures the ladder's reasoning doesn't fit
    /// (a rejected key, a model that no longer exists).
    pub duration_ms: Option<JsNum>,
    /// The quota window the provider named (`errors::limit_window`). "minute" gets a
    /// seconds-long bench off the provider's own wait and never advances the ladder.
    pub window: Option<Window>,
}

/// A ceiling a provider stated in an error body.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Limit {
    /// `tpd`, `tpm`, `rpd` or `rpm`.
    pub kind: String,
    pub limit: f64,
}

/// One benched route in a [`Snapshot`].
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Benched {
    pub route: String,
    pub seconds_left: JsNum,
}

/// What [`QuotaBook::usable`] decides for one route.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Gate {
    usable: bool,
    /// The bench has expired: forget it.
    forget_bench: bool,
    /// The header reading's window has reset: forget it.
    forget_reading: bool,
}

/// [`QuotaBook::usable`] at one instant for every route the book mentions. Routes in
/// neither list are usable and `usable` would change nothing for them.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct UsableView {
    /// Route keys `usable` answers false for, changing nothing.
    pub blocked: Vec<String>,
    /// Route keys whose `usable` call would also forget an expired entry: ask
    /// `usable` itself for these, so the book changes as it always has.
    pub tidy: Vec<String>,
}

/// Diagnostics for Settings / logs. Maps travel as `[key, value]` pairs (the shell
/// turns them into objects) so their order survives the bridge.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Snapshot {
    pub benched: Vec<Benched>,
    pub remaining: Vec<(String, JsNum)>,
    pub learned: Table<Table<f64>>,
}

/// Everything the quota memory knows. Insertion order matters (it is the stored
/// record's key order and breaks ties between equal benches), so maps are [`Table`]s.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct QuotaBook {
    /// Route key → bench expiry (epoch ms).
    pub cooldowns: Table<JsNum>,
    /// Route key → recent quota-bench timestamps: the escalating ladder's memory.
    pub hits: Table<Vec<f64>>,
    /// Route key → recent transient failures. Memory only: never persisted.
    pub slow: Table<Vec<f64>>,
    /// Route key → the provider's last word on remaining quota. Memory only: it
    /// describes a minute-scale window that is stale by the next launch, and a stale
    /// "remaining: 0" would strand a perfectly healthy route.
    pub headers: Table<Reading>,
    /// "provider␟model" → learned ceilings by axis.
    pub learned: Table<Table<f64>>,
}

impl QuotaBook {
    // ── Between calls ───────────────────────────────────────────────────────

    /// The book as the opaque text the shell holds between calls.
    ///
    /// Text, not a JSON object, because it crosses the bridge on every `usable()`
    /// (a few times per route per turn): a string argument is decoded once, straight
    /// into this struct, where an object would be built into a `serde_json::Value`
    /// tree first — measured 3-4x slower on a 40-route book.
    pub fn encode(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }

    /// Read [`QuotaBook::encode`]'s text back. Empty text is the empty book, and so
    /// is text that doesn't decode (a bug: it only ever comes from `encode`), so the
    /// ladder degrades to "no memory" instead of failing every turn.
    pub fn decode(text: &str) -> QuotaBook {
        if text.is_empty() {
            return QuotaBook::default();
        }
        serde_json::from_str(text).unwrap_or_else(|err| {
            debug_assert!(false, "undecodable quota book: {err}");
            QuotaBook::default()
        })
    }

    // ── Persistence ─────────────────────────────────────────────────────────

    /// Restore the book from the stored `jarvis.quota.v1` record.
    ///
    /// Re-validates everything rather than trusting the shape: this is
    /// user-writable storage, and a malformed record must degrade to "no memory",
    /// never to a crash on the first turn after an upgrade. Expired benches and
    /// ladder steps older than a day are dropped.
    pub fn load(raw: Option<&str>, now: f64) -> QuotaBook {
        let mut book = QuotaBook::default();
        let Some(Ok(data)) = raw
            .filter(|raw| !raw.is_empty())
            .map(serde_json::from_str::<Json>)
        else {
            return book;
        };
        let section = |name: &str| -> Vec<(String, &Json)> {
            data.field(name)
                .filter(|v| v.is_object_like())
                .map(Json::entries)
                .unwrap_or_default()
        };
        for (key, expiry) in section("cooldowns") {
            match expiry.as_number() {
                Some(expiry) if is_route_key(&key) && expiry > now => {
                    book.cooldowns.set(key, JsNum(expiry));
                }
                _ => {}
            }
        }
        for (key, stamps) in section("hits") {
            let Json::Array(stamps) = stamps else {
                continue;
            };
            if !is_route_key(&key) {
                continue;
            }
            let recent: Vec<f64> = stamps
                .iter()
                .filter_map(Json::as_number)
                .filter(|t| *t > now - DAY)
                .collect();
            if !recent.is_empty() {
                book.hits.set(key, recent);
            }
        }
        // Stricter than the TypeScript was: a slot must be an object, and only its
        // numeric entries are kept (it kept any object or array verbatim).
        for (key, limits) in section("learned") {
            if let Json::Object(_) = limits {
                let slot: Table<f64> = limits
                    .entries()
                    .into_iter()
                    .filter_map(|(kind, n)| Some((kind, n.as_number()?)))
                    .collect();
                book.learned.set(key, slot);
            }
        }
        book
    }

    /// The record to store, exactly as `JSON.stringify` writes it (devices hold this
    /// format): live benches, ladder steps from the last day, learned limits. Header
    /// readings and transient failures are deliberately NOT persisted.
    pub fn persisted(&self, now: f64) -> String {
        let mut out = String::from("{\"cooldowns\":");
        write_object(
            &mut out,
            self.cooldowns.iter().filter(|(_, e)| e.0 > now),
            |out, e| write_number(out, e.0),
        );
        out.push_str(",\"hits\":");
        write_object(&mut out, self.hits.iter(), |out, stamps| {
            out.push('[');
            for (i, t) in stamps.iter().filter(|t| **t > now - DAY).enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_number(out, *t);
            }
            out.push(']');
        });
        out.push_str(",\"learned\":");
        write_object(&mut out, self.learned.iter(), |out, slot| {
            write_object(out, slot.iter(), |out, n| write_number(out, *n));
        });
        out.push('}');
        out
    }

    // ── Provider headers ────────────────────────────────────────────────────

    /// Record what the provider just said about this route's remaining quota.
    /// Answers true when that must be saved (a 429 that named its wait).
    ///
    /// Called on EVERY response, 200 included — a 200 reporting 0 remaining is the
    /// whole point: the next turn skips this route instead of spending a 429 to
    /// discover it. Providers that publish nothing are a silent no-op.
    pub fn note_response(
        &mut self,
        route: &Route,
        status: f64,
        headers: &ResponseHeaders,
        now: f64,
    ) -> bool {
        let key = route_key(route);
        let mut remaining: Option<f64> = None;
        let mut reset = 0.0;
        let axes = [
            (&headers.remaining_requests, &headers.reset_requests),
            (&headers.remaining_tokens, &headers.reset_tokens),
        ];
        for (left, resets) in axes {
            let Some(left) = header_number(left.as_deref()) else {
                continue;
            };
            // Keep the TIGHTEST axis: whichever of requests/tokens runs out first is
            // the one that will actually 429 us.
            if remaining.is_none_or(|r| left < r) {
                remaining = Some(left);
                reset = header_number(resets.as_deref()).unwrap_or(0.0);
            }
        }
        if let Some(remaining) = remaining {
            let tokens = header_number(headers.remaining_tokens.as_deref());
            let tokens_reset = header_number(headers.reset_tokens.as_deref()).unwrap_or(0.0);
            let reading = Reading {
                remaining: JsNum(remaining),
                reset_at: JsNum(now + reset * 1000.0),
                tokens: tokens.map(JsNum),
                tokens_reset_at: tokens.map(|_| JsNum(now + tokens_reset * 1000.0)),
            };
            self.headers.set(key.clone(), reading);
        }
        let retry_after = header_number(headers.retry_after.as_deref());
        match retry_after.map(JsNum) {
            Some(wait) if status == 429.0 && wait.truthy() => {
                let reading = Reading {
                    remaining: JsNum(0.0),
                    reset_at: JsNum(now + wait.0 * 1000.0),
                    tokens: None,
                    tokens_reset_at: None,
                };
                self.headers.set(key, reading);
                true
            }
            _ => false,
        }
    }

    // ── Learned limits ──────────────────────────────────────────────────────

    /// Record a stated ceiling, but only when it makes us MORE conservative:
    /// hitting a limit proves our previous belief was too high, never too low.
    /// Answers the ceiling when it was recorded.
    pub fn learn_limit(&mut self, route: &Route, message: Option<&str>) -> Option<Limit> {
        let parsed = parse_limit(message)?;
        let key = model_key(route);
        let mut slot = self.learned.get(&key).cloned().unwrap_or_default();
        if slot
            .get(&parsed.kind)
            .is_some_and(|known| *known <= parsed.limit)
        {
            return None;
        }
        slot.set(parsed.kind.clone(), parsed.limit);
        self.learned.set(key, slot);
        Some(parsed)
    }

    /// The ceilings learned for this route's model.
    pub fn learned_limits(&self, route: &Route) -> Table<f64> {
        self.learned
            .get(&model_key(route))
            .cloned()
            .unwrap_or_default()
    }

    // ── Benching ────────────────────────────────────────────────────────────

    /// Take a route out of rotation. Answers the bench length in ms.
    pub fn bench(&mut self, route: &Route, opts: &BenchOpts, now: f64) -> f64 {
        let key = route_key(route);
        let quota_signal = opts.quota_signal.unwrap_or(true);

        if opts.duration_ms.is_none() && quota_signal && opts.window == Some(Window::Minute) {
            let wanted = opts.retry_after_ms.map_or(MINUTE_WINDOW_DEFAULT, |n| n.0);
            let duration = wire::min(MINUTE_WINDOW_MAX, wire::max(MINUTE_WINDOW_MIN, wanted));
            self.hold(key, now, duration);
            return duration;
        }
        let mut duration = match opts.duration_ms {
            Some(forced) => forced.0,
            None if !quota_signal => {
                climb(&mut self.slow, &key, now, SLOW_WINDOW, &TRANSIENT_LADDER)
            }
            None => climb(&mut self.hits, &key, now, DAY, &LADDER),
        };
        // Never bench shorter than our own reasoning, but do extend when the provider
        // explicitly asks for longer than we would have. Capped at a day.
        if let Some(wait) = opts.retry_after_ms {
            if wait.truthy() && wait.0 > duration {
                duration = wire::min(wait.0, DAY);
            }
        }
        self.hold(key, now, duration);
        duration
    }

    fn hold(&mut self, key: String, now: f64, duration: f64) {
        self.headers.remove(&key);
        self.cooldowns.set(key, JsNum(now + duration));
    }

    /// A served request proves the route is alive: drop its bench and reset the
    /// ladder, so the next failure starts at 2 minutes rather than inheriting steps.
    /// Answers true when that must be saved.
    pub fn on_success(&mut self, route: &Route) -> bool {
        let key = route_key(route);
        let had = self.cooldowns.remove(&key).is_some();
        let had_hits = self.hits.remove(&key).is_some();
        self.slow.remove(&key);
        // Header observations deliberately survive: note_response runs just before
        // this on every 200, and a success reporting 0 tokens remaining is exactly
        // the signal to keep — clearing it would throw away the pre-flight gate.
        had || had_hits
    }

    /// False when we already know this route will fail. Forgets an expired bench or
    /// reading on the way.
    pub fn usable(&mut self, route: &Route, now: f64) -> bool {
        let key = route_key(route);
        let verdict = self.gate(&key, now);
        if verdict.forget_bench {
            self.cooldowns.remove(&key);
        }
        if verdict.forget_reading {
            self.headers.remove(&key);
        }
        verdict.usable
    }

    /// [`QuotaBook::usable`]'s decision for one route key at `now`, without acting on it.
    fn gate(&self, key: &str, now: f64) -> Gate {
        let mut verdict = Gate {
            usable: true,
            forget_bench: false,
            forget_reading: false,
        };
        if let Some(expiry) = self.cooldowns.get(key) {
            if now < expiry.0 {
                verdict.usable = false;
                return verdict;
            }
            verdict.forget_bench = true;
        }
        if let Some(observed) = self.headers.get(key) {
            if now >= observed.reset_at.0 {
                verdict.forget_reading = true;
            } else if observed.remaining.0 <= 0.0 {
                verdict.usable = false;
            }
        }
        verdict
    }

    /// [`QuotaBook::usable`] at `now` for every route the book has an entry for, in
    /// one call: the shell asks this once per book and instant, then answers each
    /// route's `usable()` from it instead of shipping the book once per route.
    pub fn usable_view(&self, now: f64) -> UsableView {
        let mut view = UsableView::default();
        let benched = self.cooldowns.iter().map(|(k, _)| k);
        let read_only = self
            .headers
            .iter()
            .map(|(k, _)| k)
            .filter(|k| self.cooldowns.get(k).is_none());
        for key in benched.chain(read_only) {
            let verdict = self.gate(key, now);
            if verdict.forget_bench || verdict.forget_reading {
                view.tidy.push(key.to_owned());
            } else if !verdict.usable {
                view.blocked.push(key.to_owned());
            }
        }
        view
    }

    /// Ms until this route's bench ends; 0 when it has none.
    pub fn cooldown_remaining(&self, route: &Route, now: f64) -> f64 {
        let expiry = self.cooldowns.get(&route_key(route)).map_or(0.0, |e| e.0);
        wire::max(0.0, expiry - now)
    }

    /// Ms until this route can be tried again — its bench, or a provider header that
    /// said nothing is left until a reset. 0 when it's usable now.
    pub fn ready_in(&self, route: &Route, now: f64) -> f64 {
        let key = route_key(route);
        let bench = wire::max(0.0, self.cooldowns.get(&key).map_or(0.0, |e| e.0) - now);
        let header = match self.headers.get(&key) {
            Some(observed) if observed.remaining.0 <= 0.0 => {
                wire::max(0.0, observed.reset_at.0 - now)
            }
            _ => 0.0,
        };
        wire::max(bench, header)
    }

    /// The order to try `routes` in for a prompt of `prompt_chars`, as indices into it: a
    /// route whose provider said, within the current window, that it has fewer tokens left
    /// than the call needs ([`tokens_needed`]) goes after the rest, which keep their order.
    /// None is dropped: the estimate is rough, and a route that waits its turn still
    /// answers when the others can't. Groq's per-minute token cap is the case: a round
    /// that followed a tool result used to be sent to a route its own last reply said was
    /// out, and spent a 429 finding out (the native operator orders the same way,
    /// `RoutePacer.kt` `readyIn`).
    ///
    /// A model whose learned per-minute token ceiling ([`QuotaBook::learn_limit`]) is
    /// below what the call needs goes after the rest too, in every window: no minute can
    /// fit a prompt bigger than the whole minute. Groq's `qwen/qwen3.8-27b` answered every
    /// chat turn with 413 "Request too large … Limit …" and was asked first again once
    /// its one-minute bench ran out (device run 2026-12-17).
    pub fn tokens_first(&self, routes: &[Route], prompt_chars: f64, now: f64) -> Vec<usize> {
        let need = tokens_needed(prompt_chars);
        let short = |route: &Route| {
            let window_short = self.headers.get(&route_key(route)).is_some_and(|reading| {
                match (reading.tokens, reading.tokens_reset_at) {
                    (Some(left), Some(reset_at)) => now < reset_at.0 && left.0 < need,
                    _ => false,
                }
            });
            let ceiling_short = self
                .learned
                .get(&model_key(route))
                .and_then(|slot| slot.get("tpm"))
                .is_some_and(|ceiling| *ceiling < need);
            window_short || ceiling_short
        };
        let (fit, wait): (Vec<_>, Vec<_>) = routes.iter().enumerate().partition(|(_, r)| !short(r));
        fit.into_iter().chain(wait).map(|(i, _)| i).collect()
    }

    /// Ms until the FIRST benched route returns, or `None` when nothing is benched.
    pub fn soonest_reset(&self, now: f64) -> Option<f64> {
        self.cooldowns
            .iter()
            .map(|(_, e)| e.0)
            .chain(self.headers.iter().map(|(_, h)| h.reset_at.0))
            .filter(|e| *e > now)
            .reduce(f64::min)
            .map(|soonest| soonest - now)
    }

    /// Drop every bench and reading — the escape hatch.
    ///
    /// An escalated bench can park a route for a day off one bad window. Called when
    /// the user saves their API keys, which is exactly when they've fixed the cause
    /// and shouldn't wait out a quarantine that no longer applies. Learned limits
    /// survive: those are facts about the model, not about the key.
    pub fn clear(&mut self) {
        *self = QuotaBook {
            learned: std::mem::take(&mut self.learned),
            ..QuotaBook::default()
        };
    }

    /// Diagnostics for Settings / logs.
    pub fn snapshot(&self, now: f64) -> Snapshot {
        let mut live: Vec<(&str, f64)> = self
            .cooldowns
            .iter()
            .map(|(k, e)| (k, e.0))
            .filter(|(_, e)| *e > now)
            .collect();
        live.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
        Snapshot {
            benched: live
                .into_iter()
                .map(|(route, e)| Benched {
                    route: route.to_owned(),
                    seconds_left: JsNum(wire::round((e - now) / 1000.0)),
                })
                .collect(),
            remaining: self
                .headers
                .iter()
                .filter(|(_, h)| h.reset_at.0 > now)
                .map(|(k, h)| (k.to_owned(), h.remaining))
                .collect(),
            learned: self.learned.clone(),
        }
    }
}

/// One more failure on a ladder: keep the steps inside `window`, add this one, and
/// answer the rung it reaches (the top rung repeats).
fn climb(table: &mut Table<Vec<f64>>, key: &str, now: f64, window: f64, ladder: &[f64]) -> f64 {
    let mut recent: Vec<f64> = table
        .get(key)
        .map(|stamps| {
            stamps
                .iter()
                .copied()
                .filter(|t| *t > now - window)
                .collect()
        })
        .unwrap_or_default();
    recent.push(now);
    let rung = ladder
        .iter()
        .take(recent.len())
        .next_back()
        .copied()
        .unwrap_or(0.0);
    table.set(key.to_owned(), recent);
    rung
}

fn write_number(out: &mut String, n: f64) {
    // JSON.stringify writes a non-finite number as null.
    if n.is_finite() {
        out.push_str(&wire::number_to_string(n));
    } else {
        out.push_str("null");
    }
}

/// `JSON.stringify(Object.fromEntries(entries))`, with `value` writing each value.
fn write_object<'a, T: 'a>(
    out: &mut String,
    entries: impl Iterator<Item = (&'a str, &'a T)>,
    mut value: impl FnMut(&mut String, &T),
) {
    out.push('{');
    let ordered = wire::object_order(entries.collect());
    for (i, (key, v)) in ordered.into_iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        wire::push_json_string(out, key);
        out.push(':');
        value(out, v);
    }
    out.push('}');
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

/// A header value as a number of seconds. Groq sends durations like "7.66s" and
/// "2m59.56s" in the reset headers, plain integers in the remaining ones.
pub fn header_number(raw: Option<&str>) -> Option<f64> {
    let text = js::trim(raw?);
    if text.is_empty() {
        return None;
    }
    let plain = wire::string_to_number(text);
    if plain.is_finite() {
        return Some(plain);
    }
    let mut total = 0.0;
    let mut matched = false;
    for found in js::re(r"(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)", "g").captures_iter(text) {
        let (Some(value), Some(unit)) = (found.get(1), found.get(2)) else {
            continue;
        };
        let seconds = match unit.as_str() {
            "ms" => 0.001,
            "s" => 1.0,
            "m" => 60.0,
            "h" => 3600.0,
            _ => 86400.0,
        };
        total += wire::string_to_number(value.as_str()) * seconds;
        matched = true;
    }
    matched.then_some(total)
}

/// The axes a stated limit can be on, ordered day-before-minute and
/// tokens-before-requests so "tokens per day" isn't shadowed by the 'tpm'
/// alternative, and a body mentioning both lands on the more specific token
/// ceiling. Case-insensitive (`wire::test_ascii_ci`).
const LIMIT_AXES: [(&str, &str); 4] = [
    ("tpd", r"tokens?\s*per\s*day|\btpd\b"),
    ("tpm", r"tokens?\s*per\s*min(?:ute)?|\btpm\b"),
    ("rpd", r"requests?\s*per\s*day|\brpd\b"),
    ("rpm", r"requests?\s*per\s*min(?:ute)?|\brpm\b"),
];

/// Pull a provider-stated ceiling out of an error body. Groq 413s read: "Request
/// too large ... on tokens per minute (TPM): Limit 30000, Requested 33476".
/// `None` unless BOTH a number and a confident axis are present — guessing the axis
/// would record the wrong ceiling and mis-gate every later request.
pub fn parse_limit(message: Option<&str>) -> Option<Limit> {
    let message = message.filter(|m| !m.is_empty())?;
    let found = wire::captures_ascii_ci(r"\blimit[:\s]+([\d,]+)", message)?;
    let digits: String = found.get(1).copied().flatten()?.replace(',', "");
    let limit = wire::string_to_number(&digits);
    if !limit.is_finite() || limit <= 0.0 {
        return None;
    }
    LIMIT_AXES
        .iter()
        .find(|(_, pattern)| wire::test_ascii_ci(pattern, message))
        .map(|(kind, _)| Limit {
            kind: (*kind).to_owned(),
            limit,
        })
}

/// A spoken-language ETA. JARVIS talks, so "4 minutes" beats "243000ms".
pub fn format_eta(ms: Option<f64>) -> String {
    let Some(ms) = ms.filter(|ms| ms.is_nan() || *ms > 0.0) else {
        return "shortly".into();
    };
    if ms < 90_000.0 {
        return "under a minute".into();
    }
    if ms < HOUR {
        let minutes = wire::number_to_string(wire::round(ms / MINUTE));
        return format!("about {minutes} minutes");
    }
    if ms < DAY {
        let hours = wire::round(ms / HOUR);
        return if hours <= 1.0 {
            "about an hour".into()
        } else {
            format!("about {} hours", wire::number_to_string(hours))
        };
    }
    "tomorrow".into()
}

const NOT_ANSWERING: &str = "The AI models aren't answering just now";

/// What to say when no route is left to try, with a real time rather than "give me a
/// moment". Quota is blamed only when no route is resting because it failed (a 5xx, a
/// timeout): after a restart that isn't known any more, and quota is the usual reason.
pub fn exhausted_message(book: &QuotaBook, what: &str, now: f64) -> String {
    let eta = format_eta(book.soonest_reset(now));
    let when = if eta.starts_with("about") || eta.starts_with("under") {
        format!("in {eta}")
    } else {
        eta
    };
    let failing = book
        .cooldowns
        .iter()
        .any(|(key, until)| until.0 > now && book.slow.get(key).is_some_and(|s| !s.is_empty()));
    if failing {
        format!("{NOT_ANSWERING}, sir. I can try one again {when}.")
    } else {
        format!("I've used up the free quota on {what}, sir. It should free up {when}.")
    }
}

/// Whether [`exhausted_message`] blamed the models, which waiting fixes and a key doesn't.
pub fn says_not_answering(message: &str) -> bool {
    message.starts_with(NOT_ANSWERING)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_727_000_000_000.0;

    fn route(key_index: f64) -> Route {
        Route {
            provider: "groq".into(),
            model: "openai/gpt-oss-120b".into(),
            key_index: JsNum(key_index),
        }
    }

    fn headers(remaining_tokens: &str, reset_tokens: &str) -> ResponseHeaders {
        ResponseHeaders {
            remaining_tokens: Some(remaining_tokens.into()),
            reset_tokens: Some(reset_tokens.into()),
            ..ResponseHeaders::default()
        }
    }

    fn quota() -> BenchOpts {
        BenchOpts::default()
    }

    #[test]
    fn route_keys_use_a_control_separator() {
        assert_eq!(
            route_key(&route(0.0)),
            "groq\u{1f}openai/gpt-oss-120b\u{1f}0"
        );
        assert!(is_route_key("a\u{1f}b\u{1f}2") && is_route_key("a\u{1f}b\u{1f}"));
        assert!(!is_route_key("a\u{1f}b\u{1f}1.5") && !is_route_key("a\u{1f}b"));
    }

    #[test]
    fn escalates_2m_10m_1h_a_day_then_caps() {
        let mut book = QuotaBook::default();
        let steps: Vec<f64> = (0..5)
            .map(|_| book.bench(&route(0.0), &quota(), NOW))
            .collect();
        assert_eq!(steps, [2.0 * MINUTE, 10.0 * MINUTE, HOUR, DAY, DAY]);
    }

    #[test]
    fn a_success_restarts_the_ladder() {
        let mut book = QuotaBook::default();
        book.bench(&route(0.0), &quota(), NOW);
        book.bench(&route(0.0), &quota(), NOW);
        assert!(book.on_success(&route(0.0)));
        assert!(book.usable(&route(0.0), NOW));
        assert_eq!(book.bench(&route(0.0), &quota(), NOW), 2.0 * MINUTE);
    }

    #[test]
    fn slow_routes_climb_a_short_ladder_only() {
        let mut book = QuotaBook::default();
        let transient = BenchOpts {
            quota_signal: Some(false),
            ..quota()
        };
        let got: Vec<f64> = (0..5)
            .map(|_| book.bench(&route(0.0), &transient, NOW))
            .collect();
        assert_eq!(
            got,
            [
                20_000.0,
                2.0 * MINUTE,
                10.0 * MINUTE,
                10.0 * MINUTE,
                10.0 * MINUTE
            ]
        );
        book.on_success(&route(0.0));
        assert_eq!(book.bench(&route(0.0), &transient, NOW), 20_000.0);
        assert_eq!(book.bench(&route(0.0), &quota(), NOW), 2.0 * MINUTE);
        // Repeats outside the window start over.
        assert_eq!(
            book.bench(&route(0.0), &transient, NOW + SLOW_WINDOW + 1.0),
            20_000.0
        );
    }

    #[test]
    fn retry_after_is_a_floor_capped_at_a_day() {
        let wait = |ms: f64| BenchOpts {
            retry_after_ms: Some(JsNum(ms)),
            ..quota()
        };
        assert_eq!(
            QuotaBook::default().bench(&route(0.0), &wait(600_000.0), NOW),
            600_000.0
        );
        assert_eq!(
            QuotaBook::default().bench(&route(0.0), &wait(5_000.0), NOW),
            2.0 * MINUTE
        );
        assert_eq!(
            QuotaBook::default().bench(&route(0.0), &wait(99.0 * DAY), NOW),
            DAY
        );
        assert_eq!(
            QuotaBook::default().bench(&route(0.0), &wait(f64::INFINITY), NOW),
            DAY
        );
    }

    #[test]
    fn a_per_minute_limit_waits_what_the_provider_asked() {
        let minute = |ms: Option<f64>| BenchOpts {
            retry_after_ms: ms.map(JsNum),
            window: Some(Window::Minute),
            ..quota()
        };
        let mut book = QuotaBook::default();
        for _ in 0..5 {
            assert_eq!(
                book.bench(&route(0.0), &minute(Some(7_660.0)), NOW),
                7_660.0
            );
        }
        let day = BenchOpts {
            window: Some(Window::Day),
            ..quota()
        };
        assert_eq!(book.bench(&route(0.0), &day, NOW), 2.0 * MINUTE);
        assert_eq!(book.bench(&route(1.0), &minute(None), NOW), 20_000.0);
        assert_eq!(book.bench(&route(1.0), &minute(Some(100.0)), NOW), 2_000.0);
        assert_eq!(
            book.bench(&route(1.0), &minute(Some(10.0 * MINUTE)), NOW),
            65_000.0
        );
    }

    #[test]
    fn benches_per_key_and_reports_readiness() {
        let mut book = QuotaBook::default();
        assert_eq!(book.ready_in(&route(0.0), NOW), 0.0);
        book.bench(&route(0.0), &quota(), NOW);
        assert!(!book.usable(&route(0.0), NOW));
        assert!(book.usable(&route(1.0), NOW));
        assert_eq!(
            book.ready_in(&route(0.0), NOW + 1000.0),
            2.0 * MINUTE - 1000.0
        );
        assert_eq!(book.cooldown_remaining(&route(0.0), NOW), 2.0 * MINUTE);
        // An expired bench is forgotten on the next look.
        assert!(book.usable(&route(0.0), NOW + 2.0 * MINUTE));
        assert!(book.cooldowns.is_empty());
    }

    #[test]
    fn headers_gate_a_route_before_it_429s() {
        let mut book = QuotaBook::default();
        let spent = ResponseHeaders {
            remaining_requests: Some("50".into()),
            ..headers("0", "7.66s")
        };
        assert!(!book.note_response(&route(0.0), 200.0, &spent, NOW));
        assert!(!book.usable(&route(0.0), NOW));
        assert!((book.ready_in(&route(0.0), NOW) - 7660.0).abs() < 1e-6);
        // A success keeps the zero-remaining reading.
        book.on_success(&route(0.0));
        assert!(!book.usable(&route(0.0), NOW));
        // ...until it resets.
        assert!(book.usable(&route(0.0), NOW + 8000.0));
        assert!(book.headers.is_empty());

        let tightest = ResponseHeaders {
            remaining_requests: Some("0".into()),
            reset_requests: Some("2m30s".into()),
            ..headers("9000", "1s")
        };
        book.note_response(&route(1.0), 200.0, &tightest, NOW);
        assert_eq!(book.ready_in(&route(1.0), NOW), 150_000.0);

        book.note_response(&route(2.0), 200.0, &headers("12000", "3s"), NOW);
        assert!(book.usable(&route(2.0), NOW));

        let told = ResponseHeaders {
            retry_after: Some("30".into()),
            ..ResponseHeaders::default()
        };
        assert!(book.note_response(&route(3.0), 429.0, &told, NOW));
        assert_eq!(book.ready_in(&route(3.0), NOW), 30_000.0);
    }

    #[test]
    fn a_route_short_of_tokens_this_minute_is_asked_last() {
        let mut book = QuotaBook::default();
        // ~20k chars of prompt: 5,000 tokens plus the reply's 512.
        let chars = 20_000.0;
        assert_eq!(tokens_needed(chars), 5512.0);
        // Route 0 said 1,200 tokens are left this minute (with a day's 900 requests: the
        // request count is the "tightest", which used to hide the token figure).
        let groq = ResponseHeaders {
            remaining_requests: Some("900".into()),
            reset_requests: Some("2h".into()),
            ..headers("1200", "12s")
        };
        book.note_response(&route(0.0), 200.0, &groq, NOW);
        let reading = book.headers.get(&route_key(&route(0.0))).copied().unwrap();
        assert_eq!(reading.remaining, JsNum(900.0));
        assert_eq!(reading.tokens, Some(JsNum(1200.0)));
        assert_eq!(reading.tokens_reset_at, Some(JsNum(NOW + 12_000.0)));
        // Route 1 has room; route 2 never said.
        book.note_response(&route(1.0), 200.0, &headers("9000", "40s"), NOW);
        let routes = [route(0.0), route(1.0), route(2.0)];
        assert_eq!(book.tokens_first(&routes, chars, NOW), vec![1, 2, 0]);
        // Still usable: it is asked last, not ruled out.
        assert!(book.usable(&route(0.0), NOW));
        // A small prompt fits; after the window resets the figure no longer counts.
        assert_eq!(book.tokens_first(&routes, 1_000.0, NOW), vec![0, 1, 2]);
        assert_eq!(
            book.tokens_first(&routes, chars, NOW + 12_000.0),
            vec![0, 1, 2]
        );
        // A 429's reading carries no token figure: the bench decides that route.
        let told = ResponseHeaders {
            retry_after: Some("30".into()),
            ..ResponseHeaders::default()
        };
        book.note_response(&route(1.0), 429.0, &told, NOW);
        let reading = book.headers.get(&route_key(&route(1.0))).copied().unwrap();
        assert_eq!((reading.tokens, reading.tokens_reset_at), (None, None));
        // The book's wire form keeps the figure only where there is one.
        let back = QuotaBook::decode(&book.encode());
        assert_eq!(back.tokens_first(&routes, chars, NOW), vec![1, 2, 0]);
        assert!(!book.encode().contains("tokens\":null"));
    }

    #[test]
    fn a_model_whose_whole_minute_is_smaller_than_the_prompt_goes_last() {
        let mut book = QuotaBook::default();
        let small = Route {
            provider: "groq".into(),
            model: "qwen/qwen3.8-27b".into(),
            key_index: JsNum(0.0),
        };
        let routes = [small.clone(), route(0.0)];
        // Device run 2026-12-17: a 413 on every turn.
        let said = "Request too large for model `qwen/qwen3.8-27b` on tokens per minute (TPM): \
                    Limit 6000, Requested 9120, please reduce your message size and try again.";
        assert!(book.learn_limit(&small, Some(said)).is_some());
        let big = 9_000.0 * 4.0;
        assert_eq!(book.tokens_first(&routes, big, NOW), vec![1, 0]);
        // Any minute later too, and after a restart: the ceiling is the model's.
        let back = QuotaBook::decode(&book.encode());
        assert_eq!(back.tokens_first(&routes, big, NOW + DAY), vec![1, 0]);
        // A prompt that fits is asked of it first, as before; nothing is dropped.
        assert_eq!(book.tokens_first(&routes, 2_000.0, NOW), vec![0, 1]);
    }

    #[test]
    fn the_usable_view_answers_as_usable_does() {
        let mut book = QuotaBook::default();
        book.bench(&route(0.0), &quota(), NOW); // benched 2m
        book.note_response(&route(0.0), 200.0, &headers("0", "5m"), NOW); // and spent for 5m
        book.note_response(&route(1.0), 200.0, &headers("0", "5s"), NOW); // spent for 5s
        book.note_response(&route(2.0), 200.0, &headers("9", "5s"), NOW); // fine
        let minute = BenchOpts {
            window: Some(Window::Minute),
            retry_after_ms: Some(JsNum(3000.0)),
            ..quota()
        };
        book.bench(&route(3.0), &minute, NOW); // benched 3s
        for later in [
            0.0,
            2999.0,
            3000.0,
            4999.0,
            5000.0,
            2.0 * MINUTE,
            5.0 * MINUTE,
        ] {
            let now = NOW + later;
            let view = book.usable_view(now);
            for i in 0..5 {
                let r = route(f64::from(i));
                let key = route_key(&r);
                let mut probe = book.clone();
                let usable = probe.usable(&r, now);
                let changed = probe != book;
                assert_eq!(view.tidy.contains(&key), changed, "{later} #{i}");
                if !changed {
                    assert_eq!(view.blocked.contains(&key), !usable, "{later} #{i}");
                }
            }
        }
    }

    #[test]
    fn parses_groq_durations() {
        assert_eq!(header_number(Some("7.66s")), Some(7.66));
        assert!(header_number(Some("2m59.56s")).is_some_and(|n| (n - 179.56).abs() < 1e-9));
        assert_eq!(header_number(Some("1h30m")), Some(5400.0));
        assert_eq!(header_number(Some("60")), Some(60.0));
        assert_eq!(header_number(Some(" ")), None);
        assert_eq!(header_number(None), None);
        assert_eq!(header_number(Some("soon")), None);
    }

    #[test]
    fn learns_stated_limits_and_only_ever_lowers() {
        let groq413 = "Request too large for model `openai/gpt-oss-120b` on tokens per minute \
                       (TPM): Limit 30000, Requested 33476";
        let mut book = QuotaBook::default();
        assert_eq!(
            book.learn_limit(&route(0.0), Some(groq413)),
            Some(Limit {
                kind: "tpm".into(),
                limit: 30000.0
            })
        );
        assert_eq!(
            book.learn_limit(&route(1.0), Some("tokens per minute (TPM): Limit 90000")),
            None
        );
        assert!(book
            .learn_limit(&route(0.0), Some("TPM: Limit 6,000"))
            .is_some());
        let limits = book.learned_limits(&route(0.0));
        assert_eq!(limits.get("tpm"), Some(&6000.0));
        assert_eq!(limits.len(), 1);
        assert_eq!(parse_limit(Some("Limit 30000, Requested 33476")), None);
        assert_eq!(
            parse_limit(Some("tokens per minute (TPM): no number")),
            None
        );
        assert_eq!(
            parse_limit(Some("requests per day (RPD): Limit 1000")).map(|l| l.kind),
            Some("rpd".into())
        );
        assert_eq!(
            parse_limit(Some("tokens per day: Limit 500000")).map(|l| l.kind),
            Some("tpd".into())
        );
    }

    #[test]
    fn names_a_real_time() {
        let mut book = QuotaBook::default();
        assert_eq!(book.soonest_reset(NOW), None);
        book.bench(&route(0.0), &quota(), NOW);
        let hour = BenchOpts {
            retry_after_ms: Some(JsNum(HOUR)),
            ..quota()
        };
        book.bench(&route(1.0), &hour, NOW);
        assert_eq!(book.soonest_reset(NOW + 5000.0), Some(115_000.0));
        assert_eq!(
            exhausted_message(&book, "every model I can reach", NOW),
            "I've used up the free quota on every model I can reach, sir. It should free up in about 2 minutes."
        );
    }

    /// Four HTTP 500s in a row were told as a spent quota (lab, 2026-12-21).
    #[test]
    fn models_that_failed_are_not_a_spent_quota() {
        let mut book = QuotaBook::default();
        let down = BenchOpts {
            quota_signal: Some(false),
            ..BenchOpts::default()
        };
        book.bench(&route(0.0), &down, NOW);
        let said = exhausted_message(&book, "every model I can reach", NOW);
        assert_eq!(
            said,
            "The AI models aren't answering just now, sir. I can try one again in under a minute."
        );
        // One spent and one failing isn't a spent quota on every model either.
        book.bench(&route(1.0), &quota(), NOW);
        let blames_models = |book: &QuotaBook, now: f64| {
            says_not_answering(&exhausted_message(book, "every model", now))
        };
        assert!(blames_models(&book, NOW));
        // Only what still holds a model back counts.
        assert!(!blames_models(&book, NOW + MINUTE));
        book.on_success(&route(0.0));
        assert!(!blames_models(&book, NOW));
        assert!(!blames_models(&QuotaBook::default(), NOW));
    }

    #[test]
    fn words_each_magnitude() {
        assert_eq!(format_eta(None), "shortly");
        assert_eq!(format_eta(Some(-1.0)), "shortly");
        assert_eq!(format_eta(Some(30_000.0)), "under a minute");
        assert_eq!(format_eta(Some(4.0 * MINUTE)), "about 4 minutes");
        assert_eq!(format_eta(Some(HOUR)), "about an hour");
        assert_eq!(format_eta(Some(5.0 * HOUR)), "about 5 hours");
        assert_eq!(format_eta(Some(2.0 * DAY)), "tomorrow");
        assert_eq!(format_eta(Some(f64::NAN)), "tomorrow");
    }

    #[test]
    fn clear_keeps_learned_limits() {
        let mut book = QuotaBook::default();
        book.bench(&route(0.0), &quota(), NOW);
        book.learn_limit(&route(0.0), Some("tokens per minute (TPM): Limit 30000"));
        book.clear();
        assert!(book.usable(&route(0.0), NOW));
        assert_eq!(book.learned_limits(&route(0.0)).get("tpm"), Some(&30000.0));
    }

    #[test]
    fn persists_in_the_stored_format_and_restores() {
        let mut book = QuotaBook::default();
        let day = BenchOpts {
            duration_ms: Some(JsNum(DAY)),
            ..quota()
        };
        book.bench(&route(0.0), &day, NOW);
        book.bench(&route(1.0), &quota(), NOW - 2.0 * DAY); // long expired
        book.learn_limit(&route(0.0), Some("tokens per minute (TPM): Limit 30000"));
        book.note_response(&route(2.0), 200.0, &headers("0", "5s"), NOW); // never stored
        let stored = book.persisted(NOW);
        assert_eq!(
            stored,
            "{\"cooldowns\":{\"groq\\u001fopenai/gpt-oss-120b\\u001f0\":1727086400000},\
             \"hits\":{\"groq\\u001fopenai/gpt-oss-120b\\u001f1\":[]},\
             \"learned\":{\"groq\\u001fopenai/gpt-oss-120b\":{\"tpm\":30000}}}"
        );
        let back = QuotaBook::load(Some(&stored), NOW + 1000.0);
        assert!(!back.clone().usable(&route(0.0), NOW + 1000.0));
        assert!(back.hits.is_empty());
        assert_eq!(back.learned, book.learned);
        assert_eq!(
            back.persisted(NOW + 1000.0),
            stored.replace(
                "\"hits\":{\"groq\\u001fopenai/gpt-oss-120b\\u001f1\":[]}",
                "\"hits\":{}"
            )
        );
    }

    #[test]
    fn a_malformed_record_degrades_to_no_memory() {
        let now = NOW;
        for raw in ["", "not json", "null", "[1,2]", "42", "{\"cooldowns\":5}"] {
            assert_eq!(
                QuotaBook::load(Some(raw), now),
                QuotaBook::default(),
                "{raw}"
            );
        }
        let raw = format!(
            "{{\"cooldowns\":{{\"bad\":{f},\"a\\u001fb\\u001f0\":\"soon\",\"a\\u001fb\\u001f1\":{f}}},\
             \"hits\":{{\"a\\u001fb\\u001f0\":[1,\"x\",{t}],\"a\\u001fb\\u001f1\":7}},\
             \"learned\":{{\"k\":{{\"tpm\":1,\"rpd\":\"2\"}},\"j\":[1],\"i\":3}}}}",
            f = NOW + 1000.0,
            t = NOW - 1000.0
        );
        let book = QuotaBook::load(Some(&raw), now);
        let keys: Vec<&str> = book.cooldowns.iter().map(|(k, _)| k).collect();
        assert_eq!(keys, ["a\u{1f}b\u{1f}1"]);
        assert_eq!(book.hits.get("a\u{1f}b\u{1f}0"), Some(&vec![NOW - 1000.0]));
        assert_eq!(book.learned.len(), 1);
        assert_eq!(book.learned.get("k").map(Table::len), Some(1));
    }

    #[test]
    fn snapshot_lists_benches_soonest_first() {
        let mut book = QuotaBook::default();
        book.bench(&route(0.0), &quota(), NOW);
        book.bench(&route(0.0), &quota(), NOW); // 10m
        book.bench(&route(1.0), &quota(), NOW); // 2m
        book.note_response(&route(2.0), 200.0, &headers("40", "5s"), NOW);
        let snap = book.snapshot(NOW + 500.0);
        let order: Vec<(&str, f64)> = snap
            .benched
            .iter()
            .map(|b| (b.route.as_str(), b.seconds_left.0))
            .collect();
        assert_eq!(
            order,
            [
                ("groq\u{1f}openai/gpt-oss-120b\u{1f}1", 120.0),
                ("groq\u{1f}openai/gpt-oss-120b\u{1f}0", 600.0)
            ]
        );
        assert_eq!(
            snap.remaining,
            [(
                "groq\u{1f}openai/gpt-oss-120b\u{1f}2".to_owned(),
                JsNum(40.0)
            )]
        );
    }
}
