//! The `routing` domain: the route ladder's bookkeeping. Operations are called as
//! `"routing.<name>"` (see `bridge::call`).
//!
//! * [`errors`] — what a provider failure means (spent, busy, gone, cancelled);
//! * [`failure`] — what the chat says when a request ends on an error, and its fix;
//! * [`quota`] — the bench ladder and the provider-header gate, as a [`QuotaBook`]
//!   the TypeScript shell holds, persists and passes in with `now`;
//! * [`remap`] — retired-model substitution;
//! * [`catalog`] — the benchmark table smart routing ranks models by;
//! * [`rank`] — the ranking built on it, its tier-first ladder, the LLM estimates;
//! * [`ladder`] — the route ladder's shape for a config, and `fastFirst`;
//! * [`tier`] — which provider and model a stored config starts from;
//! * [`wire`] — the JavaScript value semantics these need.
//!
//! The shell holds the book as opaque text ([`QuotaBook::encode`]; `""` is the empty
//! book). Operations that can change it answer `{answer, book?}`, with `book` only
//! when the call changed it, so the common read (`quota_usable` on a healthy route)
//! ships the book one way.

pub mod catalog;
pub mod errors;
pub mod failure;
pub mod ladder;
pub mod quota;
pub mod rank;
pub mod remap;
pub mod tier;
pub mod wire;

use crate::bridge::{run, try_run, unknown, CoreError};
use errors::ErrorFacts;
use quota::{BenchOpts, QuotaBook, ResponseHeaders, Route};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use wire::JsNum;

/// A quota book argument: [`QuotaBook::encode`]'s text, decoded on arrival.
struct Book(QuotaBook);

impl<'de> Deserialize<'de> for Book {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let text = String::deserialize(d)?;
        Ok(Book(QuotaBook::decode(&text)))
    }
}

/// A book operation's reply.
#[derive(Debug, Serialize)]
pub struct Step<T> {
    pub answer: T,
    /// The changed book's text; absent when the call changed nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub book: Option<String>,
}

/// Run `op`, which answers and says whether it changed the book.
fn step<T>(Book(mut book): Book, op: impl FnOnce(&mut QuotaBook) -> (T, bool)) -> Step<T> {
    let (answer, changed) = op(&mut book);
    Step {
        answer,
        book: changed.then(|| book.encode()),
    }
}

/// [`step`] for an operation that doesn't say: compare before and after.
fn step_compared<T>(book: Book, op: impl FnOnce(&mut QuotaBook) -> T) -> Step<T> {
    step(book, |b| {
        let before = b.clone();
        let answer = op(b);
        let changed = *b != before;
        (answer, changed)
    })
}

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        // ── errors ──
        "is_rate_limit_signal" => run(args, |(e,): (ErrorFacts,)| errors::is_rate_limit_signal(&e)),
        "limit_window" => run(args, |(e,): (ErrorFacts,)| errors::limit_window(&e)),
        "is_fatal_for_route" => run(args, |(e,): (ErrorFacts,)| errors::is_fatal_for_route(&e)),
        "is_key_rejected" => run(args, |(e,): (ErrorFacts,)| errors::is_key_rejected(&e)),
        "is_model_gone" => run(args, |(e,): (ErrorFacts,)| errors::is_model_gone(&e)),
        "retired_model_replacement" => run(args, |(e,): (ErrorFacts,)| {
            errors::retired_model_replacement(&e)
        }),
        "is_retryable" => run(args, |(e,): (ErrorFacts,)| errors::is_retryable(&e)),
        "is_abort" => run(args, |(e,): (ErrorFacts,)| errors::is_abort(&e)),
        "chat_failure" => run(args, |(f,): (failure::Failure,)| failure::chat_failure(&f)),
        "retry_after_ms_from" => run(
            args,
            |(retry_after, body): (Option<String>, Option<String>)| {
                errors::retry_after_ms_from(retry_after.as_deref(), body.as_deref()).map(JsNum)
            },
        ),

        // ── quota: pure helpers ──
        "route_key" => run(args, |(r,): (Route,)| quota::route_key(&r)),
        "header_number" => run(args, |(raw,): (Option<String>,)| {
            quota::header_number(raw.as_deref()).map(JsNum)
        }),
        "parse_limit" => run(args, |(message,): (Option<String>,)| {
            quota::parse_limit(message.as_deref())
        }),
        "format_eta" => run(args, |(ms,): (Option<JsNum>,)| {
            quota::format_eta(ms.map(|n| n.0))
        }),

        // ── quota: the book ──
        "quota_load" => run(args, |(raw, now): (Option<String>, f64)| {
            QuotaBook::load(raw.as_deref(), now).encode()
        }),
        "quota_persisted" => run(args, |(Book(b), now): (Book, f64)| b.persisted(now)),
        "quota_note_response" => run(
            args,
            |(book, r, status, headers, now): (Book, Route, JsNum, ResponseHeaders, f64)| {
                step_compared(book, |b| b.note_response(&r, status.0, &headers, now))
            },
        ),
        "quota_learn_limit" => run(args, |(book, r, message): (Book, Route, Option<String>)| {
            step(book, |b| {
                let learned = b.learn_limit(&r, message.as_deref());
                let changed = learned.is_some();
                (learned, changed)
            })
        }),
        "quota_learned_limits" => run(args, |(Book(b), r): (Book, Route)| b.learned_limits(&r)),
        "quota_bench" => run(
            args,
            |(book, r, opts, now): (Book, Route, BenchOpts, f64)| {
                step(book, |b| (JsNum(b.bench(&r, &opts, now)), true))
            },
        ),
        "quota_on_success" => run(args, |(book, r): (Book, Route)| {
            step_compared(book, |b| b.on_success(&r))
        }),
        // The hot one: a few calls per route per turn. It only ever forgets entries.
        "quota_usable" => run(args, |(book, r, now): (Book, Route, f64)| {
            step(book, |b| {
                let entries = |b: &QuotaBook| b.cooldowns.len() + b.headers.len();
                let before = entries(b);
                let usable = b.usable(&r, now);
                (usable, entries(b) != before)
            })
        }),
        "quota_usable_view" => run(args, |(Book(b), now): (Book, f64)| b.usable_view(now)),
        "quota_cooldown_remaining" => run(args, |(Book(b), r, now): (Book, Route, f64)| {
            JsNum(b.cooldown_remaining(&r, now))
        }),
        "quota_ready_in" => run(args, |(Book(b), r, now): (Book, Route, f64)| {
            JsNum(b.ready_in(&r, now))
        }),
        "quota_tokens_first" => run(
            args,
            |(Book(b), routes, prompt_chars, now): (Book, Vec<Route>, f64, f64)| {
                b.tokens_first(&routes, prompt_chars, now)
            },
        ),
        "quota_soonest_reset" => run(args, |(Book(b), now): (Book, f64)| {
            b.soonest_reset(now).map(JsNum)
        }),
        "quota_exhausted_message" => run(args, |(Book(b), what, now): (Book, String, f64)| {
            quota::exhausted_message(&what, b.soonest_reset(now))
        }),
        "quota_clear" => run(args, |(Book(mut b),): (Book,)| {
            b.clear();
            b.encode()
        }),
        "quota_snapshot" => run(args, |(Book(b), now): (Book, f64)| b.snapshot(now)),

        // ── retired-model remap ──
        "live_model_id" => run(args, |(table, model): (Vec<(String, Value)>, String)| {
            remap::live_model_id(&table, &model)
        }),
        "record_remap" => run(
            args,
            |(table, from, to): (Vec<(String, Value)>, String, String)| {
                remap::record_remap(table, &from, &to)
            },
        ),

        // ── model catalog ──
        "catalog_normalize" => run(args, |(model,): (String,)| catalog::normalize(&model)),
        "catalog_excluded" => run(args, |(model,): (String,)| catalog::excluded(&model)),
        "catalog_lookup" => run(args, |(model,): (String,)| catalog::lookup(&model)),
        "catalog_tier_for" => run(args, |(model, score): (String, JsNum)| {
            catalog::tier_for(&model, score.0)
        }),
        "catalog_guess_score" => run(args, |(model,): (String,)| catalog::guess_score(&model)),
        "catalog_anchors" => run(args, |(limit,): (JsNum,)| catalog::anchors(limit.0)),

        // ── smart routing: the ranking ──
        "rank_rows" => try_run(
            args,
            |(available, estimates, no_tools): (rank::Listing, rank::Entries, Vec<String>)| {
                rank::rows(&available, &estimates, &no_tools)
            },
        ),
        "rank_ladder" => run(
            args,
            |(tier, needs_tools, models): (Option<String>, bool, Vec<rank::LadderFacts>)| {
                rank::ladder(tier.as_deref(), needs_tools, &models)
            },
        ),
        "rank_unknown_models" => run(args, |(listed,): (Vec<String>,)| {
            rank::unknown_models(&listed)
        }),
        "rank_estimate_prompt" => run(args, |(ids, today): (Vec<String>, String)| {
            rank::estimate_prompt(&ids, &today)
        }),
        "rank_json_array_text" => run(args, |(text,): (String,)| rank::json_array_text(&text)),
        "rank_parse_estimates" => run(
            args,
            |(rows, ids): (Vec<Option<rank::EstimateRow>>, Vec<String>)| {
                rank::parse_estimates(&rows, &ids)
            },
        ),

        // ── the route ladder ──
        "route_plan" => run(args, |(input,): (ladder::PlanInput,)| ladder::plan(&input)),
        "fast_first" => run(args, |(slow,): (Vec<bool>,)| ladder::fast_first(&slow)),
        "resolve_tier" => run(args, |(input,): (tier::TierInput,)| tier::resolve(&input)),
        _ => unknown(name),
    }
}

#[cfg(test)]
mod tests {
    use super::quota::QuotaBook;
    use super::wire::JsNum;
    use crate::bridge::call;
    use serde_json::json;

    const KEY: &str = "groq\u{1f}m\u{1f}0";

    #[test]
    fn book_operations_answer_the_book_only_when_it_changed() {
        let route = json!({"provider": "groq", "model": "m", "keyIndex": 0});
        let now = 1_000_000.0;
        let healthy = call("routing.quota_usable", json!(["", route, now]));
        assert_eq!(healthy, Ok(json!({"answer": true})));

        let benched = call("routing.quota_bench", json!(["", route, {}, now]));
        let Ok(benched) = benched else {
            panic!("bench failed: {benched:?}");
        };
        assert_eq!(benched["answer"], json!(120_000.0));
        let text = benched["book"].as_str().unwrap_or_default().to_owned();
        let book = QuotaBook::decode(&text);
        assert_eq!(book.cooldowns.get(KEY), Some(&JsNum(1_120_000.0)));
        assert_eq!(
            call("routing.quota_usable", json!([text, route, now])),
            Ok(json!({"answer": false}))
        );
        // Expiry is forgotten on the next look, which changes the book.
        let later = call(
            "routing.quota_usable",
            json!([text, route, now + 120_000.0]),
        );
        let Ok(later) = later else {
            panic!("usable failed: {later:?}");
        };
        assert_eq!(later["answer"], json!(true));
        let pruned = QuotaBook::decode(later["book"].as_str().unwrap_or_default());
        assert!(pruned.cooldowns.is_empty() && pruned.hits.len() == 1);
    }

    #[test]
    fn tokens_first_answers_indices_over_the_bridge() {
        let route = |key: u8| json!({"provider": "groq", "model": "m", "keyIndex": key});
        let now = 1_000_000.0;
        let headers = json!({"remainingTokens": "100", "resetTokens": "30s"});
        let noted = call(
            "routing.quota_note_response",
            json!(["", route(0), 200, headers, now]),
        );
        let Ok(noted) = noted else {
            panic!("note_response failed: {noted:?}");
        };
        let text = noted["book"].as_str().unwrap_or_default().to_owned();
        assert_eq!(
            call(
                "routing.quota_tokens_first",
                json!([text, [route(0), route(1)], 8000, now])
            ),
            Ok(json!([1, 0]))
        );
        assert_eq!(
            call(
                "routing.quota_tokens_first",
                json!(["", [route(0), route(1)], 8000, now])
            ),
            Ok(json!([0, 1]))
        );
    }

    #[test]
    fn non_finite_numbers_cross_as_strings() {
        assert_eq!(
            call("routing.format_eta", json!(["Infinity"])),
            Ok(json!("tomorrow"))
        );
        assert_eq!(
            call(
                "routing.header_number",
                json!([format!("{}s", "9".repeat(400))])
            ),
            Ok(json!("Infinity"))
        );
        assert_eq!(
            call("routing.catalog_tier_for", json!(["acme", "Infinity"])),
            Ok(json!("flagship"))
        );
    }

    #[test]
    fn error_facts_decode_from_the_facade_shape() {
        let facts = json!({"status": 429, "message": "groq 429", "detail": "on tokens per minute", "name": "ProviderError"});
        assert_eq!(
            call("routing.is_rate_limit_signal", json!([facts])),
            Ok(json!(true))
        );
        assert_eq!(
            call("routing.limit_window", json!([facts])),
            Ok(json!("minute"))
        );
        assert_eq!(
            call(
                "routing.is_retryable",
                json!([{"status": 0, "message": "x", "name": "AbortError"}])
            ),
            Ok(json!(false))
        );
    }
}
