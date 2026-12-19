//! The `memory` domain. Operations are called as `"memory.<name>"` (see `bridge::call`).
//!
//! "Memory" is three different things in JARVIS, and they stay separate here:
//!
//! * [`keyword`] — keyword recall and the fact/tombstone/clip decisions of the
//!   on-device store (`memory/store.ts`),
//! * [`digest`] — the pure parts of the nightly digest that turns messages into
//!   facts (`memory/digest.ts`),
//! * [`procedural`] — the fail-closed validation of verified procedural workflows
//!   (`memory/proceduralValidation.ts`),
//! * [`demonstration`] — turning a recorded demonstration into a workflow candidate
//!   (`memory/demonstration.ts`),
//! * [`atlas`] — App Atlas: request templates, shadow and repair promotion, brink taps
//!   (`memory/atlas.ts`),
//!
//! plus [`skills`], the user-imported skill files (`skillStore.ts`), [`profile`], the
//! user's "About you" and JARVIS's personality (`memory/profile.ts`), and [`contacts`],
//! which contact the user meant by a name that matches several (`memory/contactChoices.ts`),
//! and [`approvals`], the ledger of what the user approved (`memory/approvals.ts`). Semantic
//! (embedding) recall, `memory/vectorStore.ts`, deliberately stays in TypeScript:
//! cosine similarity over 768-float vectors would mean shipping megabytes of JSON
//! across the bridge per search.

pub mod approvals;
pub mod atlas;
pub mod contacts;
pub mod demonstration;
pub mod digest;
pub mod keyword;
pub mod procedural;
pub mod profile;
pub mod skills;

use crate::bridge::{run, unknown, CoreError};
use serde_json::Value;

/// A step that sends, deletes, pays, installs or signs in, by the words in its control's
/// id or description. Neither a demonstration ([`demonstration`]) nor a learned workflow
/// ([`procedural`]) may contain one; both read this one list. It reads English ids and
/// labels only, so the user's review of the steps before saving stays the real check.
const CONSEQUENCE: &str = r"\b(send|submit|publish|post|share|upload|delete|trash|erase|remove|purchase|pay|buy|checkout|transfer|install|uninstall|password|passcode|otp|one time|verification code|credential|log in|login|sign in|security|administrator|root|permission)\b";

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        // Which contact a name meant (contactChoices.ts)
        "contact_remembered" => run(
            args,
            |(choices, query, names): (Vec<contacts::Choice>, String, Vec<String>)| {
                contacts::remembered(&choices, &query, &names)
            },
        ),
        "contact_learn" => run(
            args,
            |(choices, asked, name, now): (
                Vec<contacts::Choice>,
                Option<contacts::Asked>,
                String,
                f64,
            )| contacts::learn(choices, asked, &name, now),
        ),
        "contact_question" => run(args, |(query, names): (String, Vec<String>)| {
            contacts::question(&query, &names)
        }),
        "contact_forget" => run(args, |(choices, query): (Vec<contacts::Choice>, String)| {
            contacts::forget(choices, &query)
        }),
        // The approval ledger (approvals.ts)
        "approval_record" => run(
            args,
            |(entries, entry): (Vec<approvals::Entry>, approvals::Entry)| {
                approvals::record(entries, entry)
            },
        ),
        "approval_usual" => run(args, |(entries,): (Vec<approvals::Entry>,)| {
            approvals::usual(&entries)
        }),
        "approval_forget" => run(args, |(entries, id): (Vec<approvals::Entry>, String)| {
            approvals::forget(entries, &id)
        }),
        // "About you" and the personality (profile.ts)
        "profile_clean" => run(args, |(p,): (profile::Profile,)| profile::clean(&p)),
        "profile_prompt" => run(args, |(p, isolated): (profile::Profile, bool)| {
            profile::prompt(&p, isolated)
        }),
        // Keyword recall (store.ts)
        "keyword_rank" => run(args, |(query, facts, k): (String, Vec<String>, f64)| {
            keyword::keyword_rank(&query, &facts, k)
        }),
        "fact_key" => run(args, |(text,): (String,)| keyword::fact_key(&text)),
        "fact_keys" => run(args, |(texts,): (Vec<String>,)| {
            texts
                .iter()
                .map(|t| keyword::fact_key(t))
                .collect::<Vec<_>>()
        }),
        "split_forgotten" => run(args, |(facts, text): (Vec<String>, String)| {
            keyword::split_forgotten(&facts, &text)
        }),
        "merge_tombstones" => run(
            args,
            |(gone, keys, at, now): (Vec<(String, f64)>, Vec<String>, f64, f64)| {
                keyword::merge_tombstones(gone, &keys, at, now)
            },
        ),
        "clip" => run(args, |(text,): (String,)| keyword::clip(&text)),

        // Nightly digest (digest.ts)
        "user_texts" => run(args, |(turns,): (Vec<digest::Turn>,)| {
            digest::user_texts(&turns)
        }),
        "hashes" => run(args, |(texts,): (Vec<String>,)| {
            texts.iter().map(|t| digest::hash(t)).collect::<Vec<_>>()
        }),
        "fact_cores" => run(args, |(texts,): (Vec<String>,)| {
            texts
                .iter()
                .map(|t| digest::fact_core(t))
                .collect::<Vec<_>>()
        }),
        "parse_facts" => run(args, |(reply,): (String,)| digest::parse_facts(&reply)),
        "fresh_texts" => run(args, |(texts, seen): (Vec<String>, Vec<String>)| {
            digest::fresh_texts(&texts, &seen)
        }),
        "next_seen" => run(args, |(seen, fresh): (Vec<String>, Vec<String>)| {
            digest::next_seen(&seen, &fresh)
        }),
        "digest_due" => run(
            args,
            |(enabled, hour, last, today, pending): (
                bool,
                u32,
                Option<String>,
                String,
                Option<String>,
            )| {
                digest::digest_due(enabled, hour, last.as_deref(), &today, pending.as_deref())
            },
        ),
        "overnight_plan" => run(
            args,
            |(enabled, hour, last, today, tomorrow): (
                bool,
                u32,
                Option<String>,
                String,
                String,
            )| {
                digest::overnight_plan(enabled, hour, last.as_deref(), &today, &tomorrow)
            },
        ),

        // Procedural workflows (proceduralValidation.ts)
        "is_record_id" => run(args, |(id,): (String,)| procedural::is_record_id(&id)),
        "validate_workflow" => run(args, |(workflow, pattern_ok): (Value, bool)| {
            procedural::validate_workflow(&workflow, pattern_ok)
        }),
        "safe_reference" => run(args, |(text,): (String,)| procedural::safe_reference(&text)),
        "app_matches" => run(args, |(app, env, pattern): (Value, Value, bool)| {
            procedural::app_matches(&app, &env, pattern)
        }),
        "valid_success" => run(
            args,
            |(workflow, receipt, pattern): (Value, Value, bool)| {
                procedural::valid_success(&workflow, &receipt, pattern)
            },
        ),
        "qualifying_successes" => run(args, |(workflow, patterns): (Value, Vec<bool>)| {
            procedural::qualifying_successes(&workflow, &patterns)
        }),

        // Recorded demonstrations (demonstration.ts)
        "compile_demonstration" => run(
            args,
            |(recording, name, triggers): (demonstration::Recording, String, Vec<String>)| {
                demonstration::compile_demonstration(&recording, &name, &triggers)
            },
        ),
        "describe_workflow" => run(args, |(workflow, app): (Value, String)| {
            demonstration::describe_workflow(&workflow, &app)
        }),

        // App Atlas (atlas.ts)
        "atlas_match" => run(args, |(request, entries): (String, Vec<atlas::Entry>)| {
            atlas::match_request(&request, &entries)
        }),
        "atlas_same_path" => run(args, |(a, b): (Value, Value)| atlas::same_path(&a, &b)),
        "atlas_readiness" => run(args, |(workflow, qualifying): (Value, usize)| {
            atlas::readiness(&workflow, qualifying)
        }),
        "atlas_observe" => run(args, |(state, revision, matched): (Value, u64, bool)| {
            atlas::observe(&state, revision, matched)
        }),
        "atlas_heal" => run(args, |(state, from, to): (Value, u64, u64)| {
            atlas::heal(&state, from, to)
        }),
        "atlas_approve" => run(args, |(workflow, now): (Value, f64)| {
            atlas::approve(&workflow, now)
        }),
        "atlas_clean_run" => run(args, |(state,): (Value,)| atlas::clean_run(&state)),
        // Both also asked over JNI by the native replay (WorkflowCore.kt).
        "atlas_money_app" => run(args, |(package,): (String,)| atlas::money_app(&package)),
        "control_words" => run(args, |(named,): (String,)| atlas::control_words(&named)),
        "atlas_run_count" => run(args, |(workflow,): (Value,)| atlas::run_count(&workflow)),

        // User skills (skillStore.ts)
        "parse_skill_file" => run(args, |(file_name, raw): (String, String)| {
            skills::parse_skill_file(&file_name, &raw)
        }),
        "valid_skills" => run(args, |(items,): (Vec<Value>,)| {
            items.iter().map(skills::valid_skill).collect::<Vec<_>>()
        }),
        "skill_prompt_for" => run(args, |(text, items): (String, Vec<Value>)| {
            skills::skill_prompt_for(&text, &items)
        }),
        _ => unknown(name),
    }
}
