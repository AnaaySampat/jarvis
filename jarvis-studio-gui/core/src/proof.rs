//! Receipts, shareable replays and lessons. The app owns the stores and the clock.

pub mod ledger;
pub mod lessons;
pub mod replay;

use crate::bridge::{run, unknown, CoreError};
use crate::{js, tools::jsval::is_safe_integer};
use serde::de::DeserializeOwned;
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "note" => run(args, |(old, add, now)| ledger::note(old, add, now)),
        "scorecard" => run(args, |(rows, now)| ledger::scorecard(rows, now)),
        "usual_time" => run(args, |(rows, app, action, now)| {
            ledger::usual_time(rows, app, action, now)
        }),
        "order_routes" => run(args, |(routes, rows, action, avoid, now)| {
            ledger::order_routes(routes, rows, action, avoid, now)
        }),
        "scrub_case" => run(args, |(turn, names)| replay::scrub_case(turn, names)),
        "lessons_prompt" => run(args, |(failures, active, now)| {
            lessons::lessons_prompt(failures, active, now)
        }),
        "lessons_read" => run(args, |(text, failures, active, now)| {
            lessons::lessons_read(text, failures, active, now)
        }),
        "lessons_apply" => run(args, |(rows, scope)| lessons::lessons_apply(rows, scope)),
        _ => unknown(name),
    }
}

// Deserialize separately: a damaged entry mustn't hide its neighbours. Serde also
// accepts positional arrays for structs, which have no meaning in these stores.
fn rows<T: DeserializeOwned>(list: Value) -> impl Iterator<Item = T> {
    let items = match list {
        Value::Array(items) => items,
        _ => vec![],
    };
    items
        .into_iter()
        .filter(Value::is_object)
        .filter_map(|v| serde_json::from_value(v).ok())
}

fn timestamp(now: &Value) -> Option<u64> {
    now.as_f64()
        .filter(|n| is_safe_integer(*n) && *n >= 0.0)
        .map(|n| n as u64)
}

fn identifiers(app: &str, action: &str, route: &str) -> bool {
    (app.is_empty()
        || js::test(r"^[\p{L}\p{M}\d_.-]+( [\p{L}\p{M}\d_.-]+)*$", "", app)
            && js::utf16_len(app) <= 128)
        && js::test(r"^[\w.-]{1,128}$", "", action)
        && (route.is_empty()
            || js::test(r"^[\w.-]+/[\w.:+-]+(/[\w.:+-]+)*$", "", route)
                && js::utf16_len(route) <= 256)
}

fn cause(value: &str) -> bool {
    matches!(value, "" | "model" | "screen" | "network" | "tool")
}
