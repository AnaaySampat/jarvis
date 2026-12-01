//! Presentation helpers shared by the chat renderer and text-to-speech.
//!
//! The model is allowed to use normal Markdown for a readable transcript, but a
//! speech engine should receive the words, not Markdown punctuation. Keeping the
//! parsing in one place means the visible and spoken versions cannot drift apart.
//!
//! Port of `src/brain/formatting.ts`. The JavaScript patterns used lookahead,
//! lookbehind and a backreference, which the `regex` crate lacks; those few spots are
//! plain Rust below, written to pick the same match the backtracking engine did.

use crate::js::{self, is_js_space};
use serde::Serialize;

/// One run of inline text: plain, or emphasised.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InlineSegment {
    Text { content: String },
    Bold { content: String },
    BoldItalic { content: String },
}

/// Emphasis markers, longest first: otherwise `***important***` would be parsed as
/// `**` + `*important` rather than bold+italic text.
const EMPHASIS_MARKERS: [&[char]; 4] =
    [&['*', '*', '*'], &['_', '_', '_'], &['*', '*'], &['_', '_']];

fn is_visible(c: char) -> bool {
    !is_js_space(c)
}

/// Where an emphasis match found by [`emphasis_at`] sits.
struct Emphasis {
    /// Index after the closing marker.
    end: usize,
    /// Marker length: 3 for bold+italic, 2 for bold.
    width: usize,
    content_start: usize,
    content_end: usize,
}

/// The match of `(\*\*\*|___|\*\*|__)(?=\S)([\s\S]*?\S)\1` that starts exactly at
/// `start`. Alternatives are tried in order and a later one is tried when an earlier
/// has no closing marker, as the backtracking engine did.
fn emphasis_at(chars: &[char], start: usize) -> Option<Emphasis> {
    for marker in EMPHASIS_MARKERS {
        let width = marker.len();
        if chars.get(start..start + width) != Some(marker) {
            continue;
        }
        let content_start = start + width;
        // (?=\S): the content opens on a visible character.
        if !chars.get(content_start).copied().is_some_and(is_visible) {
            continue;
        }
        // `[\s\S]*?\S` then `\1`: the shortest content that ends on a visible
        // character and is followed by the same marker.
        for content_end in content_start + 1..=chars.len() {
            let last_visible = chars.get(content_end - 1).copied().is_some_and(is_visible);
            if last_visible && chars.get(content_end..content_end + width) == Some(marker) {
                return Some(Emphasis {
                    end: content_end + width,
                    width,
                    content_start,
                    content_end,
                });
            }
        }
    }
    None
}

fn collect(chars: &[char], from: usize, to: usize) -> String {
    chars.get(from..to).unwrap_or(&[]).iter().collect()
}

/// Split the small, safe Markdown subset that JARVIS renders inline. We only need
/// emphasis here; structured `[CHART]`/`[TABLE]` blocks are handled by
/// ResponseRenderer itself. No HTML is ever interpreted.
pub fn inline_markdown_segments(text: &str) -> Vec<InlineSegment> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut cursor = 0;
    let mut at = 0;
    while at < chars.len() {
        // Only a star or an underscore can open a marker: skip the rest cheaply.
        let opens = matches!(chars.get(at), Some('*' | '_'));
        let Some(m) = opens.then(|| emphasis_at(&chars, at)).flatten() else {
            at += 1;
            continue;
        };
        if at > cursor {
            out.push(InlineSegment::Text {
                content: collect(&chars, cursor, at),
            });
        }
        let content = collect(&chars, m.content_start, m.content_end);
        out.push(if m.width == 3 {
            InlineSegment::BoldItalic { content }
        } else {
            InlineSegment::Bold { content }
        });
        cursor = m.end;
        at = m.end;
    }
    if cursor < chars.len() {
        out.push(InlineSegment::Text {
            content: collect(&chars, cursor, chars.len()),
        });
    }
    if out.is_empty() {
        out.push(InlineSegment::Text {
            content: text.to_owned(),
        });
    }
    out
}

/// Prose or a pipe table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TextBlock {
    Text {
        content: String,
    },
    Table {
        header: Vec<String>,
        rows: Vec<Vec<String>>,
    },
}

const TABLE_DIVIDER: &str = r"^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$";

/// One pipe-table row's cells; `\|` is a literal pipe inside a cell.
fn table_cells(line: &str) -> Vec<String> {
    let line = js::trim(line);
    let line = line.strip_prefix('|').unwrap_or(line);
    // `(?<!\\)\|$`: a closing pipe, unless it is escaped.
    let line = match line.strip_suffix('|') {
        Some(rest) if !rest.ends_with('\\') => rest,
        _ => line,
    };
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut escaped = false;
    for c in line.chars() {
        if c == '|' && !escaped {
            cells.push(std::mem::take(&mut cell));
        } else {
            cell.push(c);
        }
        escaped = c == '\\';
    }
    cells.push(cell);
    cells
        .iter()
        .map(|c| js::trim(c).replace("\\|", "|"))
        .collect()
}

/// Split GitHub-style pipe tables (a header row, a `|---|:--:|` divider, body rows)
/// out of a reply. Models write them for any comparison, and shown raw they were
/// rows of pipes.
pub fn split_markdown_tables(text: &str) -> Vec<TextBlock> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out = Vec::new();
    let mut prose: Vec<&str> = Vec::new();
    let flush = |prose: &mut Vec<&str>, out: &mut Vec<TextBlock>| {
        let joined = prose.join("\n");
        let content = js::trim(&joined);
        if !content.is_empty() {
            out.push(TextBlock::Text {
                content: content.to_owned(),
            });
        }
        prose.clear();
    };
    let mut i = 0;
    while let Some(&line) = lines.get(i) {
        let next = lines.get(i + 1).copied();
        let is_table = line.contains('|')
            && next.is_some_and(|d| d.contains('|') && js::test(TABLE_DIVIDER, "", d));
        if !is_table {
            prose.push(line);
            i += 1;
            continue;
        }
        let header = table_cells(line);
        let mut rows = Vec::new();
        i += 2;
        while let Some(&row) = lines.get(i) {
            if !row.contains('|') || js::trim(row).is_empty() {
                break;
            }
            // Every row as wide as the header, so a short row doesn't shift its neighbours.
            let cells = table_cells(row);
            rows.push(
                (0..header.len())
                    .map(|c| cells.get(c).cloned().unwrap_or_default())
                    .collect(),
            );
            i += 1;
        }
        flush(&mut prose, &mut out);
        out.push(TextBlock::Table { header, rows });
    }
    flush(&mut prose, &mut out);
    if out.is_empty() {
        out.push(TextBlock::Text {
            content: text.to_owned(),
        });
    }
    out
}

/// A block of a document artifact.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum DocBlock {
    Text {
        content: String,
    },
    Table {
        header: Vec<String>,
        rows: Vec<Vec<String>>,
    },
    Heading {
        level: usize,
        content: String,
    },
    List {
        ordered: bool,
        items: Vec<String>,
    },
    Quote {
        content: String,
    },
    Code {
        content: String,
    },
    Rule,
}

impl From<TextBlock> for DocBlock {
    fn from(block: TextBlock) -> Self {
        match block {
            TextBlock::Text { content } => DocBlock::Text { content },
            TextBlock::Table { header, rows } => DocBlock::Table { header, rows },
        }
    }
}

/// `^\s{0,3}([-*_])(?:\s*\1){2,}\s*$`: a horizontal rule, three or more of one marker
/// with only whitespace between (the pattern's backreference, spelled out).
fn is_rule(line: &str) -> bool {
    let leading = line.chars().take_while(|&c| is_js_space(c)).count();
    if leading > 3 {
        return false;
    }
    let mut rest = line.chars().skip(leading);
    let Some(marker) = rest.next().filter(|c| matches!(c, '-' | '*' | '_')) else {
        return false;
    };
    let mut count = 1;
    for c in rest {
        if c == marker {
            count += 1;
        } else if !is_js_space(c) {
            return false;
        }
    }
    count >= 3
}

fn is_fence(line: &str) -> bool {
    js::test(r"^\s*```", "", line)
}

/// A document artifact's Markdown as blocks: the subset `artifacts.ts` asks the
/// writer for (headings, paragraphs, lists, quotes, code blocks, rules, tables,
/// `**bold**`). Nested lists come out flat. Rendered by React, so nothing in it can
/// become HTML.
pub fn document_blocks(text: &str) -> Vec<DocBlock> {
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let heading_re = js::re(r"^\s{0,3}(#{1,6})\s+(.*?)[\s#]*$", "");
    let item_re = js::re(r"^\s*([-*+]|\d+[.)])\s+(.*)$", "");
    let quote_re = js::re(r"^\s*>\s?(.*)$", "");
    let mut out: Vec<DocBlock> = Vec::new();
    let mut para: Vec<&str> = Vec::new();
    let flush = |para: &mut Vec<&str>, out: &mut Vec<DocBlock>| {
        if !js::trim(&para.concat()).is_empty() {
            out.extend(
                split_markdown_tables(&para.join("\n"))
                    .into_iter()
                    .map(Into::into),
            );
        }
        para.clear();
    };
    let mut i = 0;
    while let Some(&line) = lines.get(i) {
        if is_fence(line) {
            flush(&mut para, &mut out);
            let mut code = Vec::new();
            i += 1;
            while let Some(&inner) = lines.get(i) {
                if is_fence(inner) {
                    break;
                }
                code.push(inner);
                i += 1;
            }
            out.push(DocBlock::Code {
                content: code.join("\n"),
            });
            i += 1;
            continue;
        }
        if js::trim(line).is_empty() {
            flush(&mut para, &mut out);
        } else if let Some(h) = heading_re.captures(line) {
            flush(&mut para, &mut out);
            out.push(DocBlock::Heading {
                level: h.get(1).map_or(0, |m| m.as_str().len()),
                content: h.get(2).map_or("", |m| m.as_str()).to_owned(),
            });
        } else if is_rule(line) {
            flush(&mut para, &mut out);
            out.push(DocBlock::Rule);
        } else if let Some(item) = item_re.captures(line) {
            flush(&mut para, &mut out);
            let ordered = item
                .get(1)
                .is_some_and(|m| m.as_str().chars().any(|c| c.is_ascii_digit()));
            let text = item.get(2).map_or("", |m| m.as_str()).to_owned();
            push_list_item(&mut out, ordered, text);
        } else if let Some(quote) = quote_re.captures(line) {
            flush(&mut para, &mut out);
            let text = quote.get(1).map_or("", |m| m.as_str());
            let previous_quoted = i
                .checked_sub(1)
                .and_then(|p| lines.get(p))
                .is_some_and(|p| js::test(r"^\s*>", "", p));
            push_quote_line(&mut out, previous_quoted, text);
        } else {
            para.push(line);
        }
        i += 1;
    }
    flush(&mut para, &mut out);
    out
}

/// An item joins the list just before it when that list is the same kind.
fn push_list_item(out: &mut Vec<DocBlock>, ordered: bool, text: String) {
    if let Some(DocBlock::List { ordered: o, items }) = out.last_mut() {
        if *o == ordered {
            items.push(text);
            return;
        }
    }
    out.push(DocBlock::List {
        ordered,
        items: vec![text],
    });
}

/// A quote line continues the quote just before it when the line above was quoted too.
fn push_quote_line(out: &mut Vec<DocBlock>, previous_quoted: bool, text: &str) {
    if previous_quoted {
        if let Some(DocBlock::Quote { content }) = out.last_mut() {
            content.push('\n');
            content.push_str(text);
            return;
        }
    }
    out.push(DocBlock::Quote {
        content: text.to_owned(),
    });
}

/// `text.replace(/^…/gm, with)` where `re` is the pattern *without* the `m` flag and
/// starting with `^`. JavaScript's multiline `^` also matches after a lone `\r`,
/// U+2028 and U+2029, which the `regex` crate's `(?m)` does not (it knows `\n` only),
/// so the pattern is tried at each line start by hand. `re` must not match empty text.
fn replace_at_line_starts(text: &str, re: &regex::Regex, with: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut copied = 0;
    let starts = std::iter::once(0).chain(
        text.char_indices()
            .filter(|(_, c)| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))
            .map(|(at, c)| at + c.len_utf8()),
    );
    for start in starts {
        // A line start inside the previous match is not a new place to look.
        if start < copied {
            continue;
        }
        let Some(caps) = text.get(start..).and_then(|rest| re.captures(rest)) else {
            continue;
        };
        let Some(whole) = caps.get(0) else { continue };
        out.push_str(text.get(copied..start).unwrap_or(""));
        caps.expand(with, &mut out);
        copied = start + whole.end();
    }
    out.push_str(text.get(copied..).unwrap_or(""));
    out
}

/// A paired emphasis marker around visible text, as TTS strips it: the marker, then
/// `(?=\S)([\s\S]*?\S)` (spelled `\S(?:[\s\S]*?\S)??`, the same shortest match, with
/// the lookahead folded in), then the marker again. The first group keeps the
/// character before the opener, so `2*3*4` arithmetic and `snake_case` survive.
fn emphasis_pattern(marker: &str) -> String {
    format!(r"(^|[^\w\\]){marker}(\S(?:[\s\S]*?\S)??){marker}")
}

/// A character whose presence means a line-start step has something to do.
type LineTrigger = fn(char) -> bool;

/// Remove common Markdown decoration before sending a reply to TTS.
pub fn strip_markdown_for_speech(text: &str) -> String {
    // A table is read row by row, its cells separated by pauses rather than "vertical bar".
    let mut spoken = split_markdown_tables(text)
        .iter()
        .map(|b| match b {
            TextBlock::Text { content } => content.clone(),
            TextBlock::Table { header, rows } => std::iter::once(header)
                .chain(rows)
                .map(|r| r.join(", "))
                .collect::<Vec<_>>()
                .join(".\n"),
        })
        .collect::<Vec<_>>()
        .join("\n");

    // Say a link's useful label, never its punctuation or URL. Images work the
    // same way: their alt text is the only spoken portion.
    // Each step is skipped when the text has none of its syntax: the common reply has
    // little or no Markdown, and a regex pass over it is the cost of this function.
    let inline_steps: [(&str, &str, &str); 4] = [
        ("](", r"!\[([^\]]*)\]\([^\s)]+(?:\s+[^)]*)?\)", "${1}"),
        ("](", r"\[([^\]]+)\]\([^\s)]+(?:\s+[^)]*)?\)", "${1}"),
        ("`", r"\x60{1,3}([^\x60]+)\x60{1,3}", "${1}"),
        ("~~", r"~~(\S(?:[\s\S]*?\S)??)~~", "${1}"),
    ];
    for (needs, pattern, with) in inline_steps {
        if spoken.contains(needs) {
            spoken = js::re(pattern, "g").replace_all(&spoken, with).into_owned();
        }
    }
    let line_steps: [(LineTrigger, &str, &str); 3] = [
        (|c| c == '#', r"^\s{0,3}#{1,6}\s+", ""),
        // "* item" is a bullet too (Gemini's usual one); "*word*" emphasis has no space after.
        (|c| matches!(c, '-' | '+' | '*'), r"^(\s*)[-+*]\s+", "${1}"),
        (|c| c.is_ascii_digit(), r"^(\s*)\d+[.)]\s+", "${1}"),
    ];
    for (needs, pattern, with) in line_steps {
        if spoken.contains(needs) {
            spoken = replace_at_line_starts(&spoken, &js::re(pattern, ""), with);
        }
    }

    // Markdown bold/italic markers are formatting, not words. Run the longest
    // marker first so ***bold*** is consumed as one unit. The single-marker cases
    // deliberately require paired markers, preserving genuine arithmetic symbols.
    for (literal, marker) in [
        ("***", r"\*\*\*"),
        ("___", "___"),
        ("**", r"\*\*"),
        ("__", "__"),
        ("*", r"\*"),
        ("_", "_"),
    ] {
        if spoken.matches(literal).nth(1).is_some() {
            spoken = js::re(&emphasis_pattern(marker), "gm")
                .replace_all(&spoken, "${1}${2}")
                .into_owned();
        }
    }

    if spoken.contains('\n') {
        spoken = js::re(r"[ \t]+\n", "g")
            .replace_all(&spoken, "\n")
            .into_owned();
        spoken = js::re(r"\n{3,}", "g")
            .replace_all(&spoken, "\n\n")
            .into_owned();
    }
    js::trim(&spoken).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(content: &str) -> InlineSegment {
        InlineSegment::Text {
            content: content.into(),
        }
    }
    fn bold(content: &str) -> InlineSegment {
        InlineSegment::Bold {
            content: content.into(),
        }
    }

    #[test]
    fn inline_emphasis() {
        assert_eq!(
            inline_markdown_segments("a **b** c"),
            vec![text("a "), bold("b"), text(" c")]
        );
        assert_eq!(
            inline_markdown_segments("***x***"),
            vec![InlineSegment::BoldItalic {
                content: "x".into()
            }]
        );
        assert_eq!(
            inline_markdown_segments("2 ** 3 ** 4"),
            vec![text("2 ** 3 ** 4")]
        );
        assert_eq!(inline_markdown_segments(""), vec![text("")]);
        // The *** alternative has no closer; ** takes over and keeps the stray star.
        assert_eq!(inline_markdown_segments("***a**"), vec![bold("*a")]);
        assert_eq!(
            inline_markdown_segments("__a__b"),
            vec![bold("a"), text("b")]
        );
    }

    #[test]
    fn tables_split_and_pad() {
        let blocks =
            split_markdown_tables("Intro\n| a | b |\n|---|:-:|\n| 1 |\n| 2 | 3 |\n\nafter");
        assert_eq!(
            blocks,
            vec![
                TextBlock::Text {
                    content: "Intro".into()
                },
                TextBlock::Table {
                    header: vec!["a".into(), "b".into()],
                    rows: vec![vec!["1".into(), "".into()], vec!["2".into(), "3".into()]],
                },
                TextBlock::Text {
                    content: "after".into()
                },
            ]
        );
        assert_eq!(
            split_markdown_tables("no table"),
            vec![TextBlock::Text {
                content: "no table".into()
            }]
        );
        assert_eq!(table_cells(r"| a \| b | c |"), vec!["a | b", "c"]);
    }

    #[test]
    fn document_structure() {
        let blocks = document_blocks(
            "# Title ##\n\nPara one\nstill\n\n- a\n- b\n1. x\n\n> q1\n> q2\n\n---\n```rs\ncode\n```\n",
        );
        assert_eq!(
            blocks,
            vec![
                DocBlock::Heading {
                    level: 1,
                    content: "Title".into()
                },
                DocBlock::Text {
                    content: "Para one\nstill".into()
                },
                DocBlock::List {
                    ordered: false,
                    items: vec!["a".into(), "b".into()]
                },
                DocBlock::List {
                    ordered: true,
                    items: vec!["x".into()]
                },
                DocBlock::Quote {
                    content: "q1\nq2".into()
                },
                DocBlock::Rule,
                DocBlock::Code {
                    content: "code".into()
                },
            ]
        );
    }

    #[test]
    fn rules_need_three_of_one_marker() {
        assert!(is_rule("---"));
        assert!(is_rule("  * * *  "));
        assert!(!is_rule("--"));
        assert!(!is_rule("-*-"));
        assert!(!is_rule("    ---"));
        assert!(!is_rule("--- x"));
    }

    #[test]
    fn speech_drops_markdown() {
        assert_eq!(
            strip_markdown_for_speech("**bold** and _it_"),
            "bold and it"
        );
        assert_eq!(
            strip_markdown_for_speech("[a link](https://x.y) ![alt](i.png)"),
            "a link alt"
        );
        assert_eq!(
            strip_markdown_for_speech("## Head\n- one\n* two\n1. three"),
            "Head\none\ntwo\nthree"
        );
        assert_eq!(
            strip_markdown_for_speech("2 * 3 * 4 and snake_case_name"),
            "2 * 3 * 4 and snake_case_name"
        );
        assert_eq!(strip_markdown_for_speech("`code` ~~gone~~"), "code gone");
        assert_eq!(
            strip_markdown_for_speech("| a | b |\n|---|---|\n| 1 | 2 |"),
            "a, b.\n1, 2"
        );
        assert_eq!(strip_markdown_for_speech("a  \n\n\n\nb"), "a\n\nb");
        // JavaScript's multiline ^ also starts a line after a lone CR or U+2028.
        assert_eq!(
            strip_markdown_for_speech("a\r2) b\u{2028}- c"),
            "a\rb\u{2028}c"
        );
    }
}
