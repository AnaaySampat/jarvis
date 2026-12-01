//! Retired-model remapping. Port of the logic in `src/brain/modelRemap.ts`, which
//! keeps the table's storage (`modelRemap.test.ts` runs against this).
//!
//! Google retires Gemini model ids on a schedule. Every id this app pins is a time
//! bomb: `gemini-2.0-flash` and `gemini-2.0-flash-lite` both went 404 on 2026-09-22,
//! which benched the whole Gemini tier for a day, pushed 100% of traffic onto Groq,
//! and blew Groq's tokens-per-minute ceiling within a minute — so the user's first
//! symptom was "rate limits ran out" on a phone task, several layers away from the
//! actual cause.
//!
//! Re-pinning a fresh constant just resets the timer. Instead: Google's own 404
//! names the replacement (`errors::retired_model_replacement`), so record it and
//! apply it from then on. This is a self-healing layer, NOT a substitute for keeping
//! the constants current — it only engages after one request has already failed.
//!
//! The table is the stored JSON object's `Object.entries`: `[retired, replacement]`
//! pairs in JavaScript key order. Values are kept as they were stored; only string
//! ones are followed.

use super::wire;
use crate::js;
use serde_json::Value;

/// Guard against a pathological chain (a → b → c → …) and unbounded growth.
pub const MAX_ENTRIES: usize = 24;

/// The id to actually call for `model`, following the recorded chain.
/// Cycle-safe: stops if it revisits an id or runs past the table size.
pub fn live_model_id(table: &[(String, Value)], model: &str) -> String {
    let mut id = model.to_owned();
    let mut seen = vec![id.clone()];
    for _ in 0..MAX_ENTRIES {
        let next = table
            .iter()
            .find(|(k, _)| *k == id)
            .and_then(|(_, v)| v.as_str())
            .filter(|next| !next.is_empty());
        let Some(next) = next else {
            break;
        };
        if seen.iter().any(|s| s == next) {
            break;
        }
        seen.push(next.to_owned());
        id = next.to_owned();
    }
    id
}

/// Remember that `from` is retired in favour of `to`: the table to store, or `None`
/// when nothing changes (a blank id, a self-map, or already recorded). The oldest
/// entries beyond [`MAX_ENTRIES`] are dropped.
pub fn record_remap(
    table: Vec<(String, Value)>,
    from: &str,
    to: &str,
) -> Option<Vec<(String, Value)>> {
    let (a, b) = (js::trim(from), js::trim(to));
    if a.is_empty() || b.is_empty() || a == b {
        return None;
    }
    let mut table = table;
    match table.iter_mut().find(|(k, _)| k == a) {
        Some((_, current)) if current.as_str() == Some(b) => return None,
        Some((_, current)) => *current = Value::String(b.to_owned()),
        None => table.push((a.to_owned(), Value::String(b.to_owned()))),
    }
    // Oldest-first trim, in the order the stored object lists its keys.
    let mut table = wire::object_order(table);
    let excess = table.len().saturating_sub(MAX_ENTRIES);
    table.drain(..excess);
    Some(table)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(table: &mut Vec<(String, Value)>, from: &str, to: &str) {
        if let Some(next) = record_remap(table.clone(), from, to) {
            *table = next;
        }
    }

    #[test]
    fn substitutes_and_follows_chains() {
        let mut table = Vec::new();
        assert_eq!(
            live_model_id(&table, "gemini-3.6-flash"),
            "gemini-3.6-flash"
        );
        record(&mut table, "gemini-2.0-flash", "gemini-3.6-flash");
        assert_eq!(
            live_model_id(&table, "gemini-2.0-flash"),
            "gemini-3.6-flash"
        );
        record(&mut table, "a-1", "a-2");
        record(&mut table, "a-2", "a-3");
        assert_eq!(live_model_id(&table, "a-1"), "a-3");
    }

    #[test]
    fn stops_on_a_cycle() {
        let mut table = Vec::new();
        record(&mut table, "x-1", "x-2");
        record(&mut table, "x-2", "x-1");
        assert!(["x-1", "x-2"].contains(&live_model_id(&table, "x-1").as_str()));
    }

    #[test]
    fn ignores_blank_and_self_maps_and_repeats() {
        assert_eq!(record_remap(Vec::new(), "same", " same "), None);
        assert_eq!(record_remap(Vec::new(), "  ", "x"), None);
        let table = vec![("a".to_owned(), Value::String("b".into()))];
        assert_eq!(record_remap(table, "a", "b"), None);
    }

    #[test]
    fn keeps_the_newest_entries() {
        let mut table = Vec::new();
        for i in 0..30 {
            record(&mut table, &format!("m-{i}"), "live");
        }
        assert_eq!(table.len(), MAX_ENTRIES);
        assert_eq!(table.first().map(|(k, _)| k.as_str()), Some("m-6"));
        // Re-pointing an existing entry keeps its place.
        record(&mut table, "m-6", "newer");
        assert_eq!(
            table.first(),
            Some(&("m-6".to_owned(), Value::String("newer".into())))
        );
    }
}
