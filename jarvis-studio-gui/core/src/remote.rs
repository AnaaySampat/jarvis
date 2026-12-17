//! The `remote` domain: decisions about what the paired devices send this phone.
//! Operations are called as `"remote.<name>"` (see `bridge::call`).
//!
//! * [`pc_tools`] — the PC's read-only tools (MASTERPLAN idea 12, contract
//!   `contracts/pc-tools-v1`): is a signed listing well formed and bound to the pinned PC,
//!   which of its tools may the phone use, do a call's arguments fit the advertised schema,
//!   is a cached listing still fresh, and the fenced, capped text a result becomes.
//!
//! * [`cast`] — Google Cast and "put this on the TV" (devices-v1): a link out of untrusted
//!   text, which YouTube video a link is, what a link is and which Cast receiver plays it,
//!   what "this" is, and whether the ADB TV or the Cast device gets it. The facade is
//!   `src/brain/remote/cast.ts`; the Cast protocol itself is native (`CastClient.kt`).
//!
//! Born here, not ported. The facade is `src/brain/remote/pcTools.ts`, which keeps the
//! effects: the link, the clock, storage, the SHA-256 digest and the native signature check.

pub mod cast;
pub mod pc_tools;

use crate::bridge::{run, unknown, CoreError};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "check_listing" => run(args, |(data, expect): (Value, pc_tools::ListingExpect)| {
            pc_tools::check_listing(&data, &expect)
        }),
        "listing_fresh" => run(args, |(fetched, issued, now): (f64, f64, f64)| {
            pc_tools::listing_fresh(fetched, issued, now)
        }),
        "check_call" => run(args, |(tool, text): (Value, String)| {
            pc_tools::check_call(&tool, &text)
        }),
        "read_result" => run(args, |(data, expect): (Value, pc_tools::CallExpect)| {
            pc_tools::read_result(&data, &expect)
        }),
        "tools_brief" => run(args, |(tools,): (Vec<Value>,)| {
            pc_tools::tools_brief(&tools)
        }),
        "tools_note" => run(
            args,
            |(tools, listing_id, revision): (Vec<Value>, String, u64)| {
                pc_tools::tools_note(&tools, &listing_id, revision)
            },
        ),
        "cast_urls_in" => run(args, |(text, limit): (String, usize)| {
            cast::urls_in(&text, limit)
        }),
        "cast_youtube_id" => run(args, |(url,): (String,)| cast::youtube_id(&url)),
        "cast_media_kind" => run(args, |(url, hint): (String, String)| {
            cast::media_kind(&url, &hint)
        }),
        "cast_plan" => run(args, |(url, hint): (String, String)| {
            cast::cast_plan(&url, &hint)
        }),
        "cast_pick_this" => run(args, |(sources,): (cast::ThisSources,)| {
            cast::pick_this(&sources)
        }),
        "cast_choose_route" => run(
            args,
            |(has_adb, cast_name, device): (bool, String, String)| {
                cast::choose_route(has_adb, &cast_name, &device)
            },
        ),
        _ => unknown(name),
    }
}
