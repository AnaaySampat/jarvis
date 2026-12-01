//! JavaScript value semantics the routing domain needs and [`crate::js`] doesn't have
//! (yet): numbers that JSON can't carry, `Number(string)`, `String(number)`,
//! `Math.round/max/min`, JavaScript object key order, an insertion-ordered map, and
//! an order-preserving JSON reader. All general-purpose — candidates for `js.rs`.

use crate::js;
use regex::Regex;
use serde::de::{self, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;

// ── Numbers ──────────────────────────────────────────────────────────────────

/// A JavaScript number on the JSON wire.
///
/// JSON has no `NaN` or `±Infinity` (`JSON.stringify` turns them into `null`), yet
/// the quota book can hold them: a `retry-after` of 400 digits is `Infinity` seconds.
/// So a non-finite value travels as the string `String(n)` gives (`"NaN"`,
/// `"Infinity"`, `"-Infinity"`), and the TypeScript side turns it back with
/// `Number(v)`. A `null` reads as `NaN`, the value `JSON.stringify` dropped — never
/// an error, so a stray non-finite number can't make every later call fail.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Default)]
pub struct JsNum(pub f64);

impl JsNum {
    /// JavaScript truthiness: everything but `0`, `-0` and `NaN`.
    pub fn truthy(self) -> bool {
        self.0 != 0.0 && !self.0.is_nan()
    }
}

impl From<f64> for JsNum {
    fn from(n: f64) -> Self {
        JsNum(n)
    }
}

impl Serialize for JsNum {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        if self.0.is_finite() {
            s.serialize_f64(self.0)
        } else {
            s.serialize_str(&number_to_string(self.0))
        }
    }
}

impl<'de> Deserialize<'de> for JsNum {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = JsNum;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str(r#"a number, "NaN", "Infinity" or "-Infinity""#)
            }
            fn visit_f64<E>(self, v: f64) -> Result<JsNum, E> {
                Ok(JsNum(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<JsNum, E> {
                Ok(JsNum(v as f64))
            }
            fn visit_u64<E>(self, v: u64) -> Result<JsNum, E> {
                Ok(JsNum(v as f64))
            }
            fn visit_unit<E>(self) -> Result<JsNum, E> {
                Ok(JsNum(f64::NAN))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<JsNum, E> {
                match v {
                    "NaN" => Ok(JsNum(f64::NAN)),
                    "Infinity" => Ok(JsNum(f64::INFINITY)),
                    "-Infinity" => Ok(JsNum(f64::NEG_INFINITY)),
                    _ => Err(E::invalid_value(de::Unexpected::Str(v), &self)),
                }
            }
        }
        d.deserialize_any(V)
    }
}

/// `Math.max(a, b)`: `NaN` if either is (Rust's `f64::max` ignores a `NaN`).
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// `Math.min(a, b)`: `NaN` if either is.
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// `Math.round(x)`: the nearest integer, ties toward +∞ (`f64::round` goes away
/// from zero, so `-2.5` would give `-3` where JavaScript says `-2`).
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let floor = x.floor();
    if x - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// `Number(s)` for a string (ECMAScript StringToNumber): trimmed; empty is `0`;
/// decimal with optional sign and exponent, `Infinity`, or an unsigned `0x`/`0o`/`0b`
/// integer; anything else is `NaN`.
pub fn string_to_number(s: &str) -> f64 {
    let text = js::trim(s);
    if text.is_empty() {
        return 0.0;
    }
    if let Some(n) = radix_integer(text) {
        return n;
    }
    let (sign, body) = if let Some(rest) = text.strip_prefix('-') {
        (-1.0, rest)
    } else {
        (1.0, text.strip_prefix('+').unwrap_or(text))
    };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    // Rust's float grammar is JavaScript's decimal one plus inf/nan words, which
    // this check rules out. Its parse is correctly rounded, as Number() is.
    if !js::test(r"^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$", "", body) {
        return f64::NAN;
    }
    body.parse::<f64>().map_or(f64::NAN, |v| sign * v)
}

fn radix_integer(text: &str) -> Option<f64> {
    let mut chars = text.chars();
    if chars.next() != Some('0') {
        return None;
    }
    let radix = match chars.next()? {
        'x' | 'X' => 16,
        'o' | 'O' => 8,
        'b' | 'B' => 2,
        _ => return None,
    };
    let digits = chars.as_str();
    if digits.is_empty() {
        return Some(f64::NAN);
    }
    // Exact in u128, rounded once on conversion; beyond 128 bits, approximate.
    let mut exact: Option<u128> = Some(0);
    let mut approx = 0.0f64;
    for c in digits.chars() {
        let Some(d) = c.to_digit(radix) else {
            return Some(f64::NAN);
        };
        exact = exact
            .and_then(|v| v.checked_mul(u128::from(radix)))
            .and_then(|v| v.checked_add(u128::from(d)));
        approx = approx * f64::from(radix) + f64::from(d);
    }
    Some(exact.map_or(approx, |v| v as f64))
}

/// `String(n)` for a number (ECMAScript Number::toString): the shortest digits that
/// round-trip, in plain notation from 1e-6 up to 1e21 and exponent notation outside
/// (`1e+21`, `1e-7`); `-0` is `"0"`.
pub fn number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    let sign = if x < 0.0 { "-" } else { "" };
    // `{:e}` prints the shortest round-trip digits, as JavaScript does: "1.2345e-7".
    let sci = format!("{:e}", x.abs());
    let (mantissa, exponent) = sci.split_once('e').unwrap_or((sci.as_str(), "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i64;
    // x = 0.d₁d₂…d_k × 10^n
    let n = exponent.parse::<i64>().unwrap_or(0) + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        let (int, frac) = digits.split_at(n as usize);
        format!("{int}.{frac}")
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let e_sign = if e >= 0 { "+" } else { "-" };
        let (first, rest) = digits.split_at(1);
        let frac = if rest.is_empty() {
            String::new()
        } else {
            format!(".{rest}")
        };
        format!("{first}{frac}e{e_sign}{}", e.abs())
    };
    format!("{sign}{body}")
}

// ── Strings and keys ─────────────────────────────────────────────────────────

/// A string as `JSON.stringify` writes it.
pub fn push_json_string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// A canonical array-index key ("0", "17", never "017"): JavaScript objects list
/// these first, in numeric order, before every other key in insertion order.
fn array_index(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    key.parse::<u32>().ok().filter(|&i| i != u32::MAX)
}

/// Reorder `(key, value)` pairs the way a JavaScript object enumerates its keys
/// (`Object.keys`, `JSON.stringify`): array indices ascending, then the rest in
/// insertion order.
pub fn object_order<K: AsRef<str>, T>(entries: Vec<(K, T)>) -> Vec<(K, T)> {
    let (mut indices, rest): (Vec<_>, Vec<_>) = entries
        .into_iter()
        .partition(|(k, _)| array_index(k.as_ref()).is_some());
    indices.sort_by_key(|(k, _)| array_index(k.as_ref()));
    indices.extend(rest);
    indices
}

/// `/src/i` as JavaScript runs it, for a pattern written in lower case: matched on an
/// ASCII-lower-cased copy, so the answers and byte offsets are the original's.
///
/// Without the `u` flag, JavaScript's `i` only pairs ASCII letters with ASCII letters;
/// the regex crate's `(?i)` also folds `ſ` into `s` and the Kelvin sign into `k`.
pub fn captures_ascii_ci<'t>(src: &str, text: &'t str) -> Option<Vec<Option<&'t str>>> {
    let folded = text.to_ascii_lowercase();
    let re: Regex = js::re(src, "");
    let caps = re.captures(&folded)?;
    Some(
        caps.iter()
            .map(|m| m.and_then(|m| text.get(m.range())))
            .collect(),
    )
}

/// `/src/i.test(text)` — see [`captures_ascii_ci`].
pub fn test_ascii_ci(src: &str, text: &str) -> bool {
    js::re(src, "").is_match(&text.to_ascii_lowercase())
}

// ── Ordered data ─────────────────────────────────────────────────────────────

/// A JavaScript `Map<string, T>`: insertion-ordered; `set` on a present key keeps its
/// place, `remove` + `set` moves it to the end.
///
/// On the wire it is an array of `[key, value]` pairs, never an object: the bridge
/// decodes objects into sorted maps, which would lose the order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Table<T>(Vec<(String, T)>);

impl<T> Default for Table<T> {
    fn default() -> Self {
        Table(Vec::new())
    }
}

impl<T> Table<T> {
    /// `map.get(key)`.
    pub fn get(&self, key: &str) -> Option<&T> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// `map.set(key, value)`.
    pub fn set(&mut self, key: String, value: T) {
        match self.0.iter_mut().find(|(k, _)| *k == key) {
            Some((_, slot)) => *slot = value,
            None => self.0.push((key, value)),
        }
    }

    /// `map.delete(key)`, answering the removed value.
    pub fn remove(&mut self, key: &str) -> Option<T> {
        let at = self.0.iter().position(|(k, _)| k == key)?;
        Some(self.0.remove(at).1)
    }

    /// Entries in insertion order.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &T)> {
        self.0.iter().map(|(k, v)| (k.as_str(), v))
    }

    /// Number of entries.
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// True when there are no entries.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl<T> FromIterator<(String, T)> for Table<T> {
    fn from_iter<I: IntoIterator<Item = (String, T)>>(iter: I) -> Self {
        let mut table = Table::default();
        for (k, v) in iter {
            table.set(k, v);
        }
        table
    }
}

/// A parsed JSON value whose objects keep their keys in document order —
/// `serde_json::Value` sorts them, and stored records are written back in the order
/// they were read. Duplicate keys behave as in `JSON.parse`: the first position, the
/// last value.
#[derive(Debug, Clone, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

impl Json {
    /// `value[name]` for an object; `None` for anything else or a missing key.
    pub fn field(&self, name: &str) -> Option<&Json> {
        match self {
            Json::Object(entries) => entries.iter().find(|(k, _)| k == name).map(|(_, v)| v),
            _ => None,
        }
    }

    /// `value && typeof value === "object"`: an object or an array.
    pub fn is_object_like(&self) -> bool {
        matches!(self, Json::Object(_) | Json::Array(_))
    }

    /// `Object.entries(value)` for an object or array (array indices as keys, then
    /// JavaScript key order); empty for anything else.
    pub fn entries(&self) -> Vec<(String, &Json)> {
        match self {
            Json::Object(entries) => {
                object_order(entries.iter().map(|(k, v)| (k.clone(), v)).collect())
            }
            Json::Array(items) => items
                .iter()
                .enumerate()
                .map(|(i, v)| (i.to_string(), v))
                .collect(),
            _ => Vec::new(),
        }
    }

    /// The number, when this is one.
    pub fn as_number(&self) -> Option<f64> {
        match self {
            Json::Number(n) => Some(*n),
            _ => None,
        }
    }
}

impl<'de> Deserialize<'de> for Json {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Json;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_unit<E>(self) -> Result<Json, E> {
                Ok(Json::Null)
            }
            fn visit_bool<E>(self, v: bool) -> Result<Json, E> {
                Ok(Json::Bool(v))
            }
            fn visit_f64<E>(self, v: f64) -> Result<Json, E> {
                Ok(Json::Number(v))
            }
            fn visit_i64<E>(self, v: i64) -> Result<Json, E> {
                Ok(Json::Number(v as f64))
            }
            fn visit_u64<E>(self, v: u64) -> Result<Json, E> {
                Ok(Json::Number(v as f64))
            }
            fn visit_str<E>(self, v: &str) -> Result<Json, E> {
                Ok(Json::String(v.to_owned()))
            }
            fn visit_string<E>(self, v: String) -> Result<Json, E> {
                Ok(Json::String(v))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Json, A::Error> {
                let mut items = Vec::new();
                while let Some(item) = seq.next_element()? {
                    items.push(item);
                }
                Ok(Json::Array(items))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Json, A::Error> {
                let mut entries: Vec<(String, Json)> = Vec::new();
                while let Some((key, value)) = map.next_entry::<String, Json>()? {
                    match entries.iter_mut().find(|(k, _)| *k == key) {
                        Some((_, slot)) => *slot = value,
                        None => entries.push((key, value)),
                    }
                }
                Ok(Json::Object(entries))
            }
        }
        d.deserialize_any(V)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_print_like_javascript() {
        let cases: &[(f64, &str)] = &[
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (1727000120000.0, "1727000120000"),
            (7660.000000000001, "7660.000000000001"),
            (0.1 + 0.2, "0.30000000000000004"),
            (1e21, "1e+21"),
            (123e20, "1.23e+22"),
            (1e20, "100000000000000000000"),
            (0.000001, "0.000001"),
            (1e-7, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e+308"),
            (f64::NAN, "NaN"),
            (f64::NEG_INFINITY, "-Infinity"),
        ];
        for (n, want) in cases {
            assert_eq!(number_to_string(*n), *want, "{n:e}");
        }
    }

    #[test]
    fn strings_read_like_number() {
        let nan = |s: &str| string_to_number(s).is_nan();
        assert_eq!(string_to_number(""), 0.0);
        assert_eq!(string_to_number("  "), 0.0);
        assert_eq!(string_to_number(" 12 "), 12.0);
        assert_eq!(string_to_number("7.66"), 7.66);
        assert_eq!(string_to_number("-5"), -5.0);
        assert_eq!(string_to_number("+.5"), 0.5);
        assert_eq!(string_to_number("5."), 5.0);
        assert_eq!(string_to_number("1e3"), 1000.0);
        assert_eq!(string_to_number("0x10"), 16.0);
        assert_eq!(string_to_number("0b101"), 5.0);
        assert_eq!(string_to_number("-Infinity"), f64::NEG_INFINITY);
        assert!(nan("7.66s") && nan("inf") && nan("NaN") && nan("1e") && nan("-0x1"));
        assert!(nan("0x") && nan("1_000") && nan("."));
    }

    #[test]
    fn rounds_like_math_round() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.49999999999999994), 0.0);
        assert_eq!(round(1.4), 1.0);
        assert!(max(f64::NAN, 1.0).is_nan() && min(1.0, f64::NAN).is_nan());
    }

    #[test]
    fn objects_list_array_indices_first() {
        let order = object_order(vec![("b", 1), ("10", 2), ("a", 3), ("2", 4), ("01", 5)]);
        let keys: Vec<_> = order.iter().map(|(k, _)| *k).collect();
        assert_eq!(keys, ["2", "10", "b", "a", "01"]);
    }

    #[test]
    fn json_keeps_document_order_and_parse_semantics() {
        let v: Json =
            serde_json::from_str(r#"{"z":1,"a":[true,null],"z2":{"y":2,"x":3},"a":"last"}"#)
                .unwrap_or(Json::Null);
        let keys: Vec<_> = v.entries().into_iter().map(|(k, _)| k).collect();
        assert_eq!(keys, ["z", "a", "z2"]);
        assert_eq!(v.field("a"), Some(&Json::String("last".into())));
    }

    #[test]
    fn non_finite_numbers_survive_the_wire() {
        let wire = serde_json::to_string(&[JsNum(f64::INFINITY), JsNum(2.5)]).unwrap_or_default();
        assert_eq!(wire, r#"["Infinity",2.5]"#);
        let back: Vec<JsNum> =
            serde_json::from_str(r#"["-Infinity", null, 3]"#).unwrap_or_default();
        assert_eq!(back.first(), Some(&JsNum(f64::NEG_INFINITY)));
        assert!(back.get(1).is_some_and(|n| n.0.is_nan()));
        assert_eq!(back.get(2), Some(&JsNum(3.0)));
    }

    #[test]
    fn json_strings_escape_like_stringify() {
        let mut out = String::new();
        push_json_string(&mut out, "a\u{1f}b\"\\\n\u{7f}é");
        assert_eq!(out, "\"a\\u001fb\\\"\\\\\\n\u{7f}é\"");
    }

    #[test]
    fn case_insensitive_matching_is_ascii_only() {
        assert!(test_ascii_ci("try again", "Please TRY AGAIN"));
        assert!(!test_ascii_ci("s", "\u{17f}")); // long s: JS /s/i doesn't match it
        let caps = captures_ascii_ci(r"in (\d+s)", "IN 5S").unwrap_or_default();
        assert_eq!(caps.get(1).copied().flatten(), Some("5S"));
    }
}
