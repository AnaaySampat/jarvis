//! Decisions for the OpenAI-style chat-completions providers (Groq, OpenRouter, Mistral,
//! NVIDIA NIM): where `reasoning_effort` is accepted, and when a rejected forced call is
//! really an answer. Port of those parts of `src/brain/providers/openaiCompat.ts`.
//!
//! The request body and reply parsing stay in TypeScript, for the reason given in
//! [`super::gemini`]: a body is the whole palette and history, on every call.

use super::gemini::ChatKnobs;
use super::json::{self, Js};
use crate::js;
use crate::policy::Thinking;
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

/// Groq's gpt-oss: `reasoning_effort` takes low|medium|high (default medium) and can't turn
/// thinking off, so "low" is as little as it thinks.
fn gpt_oss(model: &str) -> bool {
    js::test("gpt-oss", "i", model)
}

/// Groq's Qwen 3 family takes `none` (instruct mode: no thinking at all) and `default`: the
/// original qwen3-32b only those two (retired 2026-07-17), its point releases (qwen3.8-27b)
/// low|medium|high as well. Any other Qwen is left alone.
fn qwen3(model: &str) -> bool {
    js::test("qwen3", "i", model)
}

/// A Qwen 3 point release (qwen3.8-27b), which also takes low|medium|high.
fn qwen3_point(model: &str) -> bool {
    js::test(r"qwen3\.\d", "i", model)
}

/// `reasoning_effort` that turns `model`'s thinking down as far as it goes on this preset:
/// "none" for Qwen 3, "low" for gpt-oss (it has no off). `None` elsewhere: a plain llama
/// 400s on the unknown field, and only Groq's preset takes it. Thinking off (mechanical
/// callers) and the native operator (`wire()`, `NativeOperator.kt`) send this.
pub fn reasoning_effort(preset: &CompatShape, model: &str) -> Option<&'static str> {
    if !preset.reasoning_effort {
        None
    } else if gpt_oss(model) {
        Some("low")
    } else if qwen3(model) {
        Some("none")
    } else {
        None
    }
}

/// `reasoning_effort` for one chat call with these knobs, or `None` to leave it out.
///
/// Thinking off is [`reasoning_effort`]. A chat round's cap (`knobs.thinking`): gpt-oss
/// "low" at either level; Qwen 3 "none" for a minimal round (a greeting needs no thinking)
/// and, for a low one, "low" where the model takes it (a point release) and its default
/// where it doesn't (qwen3-32b knows only none|default). Reasoning tokens count against
/// Groq's per-minute token cap as well as the wait, so the cap also leaves more room for
/// the next call.
pub fn chat_reasoning_effort(
    preset: &CompatShape,
    model: &str,
    knobs: &ChatKnobs,
) -> Option<&'static str> {
    if knobs.disable_thinking {
        return reasoning_effort(preset, model);
    }
    let level = knobs.thinking?;
    if !preset.reasoning_effort {
        None
    } else if gpt_oss(model) {
        Some("low")
    } else if qwen3(model) {
        match level {
            Thinking::Minimal => Some("none"),
            Thinking::Low if qwen3_point(model) => Some("low"),
            Thinking::Low => None,
        }
    } else {
        None
    }
}

/// What a call written out as text looks like, rather than words for the user.
const CALL_MARKUP: &str = r#"<function|<tool_call|</?tool_calls?>|<\|[a-z_]+\|>|\bto=functions\.|^[\[{]|```(?:json)?\s*[\[{]|"name"\s*:\s*"[^"]*"\s*,\s*"(?:arguments|parameters|args)"|\b[a-z]+_[a-z_]+\s*\(\s*\{"#;

/// A forced call (tool_choice "required") that the model answered in words: Groq returns
/// 400 `tool_use_failed` with those words in `failed_generation` (Groq community reports,
/// 2025; not in its API reference). That text is the answer, so it is returned as a
/// free-text reply, which the loop checks like any unforced one. The ladder used to throw
/// it away and ask the next model, then the next: a plain question cost several calls.
/// A malformed call stays an error: the answer is "" and the ladder asks the next model.
/// That covers `<function=…>` and raw JSON, and also Qwen 3's own `<tool_call>{…}</tool_call>`,
/// gpt-oss's raw `<|channel|>… to=functions.x`, `name({…})`, and prose wrapped around a
/// `"name"`/`"arguments"` object: spoken as the answer, the user heard the markup, and
/// mid-chain the rest of the request never ran (2026-12-04).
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
    if js::test(CALL_MARKUP, "", said) {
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
        for markup in [
            r#"<tool_call>{"name": "device_control", "arguments": {"action": "dnd_on"}}</tool_call>"#,
            r#"<|channel|>commentary to=functions.set_alarm <|constrain|>json<|message|>{"hour":7}"#,
            r#"Sure. device_control({"action": "flashlight_on"})"#,
            r#"I'll do that: {"name": "set_alarm", "arguments": {"hour": 7}}"#,
            "```json\n{\"name\": \"set_timer\"}\n```",
        ] {
            assert_eq!(words_instead_of_call(&failed(markup)), "", "{markup}");
        }
        // Words stay words, a snake_case word or a brace in them included.
        for words in [
            "The torch is a device_control thing, sir.",
            "Set it for 7 {am}? Tell me which day.",
            "Your name is Sam.",
        ] {
            assert_eq!(words_instead_of_call(&failed(words)), words, "{words}");
        }
        assert_eq!(
            words_instead_of_call(r#"{"error":{"code":"model_not_found"}}"#),
            ""
        );
        assert_eq!(words_instead_of_call("not json"), "");
        assert_eq!(words_instead_of_call("null"), "");
    }

    #[test]
    fn reasoning_effort_only_where_accepted() {
        // Off: Qwen 3 has a real off; gpt-oss's least is "low"; other models get nothing.
        assert_eq!(reasoning_effort(&groq(), "qwen/qwen3-32b"), Some("none"));
        assert_eq!(reasoning_effort(&groq(), "qwen/qwen3.8-27b"), Some("none"));
        assert_eq!(reasoning_effort(&groq(), "openai/gpt-oss-20b"), Some("low"));
        assert_eq!(reasoning_effort(&groq(), "qwen-qwq-32b"), None);
        assert_eq!(reasoning_effort(&groq(), "llama-3.3-70b"), None);
        let mistral = preset(json!({"maxTokensField": "max_tokens"}));
        assert_eq!(reasoning_effort(&mistral, "openai/gpt-oss-120b"), None);
        assert_eq!(reasoning_effort(&mistral, "qwen/qwen3.8-27b"), None);
    }

    #[test]
    fn a_chat_round_turns_reasoning_down_where_the_model_takes_it() {
        let knobs = |disable_thinking, thinking| ChatKnobs {
            disable_thinking,
            thinking,
            ..ChatKnobs::default()
        };
        let low = knobs(false, Some(Thinking::Low));
        let minimal = knobs(false, Some(Thinking::Minimal));
        assert_eq!(
            chat_reasoning_effort(&groq(), "openai/gpt-oss-120b", &low),
            Some("low")
        );
        assert_eq!(
            chat_reasoning_effort(&groq(), "openai/gpt-oss-20b", &minimal),
            Some("low")
        );
        // Qwen 3: none for a greeting; low only where documented (the point releases).
        assert_eq!(
            chat_reasoning_effort(&groq(), "qwen/qwen3-32b", &minimal),
            Some("none")
        );
        assert_eq!(chat_reasoning_effort(&groq(), "qwen/qwen3-32b", &low), None);
        assert_eq!(
            chat_reasoning_effort(&groq(), "qwen/qwen3.8-27b", &low),
            Some("low")
        );
        assert_eq!(
            chat_reasoning_effort(&groq(), "qwen/qwen3.8-27b", &minimal),
            Some("none")
        );
        // A plain llama: nothing, at any level.
        assert_eq!(
            chat_reasoning_effort(&groq(), "llama-3.3-70b-versatile", &low),
            None
        );
        // No cap asked: nothing sent. Off: reasoning_effort's answer.
        assert_eq!(
            chat_reasoning_effort(&groq(), "openai/gpt-oss-120b", &knobs(false, None)),
            None
        );
        assert_eq!(
            chat_reasoning_effort(&groq(), "qwen/qwen3-32b", &knobs(true, None)),
            Some("none")
        );
        // Only where the preset takes the field at all.
        let openrouter = preset(json!({"maxTokensField": "max_tokens"}));
        assert_eq!(
            chat_reasoning_effort(&openrouter, "openai/gpt-oss-120b", &low),
            None
        );
    }
}
