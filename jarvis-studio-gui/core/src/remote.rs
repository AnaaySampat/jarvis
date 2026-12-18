//! The `remote` domain: decisions about what the paired devices send this phone.
//! Operations are called as `"remote.<name>"` (see `bridge::call`).
//!
//! * [`pc_tools`] — the PC's read-only tools (MASTERPLAN idea 12, contract
//!   `contracts/pc-tools-v1`): is a signed listing well formed and bound to the pinned PC,
//!   which of its tools may the phone use, do a call's arguments fit the advertised schema,
//!   is a cached listing still fresh, and the fenced, capped text a result becomes.
//!
//! * [`devices`] — phone, PC and TV as one (MASTERPLAN idea 12, contract
//!   `contracts/devices-v1`): every devices-v1 message checked against its schema, what the
//!   phone accepts (hand-offs, files) and sends, presence in words, cross-device plans
//!   checked whole before they run. Facade: `src/brain/remote/devices.ts`.
//! * [`cast`] — Google Cast and "put this on the TV" (devices-v1): a link out of untrusted
//!   text, which YouTube video a link is, what a link is and which Cast receiver plays it,
//!   what "this" is, and whether the ADB TV or the Cast device gets it. The facade is
//!   `src/brain/remote/cast.ts`; the Cast protocol itself is native (`CastClient.kt`).
//! * [`mcp`] — MCP on the phone (MASTERPLAN idea 12, later step): which of the user's MCP
//!   server addresses may be used, reading Streamable HTTP answers down to their JSON-RPC
//!   response, which tools a server lends (and which are reads and which may change
//!   something), a call's arguments, and the fenced, capped text a result becomes. Its
//!   operations are named `remote.mcp_*`; the facade is `src/brain/remote/mcp.ts`.
//!
//! Born here, not ported. The facade is `src/brain/remote/pcTools.ts`, which keeps the
//! effects: the link, the clock, storage, the SHA-256 digest and the native signature check.

pub mod cast;
pub mod devices;
pub mod mcp;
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
        "tools_summary" => run(args, |(tools,): (Vec<Value>,)| {
            pc_tools::tools_summary(&tools)
        }),
        "tools_note" => run(
            args,
            |(tools, listing_id, revision): (Vec<Value>, String, u64)| {
                pc_tools::tools_note(&tools, &listing_id, revision)
            },
        ),
        "check_device_message" => run(args, |(schema, data): (String, Value)| {
            devices::check_message(&schema, &data)
        }),
        "check_device_incoming" => run(args, |(event, data): (String, Value)| {
            devices::check_incoming(&event, &data)
        }),
        "receive_manifest" => run(args, |(offer, now): (Value, f64)| {
            devices::receive_manifest(&offer, now)
        }),
        "check_chunk" => run(args, |(chunk, expect): (Value, devices::ChunkExpect)| {
            devices::check_chunk(&chunk, &expect)
        }),
        "serve_fetch" => run(
            args,
            |(fetch, registered, now): (Value, Option<devices::Registered>, f64)| {
                devices::serve_fetch(&fetch, registered.as_ref(), now)
            },
        ),
        "safe_filename" => run(args, |(name,): (String,)| devices::safe_filename(&name)),
        "handoff_offer" => run(args, |(input,): (devices::HandoffIn,)| {
            devices::handoff_offer(&input)
        }),
        "offer_manifest" => run(args, |(input,): (devices::OfferIn,)| {
            devices::offer_manifest(&input)
        }),
        "extract_url" => run(args, |(text,): (String,)| devices::extract_url(&text)),
        "incoming_handoff" => run(args, |(offer, on): (Value, bool)| {
            devices::incoming_handoff(&offer, on)
        }),
        "handoff_reply" => run(args, |(result, kind): (Value, String)| {
            devices::handoff_reply(&result, &kind)
        }),
        "done_reply" => run(args, |(done, name): (Value, String)| {
            devices::done_reply(&done, &name)
        }),
        "node_view" => run(args, |(node, seen, now, up): (Value, f64, f64, bool)| {
            devices::node_view(&node, seen, now, up)
        }),
        "devices_note" => run(args, |(lines,): (Vec<devices::DeviceLine>,)| {
            devices::devices_note(&lines)
        }),
        "check_plan" => run(args, |(steps, facts): (String, devices::PlanFacts)| {
            devices::check_plan(&steps, &facts)
        }),
        "plan_report" => run(
            args,
            |(outline, outcomes): (Vec<String>, Vec<devices::StepOutcome>)| {
                devices::plan_report(&outline, &outcomes)
            },
        ),
        "recent_files" => run(args, |(text,): (String,)| devices::recent_files(&text)),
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
        // MCP on the phone (mcp.rs).
        "mcp_check_server" => run(args, |(label, url): (String, mcp::UrlParts)| {
            mcp::check_server(&label, &url)
        }),
        "mcp_read_body" => run(
            args,
            |(status, content_type, body, request_id): (u16, String, String, String)| {
                mcp::read_body(status, &content_type, &body, &request_id)
            },
        ),
        "mcp_read_initialize" => run(
            args,
            |(response, session, label): (Value, String, String)| {
                mcp::read_initialize(&response, &session, &label)
            },
        ),
        "mcp_read_tools_page" => run(args, |(response, label): (Value, String)| {
            mcp::read_tools_page(&response, &label)
        }),
        "mcp_sanitize_tools" => run(args, |(tools,): (Vec<Value>,)| mcp::sanitize_tools(&tools)),
        "mcp_check_call" => run(args, |(tool, text): (mcp::McpTool, String)| {
            mcp::check_call(&tool, &text)
        }),
        "mcp_call_summary" => run(args, |(tool, arguments): (mcp::McpTool, Value)| {
            mcp::call_summary(&tool, &arguments)
        }),
        "mcp_read_call" => run(args, |(response, expect): (Value, mcp::CallExpect)| {
            mcp::read_call(&response, &expect)
        }),
        "mcp_call_failure" => run(
            args,
            |(status, timed_out, reason, expect): (u16, bool, String, mcp::CallExpect)| {
                mcp::call_failure(status, timed_out, &reason, &expect)
            },
        ),
        "mcp_tools_brief" => run(args, |(servers,): (Vec<mcp::BriefServer>,)| {
            mcp::tools_brief(&servers)
        }),
        "mcp_tools_note" => run(args, |(label, tools): (String, Vec<mcp::McpTool>)| {
            mcp::tools_note(&label, &tools)
        }),
        "mcp_tools_summary" => run(args, |(label, tools): (String, Vec<mcp::McpTool>)| {
            mcp::tools_summary(&label, &tools)
        }),
        _ => unknown(name),
    }
}
