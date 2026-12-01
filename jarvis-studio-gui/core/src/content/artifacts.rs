//! The pure parts of `src/brain/artifacts.ts`: what the writer model is asked, what is
//! made of its reply, and how a document becomes a printable page. Storage (IndexedDB)
//! and the model call stay in TypeScript.
//!
//! **[`document_html`] is security-relevant** (docs/SECURITY.md): it turns
//! model-written Markdown into HTML for the print preview. Nothing but this module's
//! own tags is ever emitted; every byte of document text goes through [`escape_html`].
//! No link or image syntax is interpreted, so a `javascript:` URL is only text.

use super::formatting::{document_blocks, inline_markdown_segments, DocBlock, InlineSegment};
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

/// The receipt keeps the id in a fixed place: the model passes it back as `edit_id`,
/// and a restored chat finds its cards by it (useChatActivity).
pub fn receipt(kind: Kind, language: &str, title: &str, id: &str, changed: bool) -> String {
    let what = if kind == Kind::Code {
        js::trim(&format!("{language} code")).to_owned()
    } else {
        kind.noun().to_owned()
    };
    format!(
        "{} the {what} \"{title}\" (artifact {id}). It's in the chat as a card: tap it to open it.",
        if changed { "Updated" } else { "Made" }
    )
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

/// Text made safe for HTML element content or a double-quoted attribute.
pub fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
    out
}

fn inline_html(s: &str) -> String {
    inline_markdown_segments(s)
        .iter()
        .map(|p| match p {
            InlineSegment::Bold { content } => format!("<strong>{}</strong>", escape_html(content)),
            InlineSegment::BoldItalic { content } => {
                format!("<strong><em>{}</em></strong>", escape_html(content))
            }
            InlineSegment::Text { content } => escape_html(content),
        })
        .collect()
}

const PRINT_CSS: &str =
    "@page{margin:18mm 16mm}body{font:11pt/1.55 Georgia,'Noto Serif',serif;color:#111}\
h1,h2,h3,h4,h5,h6{font-family:Helvetica,Arial,sans-serif;break-after:avoid}\
h1{font-size:20pt;margin:0 0 10pt}h2{font-size:15pt;margin:16pt 0 6pt}\
h3,h4,h5,h6{font-size:12pt;margin:12pt 0 4pt}p,li,blockquote{white-space:pre-line}\
blockquote{margin:0 0 8pt;padding-left:10pt;border-left:3px solid #999;color:#444}\
pre{font:9.5pt/1.45 'Courier New',monospace;background:#f4f4f4;padding:8pt;\
white-space:pre-wrap;break-inside:avoid}table{border-collapse:collapse;margin:0 0 10pt}\
th,td{border:1px solid #bbb;padding:4pt 8pt;text-align:left}th{background:#eee}\
hr{border:0;border-top:1px solid #bbb}";

fn table_row(row: &[String], tag: &str) -> String {
    let cells: String = row
        .iter()
        .map(|c| format!("<{tag}>{}</{tag}>", inline_html(c)))
        .collect();
    format!("<tr>{cells}</tr>")
}

fn block_html(block: &DocBlock) -> String {
    match block {
        DocBlock::Heading { level, content } => {
            format!("<h{level}>{}</h{level}>", inline_html(content))
        }
        DocBlock::List { ordered, items } => {
            let tag = if *ordered { "ol" } else { "ul" };
            let items: String = items
                .iter()
                .map(|i| format!("<li>{}</li>", inline_html(i)))
                .collect();
            format!("<{tag}>{items}</{tag}>")
        }
        DocBlock::Quote { content } => format!("<blockquote>{}</blockquote>", inline_html(content)),
        DocBlock::Code { content } => format!("<pre>{}</pre>", escape_html(content)),
        DocBlock::Rule => "<hr>".to_owned(),
        DocBlock::Table { header, rows } => {
            let body: String = rows.iter().map(|r| table_row(r, "td")).collect();
            format!(
                "<table><thead>{}</thead><tbody>{body}</tbody></table>",
                table_row(header, "th")
            )
        }
        DocBlock::Text { content } => format!("<p>{}</p>", inline_html(content)),
    }
}

/// A document as a printable page, for Save as PDF: the blocks the app shows, every
/// bit of text escaped.
pub fn document_html(title: &str, markdown: &str) -> String {
    let body = document_blocks(markdown)
        .iter()
        .map(block_html)
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>{}</title>\
         <style>{PRINT_CSS}</style></head><body>{body}</body></html>",
        escape_html(title)
    )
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

/// What `fileName` needs of an artifact.
#[derive(Debug, Clone, Deserialize)]
pub struct NamedArtifact {
    pub title: String,
    pub kind: Kind,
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
    let ext = match a.kind {
        Kind::Page => "html",
        Kind::Doc => "md",
        Kind::Code => extension(&a.language.as_deref().unwrap_or("").to_lowercase()),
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
    fn documents_print_as_html() {
        let html = document_html(
            "Plan",
            "# Head\n\nText **b**\n\n- a\n\n| x | y |\n|---|---|\n| 1 | 2 |",
        );
        assert!(html.starts_with(
            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Plan</title><style>"
        ));
        assert!(html.contains("<h1>Head</h1>"));
        assert!(html.contains("<p>Text <strong>b</strong></p>"));
        assert!(html.contains("<ul><li>a</li></ul>"));
        assert!(html.contains("<table><thead><tr><th>x</th><th>y</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>"));
        assert!(html.ends_with("</body></html>"));
    }

    /// The tags in a print page that this module did not write itself.
    fn foreign_markup(html: &str) -> bool {
        let body = html.split("</style></head><body>").nth(1).unwrap_or("");
        let allowed = [
            "p",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "ul",
            "ol",
            "li",
            "blockquote",
            "pre",
            "hr",
            "table",
            "thead",
            "tbody",
            "tr",
            "th",
            "td",
            "strong",
            "em",
            "body",
            "html",
        ];
        body.split('<').skip(1).any(|piece| {
            let name: String = piece
                .trim_start_matches('/')
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric())
                .collect();
            !allowed.contains(&name.as_str())
        })
    }

    #[test]
    fn hostile_markdown_cannot_inject_markup() {
        let hostile = [
            "<script>alert(1)</script>",
            "# <img src=x onerror=alert(1)>",
            "**<b onclick=x>bold</b>**",
            "- <iframe src=javascript:alert(1)>",
            "> <svg/onload=alert(1)>",
            "```\n</pre><script>alert(1)</script>\n```",
            "| <script> | \"><script> |\n|---|---|\n| <x> | \" onmouseover=\"alert(1) |",
            "[click](javascript:alert(1)) ![x](javascript:alert(1))",
            "\"><script>alert(1)</script>",
            "***<script>***",
        ];
        for md in hostile {
            let html = document_html("\"><script>alert(1)</script>", md);
            assert!(!foreign_markup(&html), "markup leaked from {md:?}: {html}");
            assert!(!html.contains("<script"), "{md:?}");
            assert!(!html.contains("<a "), "a link was made from {md:?}");
            assert!(!html.contains("<img"), "{md:?}");
        }
    }

    #[test]
    fn hostile_text_is_escaped_in_every_position() {
        let html = document_html("t\"<>&", "x \"q\" <b> & **\"<i>\"**");
        assert!(html.contains("<title>t&quot;&lt;&gt;&amp;</title>"));
        assert!(html.contains(
            "<p>x &quot;q&quot; &lt;b&gt; &amp; <strong>&quot;&lt;i&gt;&quot;</strong></p>"
        ));
        // Links stay text: nothing becomes an anchor or an attribute.
        let link = document_html("t", "[go](javascript:alert(1))");
        assert!(link.contains("<p>[go](javascript:alert(1))</p>"));
        // A code block's text is escaped too and can't close its own <pre>.
        let code = document_html("t", "```\n</pre><script>x</script>\n```");
        assert!(code.contains("<pre>&lt;/pre&gt;&lt;script&gt;x&lt;/script&gt;</pre>"));
        assert_eq!(escape_html("&<>\"'"), "&amp;&lt;&gt;&quot;'");
    }

    #[test]
    fn file_names_are_safe_and_typed() {
        let named = |title: &str, kind, language: Option<&str>| NamedArtifact {
            title: title.into(),
            kind,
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
