//! Decisions for the OpenAI-style chat-completions providers (Groq, OpenRouter, Mistral,
//! NVIDIA NIM): where `reasoning_effort` is accepted, and when a rejected forced call is
//! really an answer. Port of those parts of `src/brain/providers/openaiCompat.ts`.
//!
//! The request body and reply parsing stay in TypeScript, for the reason given in
//! [`super::gemini`]: a body is the whole palette and history, on every call.

use super::json::{self, Js};
use crate::js;
use serde::Deserialize;
use serde_json::Value;

/// What this module reads of a provider preset (`CompatPreset`); the rest is ignored.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatShape {
    /// Groq accepts `reasoning_effort` on gpt-oss/qwen; elsewhere it is left out.
    #[serde(default)]
    pub reasoning_effort: bool,
}

/// `reasoning_effort` for `model` on this preset: "low" where the field is accepted (Groq's
/// gpt-oss and qwen); `None` elsewhere, since a plain llama 400s on an unknown param.
pub fn reasoning_effort(preset: &CompatShape, model: &str) -> Option<&'static str> {
    (preset.reasoning_effort && js::test("gpt-oss|qwen", "i", model)).then_some("low")
}

/// A forced call (tool_choice "required") that the model answered in words: Groq returns
/// 400 `tool_use_failed` with those words in `failed_generation` (Groq community reports,
/// 2025; not in its API reference). That text is the answer, so it is returned as a
/// free-text reply, which the loop checks like any unforced one. The ladder used to throw
/// it away and ask the next model, then the next: a plain question cost several calls.
/// A malformed call (`<function=…>`, raw JSON) stays an error: the answer is "".
pub fn words_instead_of_call(detail: &str) -> String {
    let Some(error) = json::parse(detail).and_then(|d| d.prop("error").cloned()) else {
        return String::new();
    };
    if error.prop("code") != Some(&Value::String("tool_use_failed".into())) {
        return String::new();
    }
    let said = match error.prop("failed_generation") {
        Some(Value::String(s)) => js::trim(s),
        _ => "",
    };
    if js::test(r"<function|^[[{]", "", said) {
        String::new()
    } else {
        said.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn preset(v: Value) -> CompatShape {
        serde_json::from_value(v).unwrap()
    }

    fn groq() -> CompatShape {
        preset(
            json!({"label": "Groq", "maxTokensField": "max_completion_tokens",
            "reasoningEffort": true, "forceChoice": "required"}),
        )
    }

    #[test]
    fn words_instead_of_a_forced_call_are_the_answer() {
        let failed = |said: &str| {
            json!({"error": {"code": "tool_use_failed", "failed_generation": said}}).to_string()
        };
        assert_eq!(
            words_instead_of_call(&failed(" The capital of France is Paris. ")),
            "The capital of France is Paris."
        );
        assert_eq!(
            words_instead_of_call(&failed(r#"<function=device_control{"action":"x"}>"#)),
            ""
        );
        assert_eq!(words_instead_of_call(&failed(r#"{"name":"reply"}"#)), "");
        assert_eq!(
            words_instead_of_call(r#"{"error":{"code":"model_not_found"}}"#),
            ""
        );
        assert_eq!(words_instead_of_call("not json"), "");
        assert_eq!(words_instead_of_call("null"), "");
    }

    #[test]
    fn reasoning_effort_only_where_accepted() {
        assert_eq!(reasoning_effort(&groq(), "qwen/qwen3-32b"), Some("low"));
        assert_eq!(reasoning_effort(&groq(), "llama-3.3-70b"), None);
        let mistral = preset(json!({"maxTokensField": "max_tokens"}));
        assert_eq!(reasoning_effort(&mistral, "openai/gpt-oss-120b"), None);
    }
}
