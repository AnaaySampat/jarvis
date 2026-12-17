//! The `remote` domain: decisions about what the paired devices send this phone.
//! Operations are called as `"remote.<name>"` (see `bridge::call`).
//!
//! * [`pc_tools`] — the PC's read-only tools (MASTERPLAN idea 12, contract
//!   `contracts/pc-tools-v1`): is a signed listing well formed and bound to the pinned PC,
//!   which of its tools may the phone use, do a call's arguments fit the advertised schema,
//!   is a cached listing still fresh, and the fenced, capped text a result becomes.
//!
//! * [`mcp`] — MCP on the phone (MASTERPLAN idea 12, later step): which of the user's MCP
//!   server addresses may be used, reading Streamable HTTP answers down to their JSON-RPC
//!   response, which tools a server lends (and which are reads and which may change
//!   something), a call's arguments, and the fenced, capped text a result becomes. Its
//!   operations are named `remote.mcp_*`; the facade is `src/brain/remote/mcp.ts`.
//!
//! Born here, not ported. The facade is `src/brain/remote/pcTools.ts`, which keeps the
//! effects: the link, the clock, storage, the SHA-256 digest and the native signature check.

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
        "tools_note" => run(
            args,
            |(tools, listing_id, revision): (Vec<Value>, String, u64)| {
                pc_tools::tools_note(&tools, &listing_id, revision)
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
        _ => unknown(name),
    }
}
