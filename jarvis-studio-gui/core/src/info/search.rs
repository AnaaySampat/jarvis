//! Web search answers: Gemini Google-Search grounding (primary), then Tavily and
//! Keenable (backups).
//!
//! The shell walks the grounding models and keys and POSTs; this module writes the
//! system prompt and reads the replies.

use super::soft::{read, Soft};
use super::ToolResult;
use crate::js;
use serde::Deserialize;
use serde_json::{json, Value};

/// The system instruction for a grounded search. `today` is the formatted date (the
/// shell owns the clock and locale); `place` is where the user is, or empty.
pub fn grounded_system_prompt(today: &str, place: &str) -> String {
    let mut bits = vec![
        "You are JARVIS. Answer the user's question directly and concisely from live web \
         search results. State figures and names precisely; don't hedge."
            .to_string(),
        format!(
            "Today's date is {today}. For 'best/top/latest/current' questions, prefer the MOST \
             recent information and say which year or edition it reflects."
        ),
    ];
    let place = js::trim(place);
    if !place.is_empty() {
        bits.push(format!(
            "The user is in {place}. For 'near me'/'nearest'/'around here' questions, assume \
             this location unless they name a different place."
        ));
    }
    bits.join("\n\n")
}

#[derive(Default, Deserialize)]
struct Grounded {
    #[serde(default)]
    candidates: Soft<Vec<Soft<Candidate>>>,
    #[serde(default, rename = "promptFeedback")]
    prompt_feedback: Soft<PromptFeedback>,
}

#[derive(Default, Deserialize)]
struct PromptFeedback {
    #[serde(default, rename = "blockReason")]
    block_reason: Soft<String>,
}

#[derive(Default, Deserialize)]
struct Candidate {
    #[serde(default)]
    content: Soft<Content>,
    #[serde(default, rename = "finishReason")]
    finish_reason: Soft<String>,
    #[serde(default, rename = "groundingMetadata")]
    grounding_metadata: Soft<GroundingMetadata>,
}

#[derive(Default, Deserialize)]
struct Content {
    #[serde(default)]
    parts: Soft<Vec<Soft<Part>>>,
}

#[derive(Default, Deserialize)]
struct Part {
    #[serde(default)]
    text: Soft<String>,
}

#[derive(Default, Deserialize)]
struct GroundingMetadata {
    #[serde(default, rename = "groundingChunks")]
    grounding_chunks: Soft<Vec<Soft<Chunk>>>,
}

#[derive(Default, Deserialize)]
struct Chunk {
    #[serde(default)]
    web: Soft<Web>,
}

#[derive(Default, Deserialize)]
struct Web {
    #[serde(default)]
    uri: Soft<String>,
    #[serde(default)]
    title: Soft<String>,
}

/// The sources behind a grounded answer, deduplicated by address (or title when a
/// chunk has no address), for the HUD's citations.
fn sources(meta: &GroundingMetadata) -> Vec<Value> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for chunk in meta.grounding_chunks.get().into_iter().flatten() {
        let web = chunk.get().and_then(|c| c.web.get());
        let uri = js::trim(web.map_or("", |w| w.uri.or_empty()));
        let title = js::trim(web.map_or("", |w| w.title.or_empty()));
        let key = if uri.is_empty() { title } else { uri };
        if key.is_empty() || seen.iter().any(|s| s == key) {
            continue;
        }
        seen.push(key.to_string());
        let shown = if title.is_empty() { uri } else { title };
        out.push(json!({ "title": shown, "uri": uri }));
    }
    out
}

/// The answer in a grounded `generateContent` reply — or WHY there isn't one. A bare
/// "no clear answer" is what once let a MAX_TOKENS failure look like "search just
/// doesn't work" instead of a fixable request-shape mistake.
pub fn grounded_answer(json: Value) -> ToolResult {
    let reply: Grounded = read(json);
    let candidate = reply
        .candidates
        .get()
        .and_then(|c| c.first())
        .and_then(|c| c.get());
    let text: String = candidate
        .and_then(|c| c.content.get())
        .and_then(|c| c.parts.get())
        .into_iter()
        .flatten()
        .map(|p| p.get().map_or("", |p| p.text.or_empty()))
        .collect();
    let text = js::trim(&text);
    if text.is_empty() {
        let why = candidate
            .and_then(|c| c.finish_reason.get())
            .or_else(|| {
                reply
                    .prompt_feedback
                    .get()
                    .and_then(|f| f.block_reason.get())
            })
            .map_or("", String::as_str);
        return ToolResult::fail(
            if js::test(r"SAFETY|BLOCK|PROHIBITED|RECITATION", "i", why) {
                "That search came back blocked by Google's filters, sir.".to_string()
            } else {
                let tail = if why.is_empty() {
                    String::new()
                } else {
                    format!(" ({why})")
                };
                format!("I couldn't find a clear answer to that just now, sir.{tail}")
            },
        );
    }
    let found = candidate
        .and_then(|c| c.grounding_metadata.get())
        .map(sources)
        .unwrap_or_default();
    ToolResult::ok(text, Some(json!({ "sources": found })))
}

/// A backup search API's reply. Tavily and Keenable send the same shape, except that a
/// hit's text is Tavily's `content` and Keenable's `snippet`, and only Tavily answers.
#[derive(Default, Deserialize)]
struct SearchReply {
    #[serde(default)]
    answer: Soft<String>,
    #[serde(default)]
    results: Soft<Vec<Soft<Hit>>>,
}

#[derive(Default, Deserialize)]
struct Hit {
    #[serde(default)]
    title: Soft<String>,
    #[serde(default)]
    url: Soft<String>,
    #[serde(default)]
    content: Soft<String>,
    #[serde(default)]
    snippet: Soft<String>,
}

impl Hit {
    fn text(&self) -> &str {
        match self.content.or_empty() {
            "" => self.snippet.or_empty(),
            content => content,
        }
    }
}

/// The answer in a Tavily `/search` reply: its own answer, then the top three
/// snippets; the sources are every hit that has an address.
pub fn tavily_result(json: Value) -> ToolResult {
    search_result(json)
}

/// The answer in a Keenable `/v1/search` reply, read exactly as Tavily's is. It has
/// no answer of its own, so it is the top three snippets.
pub fn keenable_result(json: Value) -> ToolResult {
    search_result(json)
}

fn search_result(json: Value) -> ToolResult {
    let reply: SearchReply = read(json);
    let hits: Vec<&Hit> = reply
        .results
        .get()
        .into_iter()
        .flatten()
        .filter_map(|h| h.get())
        .filter(|h| !h.text().is_empty() || !h.title.or_empty().is_empty())
        .collect();
    let snippets: Vec<String> = hits
        .iter()
        .take(3)
        .map(|h| format!("- {}: {}", h.title.or_empty(), h.text()))
        .collect();
    let answer = reply.answer.get().map_or("", |a| js::trim(a));
    let summary = [answer.to_string(), snippets.join("\n")]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    if summary.is_empty() {
        return ToolResult::fail("no results");
    }
    let sources: Vec<Value> = hits
        .iter()
        .filter(|h| !h.url.or_empty().is_empty())
        .map(|h| {
            let title = if h.title.or_empty().is_empty() {
                h.url.or_empty()
            } else {
                h.title.or_empty()
            };
            json!({ "title": title, "uri": h.url.or_empty() })
        })
        .collect();
    ToolResult::ok(summary, Some(json!({ "sources": sources })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_prompt_mentions_the_date_and_only_a_known_place() {
        let p = grounded_system_prompt("Tuesday, 1 December 2026", "");
        assert!(p.contains("Today's date is Tuesday, 1 December 2026."));
        assert!(!p.contains("The user is in"));
        let p = grounded_system_prompt("d", "  Pune ");
        assert!(p.ends_with("The user is in Pune. For 'near me'/'nearest'/'around here' questions, assume this location unless they name a different place."));
        assert_eq!(p.matches("\n\n").count(), 2);
    }

    #[test]
    fn a_grounded_answer_carries_deduplicated_sources() {
        let r = grounded_answer(json!({"candidates": [{
            "content": {"parts": [{"text": " The "}, {"text": "answer. "}]},
            "groundingMetadata": {"groundingChunks": [
                {"web": {"uri": "https://a.example", "title": "A"}},
                {"web": {"uri": "https://a.example", "title": "A again"}},
                {"web": {"title": "Only title"}},
                {"web": {"uri": " https://b.example "}},
                {"web": {}},
                {}
            ]}
        }]}));
        assert!(r.ok);
        assert_eq!(r.summary, "The answer.");
        assert_eq!(
            r.data,
            Some(json!({"sources": [
                {"title": "A", "uri": "https://a.example"},
                {"title": "Only title", "uri": ""},
                {"title": "https://b.example", "uri": "https://b.example"},
            ]}))
        );
    }

    #[test]
    fn an_empty_answer_says_why() {
        let r =
            grounded_answer(json!({"candidates": [{"finishReason": "MAX_TOKENS", "content": {}}]}));
        assert!(!r.ok);
        assert_eq!(
            r.summary,
            "I couldn't find a clear answer to that just now, sir. (MAX_TOKENS)"
        );
        let r = grounded_answer(json!({"candidates": [{"finishReason": "SAFETY"}]}));
        assert_eq!(
            r.summary,
            "That search came back blocked by Google's filters, sir."
        );
        let r = grounded_answer(json!({"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}}));
        assert_eq!(
            r.summary,
            "That search came back blocked by Google's filters, sir."
        );
        assert_eq!(
            grounded_answer(json!({})).summary,
            "I couldn't find a clear answer to that just now, sir."
        );
        // `finishReason ?? blockReason`: an empty finish reason still wins.
        let r = grounded_answer(json!({"candidates": [{"finishReason": ""}],
                                        "promptFeedback": {"blockReason": "SAFETY"}}));
        assert_eq!(
            r.summary,
            "I couldn't find a clear answer to that just now, sir."
        );
    }

    #[test]
    fn tavily_prefers_its_answer_then_three_snippets() {
        let r = tavily_result(json!({
            "answer": " Forty-two. ",
            "results": [
                {"title": "One", "url": "https://1", "content": "c1"},
                {"title": "", "url": "https://2", "content": ""},
                {"url": "https://3", "content": "c3"},
                {"title": "Four", "content": "c4"},
                {"title": "Five", "url": "https://5", "content": "c5"},
            ]
        }));
        assert!(r.ok);
        assert_eq!(r.summary, "Forty-two.\n\n- One: c1\n- : c3\n- Four: c4");
        assert_eq!(
            r.data,
            Some(json!({"sources": [
                {"title": "One", "uri": "https://1"},
                {"title": "https://3", "uri": "https://3"},
                {"title": "Five", "uri": "https://5"},
            ]}))
        );
    }

    #[test]
    fn keenable_reads_snippets_and_ignores_the_empty_description() {
        let r = keenable_result(json!({
            "query": "who won",
            "mode": "pro",
            "results": [
                {"title": "Final report", "url": "https://ex.com/a",
                 "snippet": "Spain beat England 2-1.", "description": ""},
                {"title": "", "url": "https://ex.com/b", "snippet": ""},
                {"title": "Two", "snippet": "s2"},
                {"title": "Three", "url": "https://ex.com/c", "snippet": "s3"},
                {"title": "Four", "url": "https://ex.com/d", "snippet": "s4"},
            ]
        }));
        assert!(r.ok);
        assert_eq!(
            r.summary,
            "- Final report: Spain beat England 2-1.\n- Two: s2\n- Three: s3"
        );
        assert_eq!(
            r.data,
            Some(json!({"sources": [
                {"title": "Final report", "uri": "https://ex.com/a"},
                {"title": "Three", "uri": "https://ex.com/c"},
                {"title": "Four", "uri": "https://ex.com/d"},
            ]}))
        );
        let r = keenable_result(json!({"results": []}));
        assert_eq!((r.ok, r.summary.as_str()), (false, "no results"));
    }

    #[test]
    fn tavily_with_nothing_is_no_results() {
        let r = tavily_result(json!({"results": [{"url": "https://x"}]}));
        assert_eq!((r.ok, r.summary.as_str()), (false, "no results"));
        assert!(!tavily_result(json!(null)).ok);
    }
}
