//! JavaScript value semantics the tool contract relies on: `String(x)`, `typeof`,
//! truthiness and number formatting. Private to the `tools` domain (a general version
//! could be promoted into `js.rs`).

use serde_json::Value;

/// A top-level argument value JSON cannot carry: `undefined`, a function, a symbol, a
/// bigint, or a non-finite number. The facade sends its `typeof` and `String(x)`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct Native {
    #[serde(rename = "type")]
    pub js_type: String,
    pub text: String,
}

/// `typeof x` for a JSON value.
pub fn json_type_of(v: &Value) -> &'static str {
    match v {
        Value::String(_) => "string",
        Value::Number(_) => "number",
        Value::Bool(_) => "boolean",
        _ => "object",
    }
}

/// A JavaScript value as the validators see it.
#[derive(Debug, Clone, PartialEq)]
pub enum Val {
    Json(Value),
    Native(Native),
}

impl Val {
    /// `typeof x`.
    pub fn type_of(&self) -> &str {
        match self {
            Val::Native(n) => &n.js_type,
            Val::Json(v) => json_type_of(v),
        }
    }

    /// `x === undefined`.
    pub fn is_undefined(&self) -> bool {
        matches!(self, Val::Native(n) if n.js_type == "undefined")
    }

    /// The string, when `typeof x === "string"`.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Val::Json(Value::String(s)) => Some(s),
            _ => None,
        }
    }

    /// The finite number, when it is one.
    pub fn as_finite(&self) -> Option<f64> {
        match self {
            Val::Json(Value::Number(n)) => n.as_f64(),
            _ => None,
        }
    }

    /// `String(x)`.
    pub fn to_js_string(&self) -> String {
        match self {
            Val::Native(n) => n.text.clone(),
            Val::Json(v) => js_string(v),
        }
    }

    /// `Boolean(x)`.
    pub fn truthy(&self) -> bool {
        match self {
            Val::Native(n) => match n.js_type.as_str() {
                "undefined" => false,
                "number" => n.text != "NaN",
                "bigint" => n.text != "0",
                _ => true,
            },
            Val::Json(Value::Null) => false,
            Val::Json(Value::Bool(b)) => *b,
            Val::Json(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0),
            Val::Json(Value::String(s)) => !s.is_empty(),
            Val::Json(_) => true,
        }
    }

    /// `x == null`.
    pub fn is_nullish(&self) -> bool {
        self.is_undefined() || matches!(self, Val::Json(Value::Null))
    }
}

/// `String(value)` for a JSON value.
pub fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.as_f64().map_or_else(|| n.to_string(), number_to_string),
        Value::String(s) => s.clone(),
        // Array.prototype.toString: join(","), where null/undefined elements are empty.
        Value::Array(items) => items
            .iter()
            .map(|v| {
                if v.is_null() {
                    String::new()
                } else {
                    js_string(v)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `Number.isSafeInteger(x)`.
pub fn is_safe_integer(x: f64) -> bool {
    x.is_finite() && x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0
}

/// `String(x)` for a number: JavaScript's shortest round-trip form, switching to
/// exponent notation at 1e21 and below 1e-6 (`Number::toString`).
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
    // Rust's `{:e}` gives the shortest round-trip digits: "1.2345e2".
    let sci = format!("{:e}", x.abs());
    let (mantissa, exp) = sci.split_once('e').unwrap_or((sci.as_str(), "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let exp: i32 = exp.parse().unwrap_or(0);
    let k = digits.len() as i32;
    let n = exp + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        let (int, frac) = digits.split_at(n as usize);
        format!("{int}.{frac}")
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let e_sign = if e < 0 { "-" } else { "+" };
        let (first, rest) = digits.split_at(1);
        if rest.is_empty() {
            format!("{first}e{e_sign}{}", e.abs())
        } else {
            format!("{first}.{rest}e{e_sign}{}", e.abs())
        }
    };
    format!("{sign}{body}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_print_like_javascript() {
        assert_eq!(number_to_string(1.0), "1");
        assert_eq!(number_to_string(-0.0), "0");
        assert_eq!(number_to_string(0.5), "0.5");
        assert_eq!(number_to_string(100.0), "100");
        assert_eq!(number_to_string(1e21), "1e+21");
        assert_eq!(number_to_string(1e20), "100000000000000000000");
        assert_eq!(number_to_string(1.5e-7), "1.5e-7");
        assert_eq!(number_to_string(0.000001), "0.000001");
        assert_eq!(number_to_string(-12.25), "-12.25");
        assert_eq!(number_to_string(123456.789), "123456.789");
    }

    #[test]
    fn strings_of_json_values() {
        assert_eq!(js_string(&json!([1, null, "a"])), "1,,a");
        assert_eq!(js_string(&json!({"a": 1})), "[object Object]");
        assert_eq!(js_string(&json!(null)), "null");
    }

    #[test]
    fn truthiness() {
        assert!(!Val::Json(json!("")).truthy());
        assert!(!Val::Json(json!(0)).truthy());
        assert!(Val::Json(json!([])).truthy());
        assert!(!Val::Json(Value::Null).truthy());
    }
}
