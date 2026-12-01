//! Image-generation replies (Gemini `generateContent` with an image part).

use super::fmt::js_num;
use super::soft::{read, Soft};
use super::ToolResult;
use crate::js;
use serde::Deserialize;
use serde_json::{json, Value};

/// The API's own `error.message`, when the failure body carries one.
fn api_error_message(body: &str) -> String {
    #[derive(Default, Deserialize)]
    struct Body {
        #[serde(default)]
        error: Soft<ErrorBody>,
    }
    #[derive(Default, Deserialize)]
    struct ErrorBody {
        #[serde(default)]
        message: Soft<Value>,
    }
    let Ok(parsed) = serde_json::from_str::<Value>(body) else {
        return String::new();
    };
    let body: Body = read(parsed);
    let message = body.error.get().and_then(|e| e.message.get());
    match message {
        Some(Value::String(s)) => js::trim(s).to_string(),
        Some(Value::Number(n)) => n.as_f64().map_or(String::new(), js_num),
        _ => String::new(),
    }
}

/// Why image generation failed, in words that point at the actual remedy.
///
/// `limit: 0` is the case worth naming: it does NOT mean a spent allowance, it means
/// this key was never given any image quota — so "it should free up shortly" (the
/// app's normal rate-limit line, and what the chat model paraphrased on its own)
/// sends the user off to wait for something that will never happen.
pub fn image_gen_failure(status: f64, body: &str) -> String {
    if js::test(r"limit:\s*0\b", "i", body) {
        return "Image generation isn't included in your Gemini key's free tier, sir — Google \
                allocates it zero requests, so this isn't a quota that frees up later. Enable \
                billing on the key at aistudio.google.com/apikey and I'll draw it for you."
            .to_string();
    }
    if status == 429.0 {
        return "Google is rate-limiting image generation on your key just now, sir — give it a few minutes."
            .to_string();
    }
    let detail = api_error_message(body);
    if !detail.is_empty() {
        return format!("I couldn't generate that image, sir — {detail}");
    }
    let code = if status != 0.0 {
        format!(" (HTTP {})", js_num(status))
    } else {
        String::new()
    };
    format!("I couldn't generate that image, sir.{code}")
}

#[derive(Default, Deserialize)]
struct Reply {
    #[serde(default)]
    candidates: Soft<Vec<Soft<Candidate>>>,
}

#[derive(Default, Deserialize)]
struct Candidate {
    #[serde(default)]
    content: Soft<Content>,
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
    #[serde(default)]
    inline_data: Soft<Inline>,
    #[serde(default, rename = "inlineData")]
    inline_data_camel: Soft<Inline>,
}

#[derive(Default, Deserialize)]
struct Inline {
    #[serde(default)]
    data: Soft<String>,
    #[serde(default)]
    mime_type: Soft<String>,
    #[serde(default, rename = "mimeType")]
    mime_type_camel: Soft<String>,
}

fn parts(reply: &Reply) -> Vec<&Part> {
    reply
        .candidates
        .get()
        .and_then(|c| c.first())
        .and_then(Soft::get)
        .and_then(|c| c.content.get())
        .and_then(|c| c.parts.get())
        .into_iter()
        .flatten()
        .filter_map(Soft::get)
        .collect()
}

/// The first inline image in a reply, as a `data:` URL.
pub fn extract_image(json: Value) -> Option<String> {
    let reply: Reply = read(json);
    first_image(&reply)
}

fn first_image(reply: &Reply) -> Option<String> {
    parts(reply).into_iter().find_map(|p| {
        let inline = p.inline_data.get().or_else(|| p.inline_data_camel.get())?;
        let data = inline.data.get().filter(|d| !d.is_empty())?;
        let mime = inline
            .mime_type
            .get()
            .or_else(|| inline.mime_type_camel.get())
            .map_or("image/png", String::as_str);
        Some(format!("data:{mime};base64,{data}"))
    })
}

/// The tool result for a successful (HTTP 200) reply: the image and its caption, or —
/// when no image came back, which almost always means a safety block rather than a
/// transport failure — a pointer to rephrasing, since a retry would be refused
/// identically by every model on the list.
pub fn image_reply(json: Value, prompt: &str) -> ToolResult {
    let reply: Reply = read(json);
    let Some(image_url) = first_image(&reply) else {
        let mut r = ToolResult::fail(
            "That image didn't come back — the prompt was most likely blocked by content filters. Try rephrasing it.",
        );
        r.error = Some("no_image".into());
        return r;
    };
    let caption: String = parts(&reply).iter().map(|p| p.text.or_empty()).collect();
    let caption = js::trim(&caption);
    let summary = if caption.is_empty() {
        format!("Here's the image for: {prompt}")
    } else {
        caption.to_string()
    };
    ToolResult::ok(
        summary,
        Some(json!({ "imageUrl": image_url, "prompt": prompt })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_zero_limit_is_not_a_spent_allowance() {
        let body =
            "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: x";
        let s = image_gen_failure(429.0, body);
        assert!(s.contains("free tier") && s.contains("billing"));
        assert!(!js::test(r"used up|try again later|free up", "i", &s));
    }

    #[test]
    fn rate_limits_api_messages_and_bare_statuses() {
        assert!(image_gen_failure(429.0, "").contains("rate-limiting"));
        assert_eq!(
            image_gen_failure(400.0, r#"{"error":{"message":" API key not valid "}}"#),
            "I couldn't generate that image, sir — API key not valid"
        );
        assert_eq!(
            image_gen_failure(500.0, "<html>"),
            "I couldn't generate that image, sir. (HTTP 500)"
        );
        assert_eq!(
            image_gen_failure(0.0, ""),
            "I couldn't generate that image, sir."
        );
    }

    #[test]
    fn the_first_inline_image_becomes_a_data_url() {
        let snake = json!({"candidates": [{"content": {"parts": [
            {"text": "ok"}, {"inline_data": {"data": "AAA", "mime_type": "image/jpeg"}}]}}]});
        assert_eq!(
            extract_image(snake),
            Some("data:image/jpeg;base64,AAA".into())
        );
        let camel = json!({"candidates": [{"content": {"parts": [
            {"inlineData": {"data": "BBB", "mimeType": "image/webp"}}]}}]});
        assert_eq!(
            extract_image(camel),
            Some("data:image/webp;base64,BBB".into())
        );
        let bare =
            json!({"candidates": [{"content": {"parts": [{"inline_data": {"data": "C"}}]}}]});
        assert_eq!(extract_image(bare), Some("data:image/png;base64,C".into()));
        assert_eq!(extract_image(json!({})), None);
        let empty =
            json!({"candidates": [{"content": {"parts": [{"inline_data": {"data": ""}}]}}]});
        assert_eq!(extract_image(empty), None);
    }

    #[test]
    fn the_reply_captions_the_image_or_blames_the_filters() {
        let drew = json!({"candidates": [{"content": {"parts": [
            {"text": " A cat. "}, {"inline_data": {"data": "AAA", "mime_type": "image/png"}}]}}]});
        let r = image_reply(drew, "a cat");
        assert!(r.ok);
        assert_eq!(r.summary, "A cat.");
        assert_eq!(
            r.data,
            Some(json!({"imageUrl": "data:image/png;base64,AAA", "prompt": "a cat"}))
        );
        let mute = json!({"candidates": [{"content": {"parts": [
            {"inline_data": {"data": "AAA", "mime_type": "image/png"}}]}}]});
        assert_eq!(
            image_reply(mute, "a dog").summary,
            "Here's the image for: a dog"
        );
        let blocked = image_reply(json!({}), "x");
        assert!(!blocked.ok);
        assert_eq!(blocked.error.as_deref(), Some("no_image"));
    }
}
