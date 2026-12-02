//! JavaScript value semantics this domain needs and `js.rs` doesn't have (yet):
//! `String(value)` and a `JSON.parse` that, like JavaScript's, accepts a lone
//! surrogate escape.

use serde_json::Value;

/// `String(value)` in JavaScript, for a value that crossed the JSON bridge.
pub fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.as_f64().map(js_number).unwrap_or_default(),
        Value::String(s) => s.clone(),
        // Array.prototype.join: null and undefined elements become "".
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// `String(value ?? "")`: a missing or `null` value is the empty string.
pub fn js_string_or_empty(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_string(v),
    }
}

/// `Number.prototype.toString()` (ECMA-262 Number::toString, radix 10): the shortest
/// round-tripping digits, written plainly from 1e-7 up to 1e21 and with an
/// exponent outside that range.
pub fn js_number(f: f64) -> String {
    if f.is_nan() {
        return "NaN".to_owned();
    }
    if f == 0.0 {
        return "0".to_owned(); // -0 too
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    let sign = if f < 0.0 { "-" } else { "" };
    // `{:e}` gives the shortest round-tripping digits: "1.2345e3".
    let sci = format!("{:e}", f.abs());
    let Some((mantissa, exp)) = sci.split_once('e') else {
        return format!("{sign}{}", f.abs());
    };
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let Ok(exp) = exp.parse::<i64>() else {
        return format!("{sign}{}", f.abs());
    };
    let k = i64::try_from(digits.len()).unwrap_or(i64::MAX);
    let n = exp + 1; // where the decimal point falls, counted in digits
    let body = if k <= n && n <= 21 {
        format!(
            "{digits}{}",
            "0".repeat(usize::try_from(n - k).unwrap_or(0))
        )
    } else if 0 < n && n <= 21 {
        let (int, frac) = digits.split_at(usize::try_from(n).unwrap_or(0).min(digits.len()));
        format!("{int}.{frac}")
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat(usize::try_from(-n).unwrap_or(0)))
    } else {
        let e = n - 1;
        let e = if e < 0 {
            e.to_string()
        } else {
            format!("+{e}")
        };
        let mut chars = digits.chars();
        let first: String = chars.next().into_iter().collect();
        let rest: String = chars.collect();
        if rest.is_empty() {
            format!("{first}e{e}")
        } else {
            format!("{first}.{rest}e{e}")
        }
    };
    format!("{sign}{body}")
}

/// `JSON.parse(text)`, or `None` where it would throw. JavaScript keeps a lone
/// surrogate escape (`"\ud83d"`, half an emoji, e.g. from a clipped summary) that
/// serde rejects; it becomes U+FFFD here, which every caller treats the same.
pub fn json_parse(text: &str) -> Option<Value> {
    match serde_json::from_str(text) {
        Ok(v) => Some(v),
        Err(_) if text.contains("\\u") => serde_json::from_str(&mend_lone_surrogates(text)).ok(),
        Err(_) => None,
    }
}

/// Replace every `\uD800`–`\uDFFF` escape that isn't half of a valid pair with `�`.
fn mend_lone_surrogates(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let unit_at = |i: usize| -> Option<u16> {
        if chars.get(i) != Some(&'\\') || chars.get(i + 1) != Some(&'u') {
            return None;
        }
        let hex: String = chars.iter().skip(i + 2).take(4).collect();
        if hex.len() != 4 {
            return None;
        }
        u16::from_str_radix(&hex, 16).ok()
    };
    let high = |u: u16| (0xD800..=0xDBFF).contains(&u);
    let low = |u: u16| (0xDC00..=0xDFFF).contains(&u);
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while let Some(&c) = chars.get(i) {
        if c != '\\' {
            out.push(c);
            i += 1;
            continue;
        }
        match unit_at(i) {
            Some(u) if high(u) && unit_at(i + 6).is_some_and(low) => {
                out.extend(chars.iter().skip(i).take(12));
                i += 12;
            }
            Some(u) if high(u) || low(u) => {
                out.push_str("\\ufffd");
                i += 6;
            }
            // Any other escape: copy it whole, so an escaped backslash ("\\\\")
            // is never mistaken for the start of a "\u".
            _ => {
                out.extend(chars.iter().skip(i).take(2));
                i += 2;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_print_as_javascript_does() {
        for (f, s) in [
            (0.0, "0"),
            (-0.0, "0"),
            (5.0, "5"),
            (-12.5, "-12.5"),
            (0.1, "0.1"),
            (1e21, "1e+21"),
            (1.5e21, "1.5e+21"),
            (123456789012345680000.0, "123456789012345680000"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (2.5e-8, "2.5e-8"),
            (f64::NAN, "NaN"),
            (f64::INFINITY, "Infinity"),
        ] {
            assert_eq!(js_number(f), s, "{f}");
        }
    }

    #[test]
    fn values_stringify_as_javascript_does() {
        assert_eq!(js_string(&json!("hi")), "hi");
        assert_eq!(js_string(&json!(true)), "true");
        assert_eq!(js_string(&json!(null)), "null");
        assert_eq!(js_string(&json!([1, null, "a", [2, 3]])), "1,,a,2,3");
        assert_eq!(js_string(&json!({"a": 1})), "[object Object]");
        assert_eq!(js_string_or_empty(None), "");
        assert_eq!(js_string_or_empty(Some(&json!(null))), "");
        assert_eq!(js_string_or_empty(Some(&json!(7))), "7");
    }

    #[test]
    fn json_parse_keeps_what_javascript_keeps() {
        assert_eq!(json_parse(r#"{"a":1}"#), Some(json!({"a": 1})));
        assert_eq!(json_parse("not json"), None);
        assert_eq!(
            json_parse(r#"{"summary":"ab\ud83d"}"#),
            Some(json!({"summary": "ab\u{FFFD}"}))
        );
        assert_eq!(
            json_parse(r#"{"summary":"😀 \\ud83d"}"#),
            Some(json!({"summary": "😀 \\ud83d"}))
        );
        assert_eq!(json_parse(r#""\udc00x""#), Some(json!("\u{FFFD}x")));
    }
}
