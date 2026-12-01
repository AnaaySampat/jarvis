//! JavaScript parity helpers.
//!
//! Ported code must give the answers the TypeScript gave, and the two languages
//! disagree in a few quiet places. Use these instead of the obvious Rust call:
//!
//! | JavaScript | Rust here | Why |
//! |---|---|---|
//! | `s.length` | [`utf16_len`] | JS counts UTF-16 units; `str::len` counts bytes |
//! | `s.slice(a, b)` | [`utf16_slice`] | same units |
//! | `s.trim()` | [`trim`] | JS strips U+FEFF and not U+0085; Rust the reverse |
//! | `/src/flags` | [`re`] | translates JS regex syntax and caches the compiled pattern |
//!
//! ### Regexes
//!
//! [`re`] takes the JavaScript source and flags verbatim and rewrites what differs:
//! `\b \B \d \D \w \W` become their ASCII forms (as in JS), `\s \S` become JS's exact
//! whitespace set, `.` excludes JS's four line terminators (or anything with `s`),
//! `\uXXXX` becomes `\u{XXXX}` and `\/` becomes `/`. Flags `i`, `m`, `s` map to
//! inline flags; `g`, `u` and `y` are accepted and ignored (use `find_iter` /
//! `replace_all` for `g`). Lookaround and backreferences don't exist in the `regex`
//! crate: [`re`] refuses them (a never-matching pattern plus a debug assertion), so
//! rewrite that logic in plain Rust. Replacement strings differ too: JS `$&` is `$0`
//! here, and `$1x` must be written `${1}x`.

use regex::Regex;
use std::cell::RefCell;
use std::collections::HashMap;

/// `s.length` in JavaScript: UTF-16 code units.
pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(start, end)` in JavaScript for non-negative indices, in UTF-16 units,
/// clamped to the string. A cut through a surrogate pair yields U+FFFD where JS
/// would hold a lone surrogate (Rust strings can't).
pub fn utf16_slice(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let end = end.min(units.len());
    let start = start.min(end);
    String::from_utf16_lossy(units.get(start..end).unwrap_or(&[]))
}

/// JavaScript's whitespace (`WhiteSpace` + `LineTerminator`), as `\s` and `trim()` see it.
pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `s.trim()` in JavaScript.
pub fn trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// `s.trimStart()` in JavaScript.
pub fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_js_space)
}

/// `s.trimEnd()` in JavaScript.
pub fn trim_end(s: &str) -> &str {
    s.trim_end_matches(is_js_space)
}

const SPACE_CLASS_BODY: &str = r"\t\n\x0B\x0C\r \u{A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}";
const DOT: &str = r"[^\n\r\u{2028}\u{2029}]";

/// Rewrite a JavaScript regex source into `regex`-crate syntax with the same meaning.
/// Errors on constructs the crate can't express (lookaround, backreferences).
pub fn translate(src: &str, flags: &str) -> Result<String, String> {
    let dot_all = flags.contains('s');
    let mut out = String::with_capacity(src.len() * 2);
    let inline: String = flags
        .chars()
        .filter(|f| matches!(f, 'i' | 'm' | 's'))
        .collect();
    if !inline.is_empty() {
        out.push_str("(?");
        out.push_str(&inline);
        out.push(')');
    }
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut in_class = false;
    while let Some(&c) = chars.get(i) {
        match c {
            '\\' => {
                let Some(&e) = chars.get(i + 1) else {
                    return Err("trailing backslash".into());
                };
                i += 2;
                match (e, in_class) {
                    ('b', false) => out.push_str(r"(?-u:\b)"),
                    ('B', false) => out.push_str(r"(?-u:\B)"),
                    ('b', true) => out.push_str(r"\x08"),
                    ('d', false) => out.push_str("[0-9]"),
                    ('d', true) => out.push_str("0-9"),
                    ('D', false) => out.push_str("[^0-9]"),
                    ('D', true) => out.push_str("[^0-9]"),
                    ('w', false) => out.push_str("[A-Za-z0-9_]"),
                    ('w', true) => out.push_str("A-Za-z0-9_"),
                    ('W', false) => out.push_str("[^A-Za-z0-9_]"),
                    ('W', true) => out.push_str("[^A-Za-z0-9_]"),
                    ('s', false) => {
                        out.push('[');
                        out.push_str(SPACE_CLASS_BODY);
                        out.push(']');
                    }
                    ('s', true) => out.push_str(SPACE_CLASS_BODY),
                    ('S', _) => {
                        out.push_str("[^");
                        out.push_str(SPACE_CLASS_BODY);
                        out.push(']');
                    }
                    ('/', _) => out.push('/'),
                    ('u', _) => {
                        if chars.get(i) == Some(&'{') {
                            // \u{...} (JS `u` flag) is already the crate's syntax.
                            out.push_str(r"\u");
                        } else {
                            let hex: String = chars.iter().skip(i).take(4).collect();
                            if hex.len() != 4 || !hex.chars().all(|h| h.is_ascii_hexdigit()) {
                                return Err(format!("bad \\u escape in {src}"));
                            }
                            out.push_str(&format!(r"\u{{{hex}}}"));
                            i += 4;
                        }
                    }
                    ('1'..='9', false) => return Err(format!("backreference in {src}")),
                    _ => {
                        out.push('\\');
                        out.push(e);
                    }
                }
                continue;
            }
            '[' if !in_class => {
                in_class = true;
                out.push('[');
                // A leading ']' or '^]' is literal in neither engine the same way; keep as-is.
                if chars.get(i + 1) == Some(&'^') {
                    out.push('^');
                    i += 1;
                }
            }
            // Inside a class, '[' is a literal in JS but opens a nested class here.
            '[' => out.push_str(r"\["),
            ']' if in_class => {
                in_class = false;
                out.push(']');
            }
            // Set operators in the crate's classes are literals in JS.
            '&' | '~' | '-' if in_class && chars.get(i + 1) == Some(&c) => {
                out.push('\\');
                out.push(c);
            }
            '.' if !in_class => {
                if dot_all {
                    out.push_str("(?s:.)");
                } else {
                    out.push_str(DOT);
                }
            }
            '(' if !in_class && chars.get(i + 1) == Some(&'?') => {
                let next = chars.get(i + 2).copied();
                let after = chars.get(i + 3).copied();
                if matches!(next, Some('=') | Some('!'))
                    || (next == Some('<') && matches!(after, Some('=') | Some('!')))
                {
                    return Err(format!("lookaround in {src}"));
                }
                out.push('(');
            }
            _ => out.push(c),
        }
        i += 1;
    }
    Ok(out)
}

thread_local! {
    /// Compiled patterns by flags, then source (two levels so a lookup borrows the
    /// caller's `&str`s instead of allocating a key).
    static CACHE: RefCell<HashMap<String, HashMap<String, Regex>>> = RefCell::new(HashMap::new());
}

fn compile(src: &str, flags: &str) -> Regex {
    translate(src, flags)
        .and_then(|rust| Regex::new(&rust).map_err(|e| e.to_string()))
        .unwrap_or_else(|err| {
            debug_assert!(false, "unusable regex /{src}/{flags}: {err}");
            never()
        })
}

/// Run `f` on the cached regex for `new RegExp(src, flags)`, compiling it on first
/// use. Prefer this (or [`test`]) over [`re`] on a hot path: cloning a `Regex`
/// gives the clone a fresh match cache, which its first search must rebuild.
pub fn with_re<T>(src: &str, flags: &str, f: impl FnOnce(&Regex) -> T) -> T {
    CACHE.with(|c| {
        {
            let cache = c.borrow();
            if let Some(hit) = cache.get(flags).and_then(|by_src| by_src.get(src)) {
                return f(hit);
            }
        }
        let compiled = compile(src, flags);
        let out = f(&compiled);
        c.borrow_mut()
            .entry(flags.to_owned())
            .or_default()
            .insert(src.to_owned(), compiled);
        out
    })
}

/// A regex with the meaning `new RegExp(src, flags)` has in JavaScript, compiled once
/// per (source, flags) and cached. Patterns are code, not input: a pattern that
/// can't be translated or compiled is a bug, so it fails a debug assertion (every
/// test run) and matches nothing in a release build rather than taking the app down.
pub fn re(src: &str, flags: &str) -> Regex {
    with_re(src, flags, Regex::clone)
}

/// Like [`re`] for a pattern built at run time from data (escape the data with
/// [`regex::escape`] first): the error is returned instead of asserted.
pub fn try_re(src: &str, flags: &str) -> Result<Regex, String> {
    let rust = translate(src, flags)?;
    Regex::new(&rust).map_err(|e| e.to_string())
}

fn never() -> Regex {
    // Can't match: a position can't be both a word boundary and not one.
    #[allow(clippy::unwrap_used)] // a fixed, valid pattern
    Regex::new(r"\b\B").unwrap()
}

/// `re.test(s)`.
pub fn test(src: &str, flags: &str, s: &str) -> bool {
    with_re(src, flags, |re| re.is_match(s))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_lengths_match_javascript() {
        assert_eq!(utf16_len("abc"), 3);
        assert_eq!(utf16_len("é"), 1);
        assert_eq!(utf16_len("😀"), 2);
        assert_eq!(utf16_slice("a😀b", 0, 3), "a😀");
        assert_eq!(utf16_slice("a😀b", 0, 2), "a\u{FFFD}");
        assert_eq!(utf16_slice("abc", 1, 99), "bc");
        assert_eq!(utf16_slice("abc", 5, 9), "");
    }

    #[test]
    fn trim_matches_javascript() {
        assert_eq!(trim("\u{FEFF} hi \u{A0}"), "hi");
        assert_eq!(trim("\u{85}hi"), "\u{85}hi");
    }

    #[test]
    fn word_boundaries_and_classes_are_ascii_like_javascript() {
        // In JS, \b sits between "é" and "x" only if é is a non-word char (it is).
        assert!(test(r"\bx", "", "éx"));
        assert!(!test(r"\d", "", "٣")); // Arabic-Indic digit: \d is ASCII in JS
        assert!(test(r"^\w+$", "", "abc_9"));
        assert!(!test(r"^\w+$", "", "café"));
        assert!(test(r"^[\s\S]{3}$", "", "a\nb"));
        assert!(test(r"a\sb", "", "a\u{FEFF}b"));
        assert!(!test(r"a\sb", "", "a\u{85}b"));
    }

    #[test]
    fn dot_and_flags_match_javascript() {
        assert!(!test("a.b", "", "a\rb"));
        assert!(test("a.b", "s", "a\rb"));
        assert!(test("HELLO", "i", "hello"));
        assert!(test(r"^b$", "m", "a\nb"));
        assert!(test(r"a\/b", "", "a/b"));
        assert!(test(r"\u00e9", "", "é"));
        assert!(test(r"[\d.]+", "", "3.5"));
        assert!(test(r"[a\-z]", "", "-"));
        assert!(test(r"[[]", "", "["));
        assert!(test(r"[&&]", "", "&"));
    }

    #[test]
    fn unsupported_constructs_are_refused() {
        assert!(translate(r"a(?=b)", "").is_err());
        assert!(translate(r"(?<!a)b", "").is_err());
        assert!(translate(r"(a)\1", "").is_err());
        assert!(translate(r"(?<name>a)", "").is_ok());
        assert!(translate(r"(?:a)", "").is_ok());
    }
}
