//! The `content` domain: how text is formatted for the screen and the speaker, the
//! weather-code table, attached files, artifacts, and the TV's pure text helpers.
//! Operations are called as `"content.<name>"` (see `bridge::call`).
//!
//! * [`formatting`] — inline Markdown, pipe tables, document blocks, text for TTS
//! * [`weather`] — WMO weather codes and the wind/temperature unit a region reads
//! * [`attachments`] — which files can be attached, and the note the model gets
//! * [`artifacts`] — writer prompts, reply clean-up, printable HTML, file names
//! * [`tv`] — shell quoting, addresses, MACs, share links, Netflix page data

pub mod artifacts;
pub mod attachments;
pub mod formatting;
pub mod tv;
pub mod weather;

use crate::bridge::{run, unknown, CoreError};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        // formatting
        "inline_markdown_segments" => run(args, |(t,): (String,)| {
            formatting::inline_markdown_segments(&t)
        }),
        "split_markdown_tables" => run(args, |(t,): (String,)| {
            formatting::split_markdown_tables(&t)
        }),
        "document_blocks" => run(args, |(t,): (String,)| formatting::document_blocks(&t)),
        "strip_markdown_for_speech" => run(args, |(t,): (String,)| {
            formatting::strip_markdown_for_speech(&t)
        }),
        // weather
        "wmo" => run(args, |(code,): (Option<f64>,)| weather::wmo(code)),
        "temp_unit" => run(args, |(region,): (Option<String>,)| {
            weather::temp_unit(region.as_deref())
        }),
        "wind_unit" => run(args, |(region,): (Option<String>,)| {
            weather::wind_unit(region.as_deref())
        }),
        // attachments
        "file_kind" => run(args, |(name, mime): (String, String)| {
            attachments::file_kind(&name, &mime)
        }),
        "text_file" => run(args, |(name, raw, cap): (String, String, usize)| {
            attachments::text_file(&name, &raw, cap)
        }),
        "file_note" => run(args, |(file, cap): (attachments::AttachedFile, usize)| {
            attachments::file_note(&file, cap)
        }),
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
        "receipt_of" => run(args, |(summary,): (String,)| {
            artifacts::receipt_of(&summary)
        }),
        "document_html" => run(args, |(title, markdown): (String, String)| {
            artifacts::document_html(&title, &markdown)
        }),
        "artifact_file_name" => run(args, |(a,): (artifacts::NamedArtifact,)| {
            artifacts::file_name(&a)
        }),
        "runnable_page" => run(args, |(html,): (String,)| artifacts::runnable_page(&html)),
        // tv
        "shell_quote" => run(args, |(s,): (String,)| tv::shell_quote(&s)),
        "tv_addresses" => run(args, |(host,): (String,)| tv::tv_addresses(&host)),
        "norm_mac" => run(args, |(raw,): (String,)| tv::norm_mac(&raw)),
        "mac_from_ip_link" => run(args, |(text,): (String,)| tv::mac_from_ip_link(&text)),
        "link_seconds" => run(args, |(raw,): (String,)| tv::link_seconds(&raw)),
        "link_url" => run(args, |(link,): (tv::MediaLink,)| tv::link_url(&link)),
        "clock" => run(args, |(seconds,): (f64,)| tv::clock(seconds)),
        "is_package" => run(args, |(s,): (String,)| tv::is_package(&s)),
        "resolve_package" => run(args, |(listing, key): (String, String)| {
            tv::resolve_package(&listing, &key)
        }),
        "js_unescape" => run(args, |(s,): (String,)| tv::js_unescape(&s)),
        "netflix_title_in" => run(args, |(html, id): (String, String)| {
            tv::netflix_title_in(&html, &id)
        }),
        "title_name_in" => run(args, |(html, id): (String, String)| {
            tv::title_name_in(&html, &id)
        }),
        "find_episode" => run(
            args,
            |(html, season, episode): (String, Option<f64>, Option<f64>)| {
                tv::find_episode(&html, season, episode)
            },
        ),
        _ => unknown(name),
    }
}
