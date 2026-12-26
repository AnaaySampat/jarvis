//! The `content` domain: artifacts, attached files and the TV's pure text helpers.
//! Operations are called as `"content.<name>"` (see `bridge::call`).
//!
//! * [`artifacts`] — writer prompts, reply clean-up, the editor's edits, receipts, file
//!   names, the error bar
//! * [`attachments`] — which files can be attached, and the note the model gets
//! * [`tv`] — shell quoting, saved addresses, MACs, installed packages
//!
//! Deliberately left in TypeScript (src/brain/README.md "What runs in Rust"):
//! `formatting.ts` (the chat renderer calls it per paragraph and per table cell on every
//! render, and `artifacts.ts`'s `documentHtml` must draw the same blocks, so it stays
//! too), `wmoCodes.ts` (a lookup called per forecast hour, and `Intl.Locale`),
//! `attachments.ts`'s `textFile` (the whole file as read) and the share-link and Netflix
//! page helpers of `remote/tv.ts` (the WHATWG URL parser; a ~1 MB page).

pub mod artifacts;
pub mod attachments;
pub mod tv;

use crate::bridge::{run, unknown, CoreError};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        // artifacts
        "writer_messages" => run(
            args,
            |(kind, title, request, language, current): (
                artifacts::Kind,
                String,
                String,
                String,
                Option<String>,
            )| {
                artifacts::writer_messages(kind, &title, &request, &language, current.as_deref())
            },
        ),
        "clean_output" => run(args, |(kind, text): (artifacts::Kind, String)| {
            artifacts::clean_output(kind, &text)
        }),
        "artifact_receipt" => run(
            args,
            |(kind, language, title, id, changed): (
                artifacts::Kind,
                String,
                String,
                String,
                bool,
            )| { artifacts::receipt(kind, &language, &title, &id, changed) },
        ),
        "apply_edit" => run(args, |(content, find, text): (String, String, String)| {
            artifacts::apply_edit(&content, &find, &text)
        }),
        "receipt_of" => run(args, |(summary,): (String,)| {
            artifacts::receipt_of(&summary)
        }),
        "artifact_file_name" => run(args, |(a,): (artifacts::NamedArtifact,)| {
            artifacts::file_name(&a)
        }),
        "runnable_page" => run(args, |(html,): (String,)| artifacts::runnable_page(&html)),
        // attachments
        "file_kind" => run(args, |(name, mime): (String, String)| {
            attachments::file_kind(&name, &mime)
        }),
        "file_note" => run(args, |(file, cap): (attachments::AttachedFile, usize)| {
            attachments::file_note(&file, cap)
        }),
        "recall_screen" => run(args, |(text, labels): (String, Vec<String>)| {
            attachments::recall_screen(&text, &labels)
        }),
        "earlier_screen_note" => run(args, |(name, text, minutes): (String, String, u32)| {
            attachments::earlier_screen_note(&name, &text, minutes)
        }),
        "mark_attached" => run(args, |(text, kind, name): (String, String, String)| {
            attachments::mark_attached(&text, &kind, &name)
        }),
        "asked" => run(args, |(text,): (String,)| attachments::asked(&text)),
        // tv
        "shell_quote" => run(args, |(s,): (String,)| tv::shell_quote(&s)),
        "tv_addresses" => run(args, |(host,): (String,)| tv::tv_addresses(&host)),
        "norm_mac" => run(args, |(raw,): (String,)| tv::norm_mac(&raw)),
        "mac_from_ip_link" => run(args, |(text,): (String,)| tv::mac_from_ip_link(&text)),
        "resolve_package" => run(args, |(listing, key): (String, String)| {
            tv::resolve_package(&listing, &key)
        }),
        _ => unknown(name),
    }
}
