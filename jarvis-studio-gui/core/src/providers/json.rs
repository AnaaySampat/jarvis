//! Reading and writing JSON the way the TypeScript did.
//!
//! Provider replies are untyped: the TypeScript read them with optional chaining,
//! `typeof` checks and truthiness, and this module gives [`Value`] those same reads
//! ([`Js`]), so each parser here can follow its TypeScript line by line. It also has
//! the two places where JavaScript's spelling of JSON shows: `JSON.parse` ([`parse`])
//! and `JSON.stringify` ([`stringify`], whose number formatting differs from serde's).
//!
//! Key order: JavaScript objects keep insertion order, so the crate enables serde_json's
//! `preserve_order` (Cargo.toml); `objects_keep_their_key_order` below fails if it's lost.

use crate::tools::jsval::number_to_string;
use serde_json::{Map, Value};

/// `String(v)` (shared with the `tools` domain).
pub use crate::tools::jsval::js_string;

/// What a JavaScript `TypeError` became: the reply had a shape the TypeScript couldn't
/// walk (`null.text`, `({}).map`), so the call fails instead of answering.
pub(crate) fn type_error(what: &str) -> String {
    format!("TypeError: {what}")
}

/// JavaScript reads on a JSON value.
pub trait Js {
    /// `v?.key`: the field of an object, absent for anything else; `null` reads as absent
    /// (so `v?.key ?? x` is `v.prop(key).unwrap_or(x)`).
    fn prop(&self, key: &str) -> Option<&Value>;
    /// `Object.hasOwn(v, key) ? v[key] : …`: the field even when it is `null`.
    fn own(&self, key: &str) -> Option<&Value>;
    /// `v?.[i]`: an array element (or an object's `"i"` key); `null` reads as absent.
    fn at(&self, i: usize) -> Option<&Value>;
    /// `if (v)`: JavaScript truthiness.
    fn truthy(&self) -> bool;
}

impl Js for Value {
    fn prop(&self, key: &str) -> Option<&Value> {
        self.own(key).filter(|v| !v.is_null())
    }

    fn own(&self, key: &str) -> Option<&Value> {
        self.as_object().and_then(|o| o.get(key))
    }

    fn at(&self, i: usize) -> Option<&Value> {
        match self {
            Value::Array(items) => items.get(i),
            Value::Object(o) => o.get(&i.to_string()),
            _ => None,
        }
        .filter(|v| !v.is_null())
    }

    fn truthy(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
            Value::String(s) => !s.is_empty(),
            Value::Array(_) | Value::Object(_) => true,
        }
    }
}

/// `JSON.parse(text)`, or `None` where it would throw.
///
/// serde_json is slightly stricter than V8 at the edges (a number beyond `f64`, which
/// V8 reads as `Infinity`; a lone surrogate escape; nesting past 128 levels): those
/// read as malformed here. None of them is a JSON object a model would send.
pub fn parse(text: &str) -> Option<Value> {
    serde_json::from_str(text).ok()
}

/// `{}`.
pub fn empty_object() -> Value {
    Value::Object(Map::new())
}

/// `JSON.stringify(v)`, character for character: no whitespace, keys in order, strings
/// escaped as V8 does, and numbers spelled as JavaScript spells them (`1e+21`, `0.000001`).
pub fn stringify(v: &Value) -> String {
    let mut out = String::new();
    write_json(v, &mut out);
    out
}

fn write_json(v: &Value, out: &mut String) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            out.push_str(&n.as_f64().map_or_else(|| n.to_string(), number_to_string))
        }
        Value::String(s) => write_string(s, out),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        Value::Object(fields) => {
            out.push('{');
            for (i, (key, item)) in fields.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_string(key, out);
                out.push(':');
                write_json(item, out);
            }
            out.push('}');
        }
    }
}

/// serde_json escapes strings exactly as `JSON.stringify` does (`\"`, `\\`, the short
/// forms `\b \t \n \f \r`, `\u00xx` in lower case for the other controls, nothing else).
fn write_string(s: &str, out: &mut String) {
    match serde_json::to_string(s) {
        Ok(quoted) => out.push_str(&quoted),
        // Serialising a &str can't fail; keep the output well-formed regardless.
        Err(_) => out.push_str("\"\""),
    }
}

/// `v.includes(needle)` where `v` held a list of strings: an array's element, or — the
/// same call on a string — a substring. Anything else has no `includes` (a `TypeError`).
pub fn includes(v: &Value, needle: &str) -> Result<bool, String> {
    match v {
        Value::Array(items) => Ok(items.iter().any(|item| item.as_str() == Some(needle))),
        Value::String(s) => Ok(s.contains(needle)),
        _ => Err(type_error("includes is not a function")),
    }
}

/// `for (const x of v)` over a list: an array's items. A string iterates characters,
/// which none of the callers can read anything from, so it is an empty list here.
pub fn iterate<'a>(v: Option<&'a Value>, what: &str) -> Result<&'a [Value], String> {
    match v {
        None => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        Some(Value::String(_)) => Ok(&[]),
        Some(_) => Err(type_error(&format!("{what} is not iterable"))),
    }
}

/// `x.prop` on a list item: `null.prop` throws in JavaScript.
pub fn item<'a>(v: &'a Value, what: &str) -> Result<&'a Value, String> {
    if v.is_null() {
        Err(type_error(&format!("{what} is null")))
    } else {
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn objects_keep_their_key_order() {
        // The crate's serde_json must run with `preserve_order` (Cargo.toml).
        let v = parse(r#"{"b":1,"a":2,"c":{"z":0,"y":1}}"#).unwrap();
        assert_eq!(stringify(&v), r#"{"b":1,"a":2,"c":{"z":0,"y":1}}"#);
        let through_bridge = crate::bridge::call("core.echo", json!([v])).unwrap();
        assert_eq!(
            stringify(&through_bridge),
            r#"{"b":1,"a":2,"c":{"z":0,"y":1}}"#
        );
        // A repeated key keeps its first place and its last value, as JSON.parse does.
        assert_eq!(
            stringify(&parse(r#"{"a":1,"b":2,"a":3}"#).unwrap()),
            r#"{"a":3,"b":2}"#
        );
    }

    #[test]
    fn stringify_matches_json_stringify() {
        let v =
            parse(r#"{"s":"a\"b\\c\n\u0001\u007f/é ","n":[1,2.50,-0,1e21,null,true]}"#).unwrap();
        assert_eq!(
            stringify(&v),
            "{\"s\":\"a\\\"b\\\\c\\n\\u0001\u{7f}/é\u{2028}\",\"n\":[1,2.5,0,1e+21,null,true]}"
        );
    }

    #[test]
    fn reads_like_optional_chaining() {
        let v = json!({"a": null, "b": [null, {"c": 1}], "0": "zero"});
        assert_eq!(v.prop("a"), None);
        assert_eq!(v.own("a"), Some(&Value::Null));
        assert_eq!(v.prop("b").and_then(|b| b.at(0)), None);
        assert_eq!(
            v.prop("b").and_then(|b| b.at(1)).and_then(|x| x.prop("c")),
            Some(&json!(1))
        );
        assert_eq!(v.at(0), Some(&json!("zero")));
        assert_eq!(json!("text").prop("length"), None);
        assert!(!json!("").truthy() && !json!(0).truthy() && json!([]).truthy());
    }
}
