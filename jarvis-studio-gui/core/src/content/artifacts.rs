//! The pure parts of `src/brain/artifacts.ts`: what the writer model is asked, what is
//! made of its reply, receipts, file names and the viewer's error bar. Storage
//! (IndexedDB) and the model call stay in TypeScript.
//!
//! So does `documentHtml`, the printable page: it must draw exactly the blocks the app
//! shows, and that Markdown parser (`formatting.ts`) stays TypeScript because the chat
//! renderer calls it per paragraph and per table cell on every render.

use crate::js;
use serde::{Deserialize, Serialize};

/// What an artifact is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Page,
    Doc,
    Code,
}

impl Kind {
    fn ask(self) -> &'static str {
        match self {
            Kind::Page => {
                "Write ONE complete, self-contained HTML file: inline <style> and <script>, libraries only \
                 from https CDNs (cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com). It opens full-screen \
                 on a phone: include the viewport meta tag, design for a portrait screen about 400px wide \
                 with controls big enough to tap, and make it look polished. It can't reach JARVIS, the \
                 phone or any files: keep its data in the page or in localStorage. Reply with only the \
                 file, from <!DOCTYPE html> to </html>."
            }
            Kind::Doc => {
                "Write the document in Markdown, using only # headings, paragraphs, - or 1. lists, \
                 **bold**, > quotes, ``` code blocks and | tables: no other Markdown and no HTML. Reply \
                 with only the document."
            }
            Kind::Code => {
                "Write the code. Reply with only the code (comments are fine): no Markdown fences and \
                 nothing before or after it."
            }
        }
    }

    fn noun(self) -> &'static str {
        match self {
            Kind::Page => "web page",
            Kind::Doc => "document",
            Kind::Code => "code",
        }
    }
}

/// A chat message for the writer call (the `role` and `content` the TypeScript
/// `ChatMessage` has; the writer needs no more).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Message {
    pub role: &'static str,
    pub content: String,
}

/// The two messages for the model call that writes (or rewrites) an artifact.
pub fn writer_messages(
    kind: Kind,
    title: &str,
    request: &str,
    language: &str,
    current: Option<&str>,
) -> Vec<Message> {
    let what = if kind == Kind::Code {
        let language = if language.is_empty() {
            "source"
        } else {
            language
        };
        format!("{language} code")
    } else {
        format!("a {}", kind.noun())
    };
    let current = current.filter(|c| !c.is_empty());
    let mut system = format!("You write {what} for JARVIS's user. {}", kind.ask());
    if current.is_some() {
        system.push_str(
            " You are changing an existing version: reply with the WHOLE new version with the \
             change made, never a diff or only the part that changed.",
        );
    }
    // "Build" keeps the write on the stronger models (policy::task_model_class).
    let mut user = format!("Build {what}: \"{title}\".\n\n{request}");
    if let Some(current) = current {
        user.push_str(&format!(
            "\n\nTHE CURRENT VERSION:\n<<<CURRENT\n{current}\nCURRENT>>>"
        ));
    }
    vec![
        Message {
            role: "system",
            content: system,
        },
        Message {
            role: "user",
            content: user,
        },
    ]
}

/// The content out of a model's reply: without a Markdown fence around it or chatter
/// about it.
pub fn clean_output(kind: Kind, text: &str) -> String {
    let t = js::trim(text);
    // A document can hold code blocks of its own: only a fence around the whole of it goes.
    if kind == Kind::Doc {
        let whole = js::re(r"^```(?:markdown|md)?[ \t]*\n([\s\S]*?)\n?```$", "i");
        let unfenced = whole.replace(t, "${1}");
        return js::trim(&unfenced).to_owned();
    }
    let fenced = js::re(r"```[^\n]*\n([\s\S]*?)\n?```", "").captures(t);
    let body = js::trim(
        fenced
            .as_ref()
            .and_then(|c| c.get(1))
            .map_or(t, |m| m.as_str()),
    );
    if kind != Kind::Page {
        return body.to_owned();
    }
    match js::re(r"<!doctype html|<html", "i").find(body) {
        Some(m) if m.start() > 0 => body.get(m.start()..).unwrap_or(body).to_owned(),
        _ => body.to_owned(),
    }
}

/// The sentence a receipt ends with: for the model, which mentions the card. A reply
/// read to the user drops it with the id ([`spoken_receipt`]).
pub const CARD_NOTE: &str = "It's in the chat as a card: tap it to open it.";

/// The receipt keeps the id in a fixed place: the model passes it back as `edit_id`,
/// and a restored chat finds its cards by it (useChatActivity).
pub fn receipt(kind: Kind, language: &str, title: &str, id: &str, changed: bool) -> String {
    let what = if kind == Kind::Code {
        js::trim(&format!("{language} code")).to_owned()
    } else {
        kind.noun().to_owned()
    };
    format!(
        "{} the {what} \"{title}\" (artifact {id}). {CARD_NOTE}",
        if changed { "Updated" } else { "Made" }
    )
}

/// A receipt as the user hears it: without the id the model needs and the note about
/// the card they can already see. Any other text is returned as it is.
pub fn spoken_receipt(text: &str) -> String {
    let without_id = js::re(r"\s*\(artifact [A-Za-z0-9_-]+\)", "").replace_all(text, "");
    js::trim(&without_id.replace(CARD_NOTE, "")).to_owned()
}

/// One change the editor tool (`edit_artifact`) makes to an artifact's text: `find`
/// becomes `text`. `find` must occur exactly once, so a change never lands in the wrong
/// place or in several; an empty `find` adds `text` at the end. `Err` says why not.
pub fn apply_edit(content: &str, find: &str, text: &str) -> Result<String, String> {
    if find.is_empty() {
        if text.trim().is_empty() {
            return Err(
                "Say what to change: the exact text to replace, and what replaces it.".into(),
            );
        }
        let kept = content.trim_end();
        return Ok(if kept.is_empty() {
            text.to_owned()
        } else {
            format!("{kept}\n\n{text}")
        });
    }
    match content.matches(find).count() {
        0 => Err(
            "That text isn't in it, word for word: read it again and copy the exact words.".into(),
        ),
        1 => Ok(content.replacen(find, text, 1)),
        n => Err(format!(
            "That text is in it {n} times: include more of the words around it so it matches once."
        )),
    }
}

/// The artifact a receipt names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Receipt {
    pub id: String,
    pub title: String,
}

/// The artifact a receipt names: its title from the receipt too, since an edit's call
/// may leave the title out.
pub fn receipt_of(summary: &str) -> Option<Receipt> {
    let caps = js::re(r#""(.*)" \(artifact ([a-z0-9]+)\)"#, "").captures(summary)?;
    Some(Receipt {
        id: caps.get(2)?.as_str().to_owned(),
        title: caps.get(1)?.as_str().to_owned(),
    })
}

/// File extension for a code artifact's language name (lower-case); `txt` if unknown.
fn extension(language: &str) -> &'static str {
    match language {
        "python" => "py",
        "javascript" => "js",
        "typescript" => "ts",
        "java" => "java",
        "kotlin" => "kt",
        "c" => "c",
        "c++" | "cpp" => "cpp",
        "c#" | "csharp" => "cs",
        "go" => "go",
        "rust" => "rs",
        "swift" => "swift",
        "php" => "php",
        "ruby" => "rb",
        "sql" => "sql",
        "bash" | "shell" => "sh",
        "html" => "html",
        "css" => "css",
        "json" => "json",
        "dart" => "dart",
        "r" => "r",
        "lua" => "lua",
        _ => "txt",
    }
}

/// What `fileName` needs of an artifact. The kind is read as text: anything but a
/// page or a document is named like code, as the TypeScript did.
#[derive(Debug, Clone, Deserialize)]
pub struct NamedArtifact {
    pub title: String,
    pub kind: String,
    #[serde(default)]
    pub language: Option<String>,
}

/// The file an artifact is saved or shared as.
pub fn file_name(a: &NamedArtifact) -> String {
    let squashed = js::re(r"[^\p{L}\p{N}]+", "g").replace_all(&a.title, "-");
    let trimmed = js::re(r"^-+|-+$", "g").replace_all(&squashed, "");
    let mut base = js::utf16_slice(&trimmed, 0, 60);
    if base.is_empty() {
        base = "jarvis".to_owned();
    }
    let ext = match a.kind.as_str() {
        "page" => "html",
        "doc" => "md",
        _ => extension(&a.language.as_deref().unwrap_or("").to_lowercase()),
    };
    format!("{base}.{ext}")
}

/// Shows a page's errors on the page: a blank screen otherwise tells the user nothing
/// to ask JARVIS to fix. Capture phase, so a library that failed to load (offline)
/// shows too.
const ERROR_BAR: &str = "<script>addEventListener(\"error\",function(e){var d=document.createElement(\"div\");\
d.textContent=\"\\u26a0 \"+(e.message||(\"Couldn't load \"+((e.target&&(e.target.src||e.target.href))||\"part of the page\")));\
d.style.cssText=\"position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#b00020;\
color:#fff;font:13px/1.4 sans-serif;padding:8px 12px\";(document.body||document.documentElement)\
.appendChild(d)},true)</script>";

/// The page as the viewer runs it. After `<head>` or the doctype: a script ahead of the
/// doctype would drop the page into quirks mode.
pub fn runnable_page(html: &str) -> String {
    let at = js::re(r"<head[^>]*>", "i")
        .find(html)
        .or_else(|| js::re(r"<!doctype[^>]*>", "i").find(html));
    match at {
        Some(m) => format!(
            "{}{ERROR_BAR}{}",
            html.get(..m.end()).unwrap_or(""),
            html.get(m.end()..).unwrap_or("")
        ),
        None => format!("{ERROR_BAR}{html}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edit_changes_exactly_one_place() {
        assert_eq!(
            apply_edit("a cat. a dog.", "a dog", "a fox"),
            Ok("a cat. a fox.".into())
        );
        assert_eq!(
            apply_edit("keep this. cut this.", " cut this.", ""),
            Ok("keep this.".into())
        );
        assert!(apply_edit("a cat. a cat.", "a cat", "x")
            .unwrap_err()
            .contains("2 times"));
        assert!(apply_edit("a cat.", "a dog", "x")
            .unwrap_err()
            .contains("isn't in it"));
        assert_eq!(
            apply_edit("# Notes\n", "", "More."),
            Ok("# Notes\n\nMore.".into())
        );
        assert_eq!(apply_edit("", "", "First."), Ok("First.".into()));
        assert!(apply_edit("x", "", "  ").is_err());
    }

    #[test]
    fn the_writer_is_told_what_to_write() {
        let m = writer_messages(Kind::Code, "Sorter", "sort a list", "", None);
        assert_eq!(m.len(), 2);
        assert!(m[0]
            .content
            .starts_with("You write source code for JARVIS's user."));
        assert_eq!(
            m[1].content,
            "Build source code: \"Sorter\".\n\nsort a list"
        );
        let edit = writer_messages(Kind::Page, "T", "r", "", Some("<html>"));
        assert!(edit[0].content.contains("WHOLE new version"));
        assert!(edit[1].content.ends_with("<<<CURRENT\n<html>\nCURRENT>>>"));
        assert!(edit[1].content.starts_with("Build a web page:"));
    }

    #[test]
    fn replies_are_unwrapped() {
        assert_eq!(
            clean_output(Kind::Doc, "```markdown\n# Hi\n\n```rs\nx\n```\n```"),
            "# Hi\n\n```rs\nx\n```"
        );
        assert_eq!(clean_output(Kind::Doc, "  # Hi  "), "# Hi");
        assert_eq!(
            clean_output(Kind::Code, "Sure:\n```py\nprint(1)\n```\nDone"),
            "print(1)"
        );
        assert_eq!(clean_output(Kind::Code, "print(1)"), "print(1)");
        assert_eq!(
            clean_output(Kind::Page, "Here:\n<!DOCTYPE html><p>x"),
            "<!DOCTYPE html><p>x"
        );
        assert_eq!(clean_output(Kind::Page, "<html></html>"), "<html></html>");
    }

    #[test]
    fn receipts_round_trip() {
        let text = receipt(Kind::Code, "rust", "My \"tool\"", "abc12", false);
        assert!(text.starts_with("Made the rust code \"My \"tool\"\" (artifact abc12)."));
        assert_eq!(
            receipt_of(&text),
            Some(Receipt {
                id: "abc12".into(),
                title: "My \"tool\"".into()
            })
        );
        assert_eq!(receipt_of("nothing here"), None);
        assert!(receipt(Kind::Code, "", "T", "x", true).starts_with("Updated the code \"T\""));
        assert!(receipt(Kind::Doc, "", "T", "x", false).starts_with("Made the document"));
    }

    #[test]
    fn file_names_are_safe_and_typed() {
        let named = |title: &str, kind: Kind, language: Option<&str>| NamedArtifact {
            title: title.into(),
            kind: match kind {
                Kind::Page => "page",
                Kind::Doc => "doc",
                Kind::Code => "code",
            }
            .into(),
            language: language.map(Into::into),
        };
        assert_eq!(
            file_name(&named("My Page!", Kind::Page, None)),
            "My-Page.html"
        );
        assert_eq!(
            file_name(&named("../../etc/passwd", Kind::Doc, None)),
            "etc-passwd.md"
        );
        assert_eq!(file_name(&named("***", Kind::Doc, None)), "jarvis.md");
        assert_eq!(
            file_name(&named("Sort", Kind::Code, Some("Python"))),
            "Sort.py"
        );
        assert_eq!(
            file_name(&named("Sort", Kind::Code, Some("cobol"))),
            "Sort.txt"
        );
        assert_eq!(file_name(&named("Sort", Kind::Code, None)), "Sort.txt");
        assert_eq!(file_name(&named("Café ñ", Kind::Doc, None)), "Café-ñ.md");
        assert_eq!(
            file_name(&named(&"a".repeat(80), Kind::Doc, None)).len(),
            63
        );
        // A kind the TypeScript didn't know is named like code, not refused.
        let odd = NamedArtifact {
            title: "x".into(),
            kind: "sheet".into(),
            language: Some("Rust".into()),
        };
        assert_eq!(file_name(&odd), "x.rs");
    }

    #[test]
    fn hostile_titles_keep_only_letters_and_digits() {
        for title in [
            "../../etc/passwd",
            "..\\..\\x",
            "a/b\\c:d*e?f\"g<h>i|j",
            "$(rm -rf ~)`x`",
            "x\0y\nz",
            "</script><img onerror=1>",
            "javascript:alert(1)",
            "\u{202e}exe.txt",
        ] {
            let name = file_name(&NamedArtifact {
                title: title.into(),
                kind: "doc".into(),
                language: None,
            });
            let base = name.strip_suffix(".md").unwrap_or("");
            assert!(!base.is_empty(), "{title:?}");
            assert!(
                base.split('-')
                    .all(|w| !w.is_empty() && w.chars().all(char::is_alphanumeric)),
                "{title:?} -> {name:?}"
            );
        }
    }

    #[test]
    fn hostile_pages_still_get_one_error_bar_in_the_right_place() {
        // A `<header>` matches `<head[^>]*>` (as in the TypeScript); the bar lands after it.
        assert!(runnable_page("<header><p>x").starts_with("<header><script>"));
        // `>` inside a quoted attribute ends the match early, as the TypeScript's did.
        assert!(runnable_page("<HEAD data-x='>'>y").starts_with("<HEAD data-x='><script>"));
        let page = runnable_page("<!doctype html><head></script><script>alert(1)</script>");
        assert_eq!(page.matches(ERROR_BAR).count(), 1);
        assert!(page.starts_with("<!doctype html><head><script>addEventListener"));
        assert!(page.ends_with("</script></script><script>alert(1)</script>"));
    }

    #[test]
    fn receipts_are_not_read_from_lookalikes() {
        assert_eq!(receipt_of("\"x\" (artifact ABC)"), None);
        assert_eq!(receipt_of("\"x\" (artifact ../1)"), None);
        assert_eq!(receipt_of("\"a\nb\" (artifact a1)"), None);
        assert_eq!(receipt_of("\"a\" \"b\u{2028}c\" (artifact a1)"), None);
    }

    #[test]
    fn pages_get_the_error_bar_after_the_head_or_doctype() {
        let page =
            runnable_page("<!DOCTYPE html><html><head><title>x</title></head><body></body></html>");
        assert!(page.starts_with("<!DOCTYPE html><html><head><script>addEventListener"));
        let doctype_only = runnable_page("<!doctype html><p>hi");
        assert!(doctype_only.starts_with("<!doctype html><script>"));
        assert!(doctype_only.ends_with("</script><p>hi"));
        assert!(runnable_page("<p>hi").starts_with("<script>"));
    }
}
