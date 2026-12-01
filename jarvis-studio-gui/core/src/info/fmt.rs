//! Number and URL formatting with JavaScript's exact output.

use std::fmt::Write;

/// `String(n)`: shortest round-trip digits, with JavaScript's exponent thresholds.
pub fn js_num(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x < 0.0 { "-Infinity" } else { "Infinity" }.into();
    }
    if x == 0.0 {
        return "0".into();
    }
    let a = x.abs();
    if !(1e-6..1e21).contains(&a) {
        let s = format!("{x:e}");
        return match s.split_once('e') {
            Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
            _ => s,
        };
    }
    format!("{x}")
}

/// `Math.round(x)`: halves round toward +∞ (so `-2.5` → `-2`, unlike Rust's `round`).
pub fn js_round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// `String(Math.round(x))` — never `-0`.
pub fn round_str(x: f64) -> String {
    js_num(js_round(x))
}

/// `n.toFixed(digits)`. JavaScript rounds the exact binary value half *up*, where
/// Rust's `{:.N}` rounds half to even, so `1.25.toFixed(1)` is `"1.3"` here too.
pub fn to_fixed(x: f64, digits: usize) -> String {
    if !x.is_finite() || x.abs() >= 1e21 {
        return js_num(x);
    }
    // `{:.60}` prints the exact decimal expansion of a double (finite and short).
    let exact = format!("{:.60}", x.abs());
    let (int, frac) = exact.split_once('.').unwrap_or((exact.as_str(), ""));
    let mut kept: Vec<u8> = int.bytes().chain(frac.bytes().take(digits)).collect();
    let round_up = frac.as_bytes().get(digits).is_some_and(|d| *d >= b'5');
    if round_up {
        let mut i = kept.len();
        loop {
            let Some(prev) = i.checked_sub(1) else {
                kept.insert(0, b'1');
                break;
            };
            i = prev;
            match kept.get_mut(i) {
                Some(d) if *d == b'9' => *d = b'0',
                Some(d) => {
                    *d += 1;
                    break;
                }
                None => break,
            }
        }
    }
    let split = kept.len().saturating_sub(digits);
    let whole = String::from_utf8_lossy(kept.get(..split).unwrap_or(&[])).into_owned();
    let part = String::from_utf8_lossy(kept.get(split..).unwrap_or(&[])).into_owned();
    let sign = if x < 0.0 { "-" } else { "" };
    if digits == 0 {
        format!("{sign}{whole}")
    } else {
        format!("{sign}{whole}.{part}")
    }
}

fn percent_encode(s: &str, keep: impl Fn(u8) -> bool, space_as_plus: bool) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if keep(b) {
            out.push(char::from(b));
        } else if space_as_plus && b == b' ' {
            out.push('+');
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

/// `encodeURIComponent(s)`.
pub fn encode_uri_component(s: &str) -> String {
    percent_encode(
        s,
        |b| b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b),
        false,
    )
}

/// One key or value as `URLSearchParams.toString()` writes it
/// (`application/x-www-form-urlencoded`: space is `+`, `~ ! ' ( )` are escaped).
pub fn form_encode(s: &str) -> String {
    percent_encode(
        s,
        |b| b.is_ascii_alphanumeric() || b"*-._".contains(&b),
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_print_like_javascript() {
        assert_eq!(js_num(72.8), "72.8");
        assert_eq!(js_num(45.0), "45");
        assert_eq!(js_num(-0.0), "0");
        assert_eq!(js_num(72.8 - 0.6), "72.2");
        assert_eq!(js_num(1e21), "1e+21");
        assert_eq!(js_num(1.5e-7), "1.5e-7");
        assert_eq!(js_num(123456789012345680000.0), "123456789012345680000");
    }

    #[test]
    fn round_is_math_round() {
        assert_eq!(round_str(2.5), "3");
        assert_eq!(round_str(-2.5), "-2");
        assert_eq!(round_str(-0.4), "0");
        assert_eq!(round_str(0.49999999999999994), "0");
        assert_eq!(round_str(21.4), "21");
    }

    #[test]
    fn to_fixed_rounds_ties_up_like_javascript() {
        assert_eq!(to_fixed(1.25, 1), "1.3");
        assert_eq!(to_fixed(0.25, 1), "0.3");
        assert_eq!(to_fixed(1.35, 1), "1.4"); // 1.350000000000000088…
        assert_eq!(to_fixed(1.45, 1), "1.4"); // 1.4499999999999999556…
        assert_eq!(to_fixed(9.96, 1), "10.0");
        assert_eq!(to_fixed(0.0, 1), "0.0");
        assert_eq!(to_fixed(12.0, 1), "12.0");
        assert_eq!(to_fixed(-0.04, 1), "-0.0");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(99.95, 1), "100.0");
    }

    #[test]
    fn uri_encoding_matches_the_browser() {
        assert_eq!(
            encode_uri_component("a b&c/é!'()*~"),
            "a%20b%26c%2F%C3%A9!'()*~"
        );
        assert_eq!(
            form_encode("blue tokai, café!"),
            "blue+tokai%2C+caf%C3%A9%21"
        );
        assert_eq!(form_encode("~'()*"), "%7E%27%28%29*");
    }
}
