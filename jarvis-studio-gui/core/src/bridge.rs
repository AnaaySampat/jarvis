//! The single entry point into the core: `op name + JSON arguments → JSON result`.
//!
//! The WebAssembly ABI (`wasm.rs`) and any native caller go through [`call`] /
//! [`call_json`]. Domains are tried in a fixed order; each answers `None` for a
//! name it doesn't own.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;

/// A failed call: unknown operation, arguments of the wrong shape, or a domain error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoreError(pub String);

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for CoreError {}

/// The answer for an operation name a domain doesn't have.
pub(crate) fn unknown(op: &str) -> Result<Value, CoreError> {
    Err(CoreError(format!("unknown operation: {op}")))
}

/// Run `f` on `args` decoded as `A` (a tuple, decoded from the JSON argument array)
/// and encode its answer. Domain `dispatch` arms are one line each with this.
pub(crate) fn run<A, R, F>(args: Value, f: F) -> Result<Value, CoreError>
where
    A: DeserializeOwned,
    R: Serialize,
    F: FnOnce(A) -> R,
{
    let decoded: A =
        serde_json::from_value(args).map_err(|e| CoreError(format!("bad arguments: {e}")))?;
    serde_json::to_value(f(decoded)).map_err(|e| CoreError(format!("unencodable result: {e}")))
}

/// Like [`run`] for operations that can refuse their input.
#[allow(dead_code)] // first user arrives with the domain ports
pub(crate) fn try_run<A, R, F>(args: Value, f: F) -> Result<Value, CoreError>
where
    A: DeserializeOwned,
    R: Serialize,
    F: FnOnce(A) -> Result<R, String>,
{
    let decoded: A =
        serde_json::from_value(args).map_err(|e| CoreError(format!("bad arguments: {e}")))?;
    let out = f(decoded).map_err(CoreError)?;
    serde_json::to_value(out).map_err(|e| CoreError(format!("unencodable result: {e}")))
}

/// Call one operation by its dotted name (`"<domain>.<function>"`). `args` is the
/// JSON array of its arguments. The domain prefix picks the module; the module's
/// `dispatch` picks the function.
pub fn call(op: &str, args: Value) -> Result<Value, CoreError> {
    let Some((domain, name)) = op.split_once('.') else {
        return unknown(op);
    };
    let answer = match domain {
        "core" => meta(name, args),
        "background" => background::dispatch(name, args),
        "policy" => policy::dispatch(name, args),
        "proof" => proof::dispatch(name, args),
        "routing" => routing::dispatch(name, args),
        "language" => language::dispatch(name, args),
        "tools" => tools::dispatch(name, args),
        "memory" => memory::dispatch(name, args),
        "content" => content::dispatch(name, args),
        "providers" => providers::dispatch(name, args),
        "info" => info::dispatch(name, args),
        "remote" => remote::dispatch(name, args),
        "schedule" => schedule::dispatch(name, args),
        "hud" => hud::dispatch(name, args),
        "notice" => notice::dispatch(name, args),
        "pet" => pet::dispatch(name, args),
        "setup" => setup::dispatch(name, args),
        "study" => study::dispatch(name, args),
        "voice" => voice::dispatch(name, args),
        _ => return unknown(op),
    };
    // Domains report a miss by their local name; report the full one.
    answer.map_err(|e| match e.0.strip_prefix("unknown operation: ") {
        Some(_) => CoreError(format!("unknown operation: {op}")),
        None => e,
    })
}

use crate::{
    background, content, hud, info, language, memory, notice, pet, policy, proof, providers,
    remote, routing, schedule, setup, study, tools, voice,
};

/// Operations about the core itself.
fn meta(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "version" => Ok(Value::String(env!("CARGO_PKG_VERSION").to_string())),
        // Returns its argument unchanged: the bridge's own round-trip check.
        "echo" => run(args, |(v,): (Value,)| v),
        _ => unknown(name),
    }
}

#[derive(Deserialize)]
struct Request {
    op: String,
    #[serde(default)]
    args: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Response {
    Ok(Value),
    Err(String),
}

/// The byte-level form the WebAssembly ABI uses: `{"op": "...", "args": [...]}` in,
/// `{"ok": value}` or `{"err": "message"}` out. Never panics on bad input.
pub fn call_json(request: &[u8]) -> Vec<u8> {
    let response = match serde_json::from_slice::<Request>(request) {
        Ok(req) => {
            let args = if req.args.is_null() {
                Value::Array(vec![])
            } else {
                req.args
            };
            match call(&req.op, args) {
                Ok(v) => Response::Ok(v),
                Err(e) => Response::Err(e.0),
            }
        }
        Err(e) => Response::Err(format!("bad request: {e}")),
    };
    serde_json::to_vec(&response).unwrap_or_else(|_| br#"{"err":"unencodable response"}"#.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn text(bytes: Vec<u8>) -> String {
        String::from_utf8(bytes).unwrap_or_default()
    }

    #[test]
    fn unknown_operations_are_an_error_not_a_panic() {
        assert_eq!(
            text(call_json(br#"{"op":"nope.nothing","args":[]}"#)),
            r#"{"err":"unknown operation: nope.nothing"}"#
        );
    }

    #[test]
    fn malformed_requests_are_an_error_not_a_panic() {
        assert!(text(call_json(b"not json")).starts_with(r#"{"err":"bad request"#));
        assert!(
            text(call_json(br#"{"op":"policy.model_class_for","args":[1]}"#))
                .starts_with(r#"{"err":"bad arguments"#)
        );
    }

    #[test]
    fn answers_are_wrapped_in_ok() {
        assert_eq!(
            call("policy.model_class_for", json!(["gemini-2.5-pro"])),
            Ok(json!("very-smart"))
        );
        assert_eq!(
            text(call_json(br#"{"op":"core.version"}"#)),
            format!(r#"{{"ok":"{}"}}"#, env!("CARGO_PKG_VERSION"))
        );
    }
}
