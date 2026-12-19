//! Decisions for the OpenAI-style chat-completions providers (Groq, OpenRouter, Mistral,
//! NVIDIA NIM): where `reasoning_effort` is accepted, when a rejected forced call is really
//! an answer, and when an answer is really a call written out as text. Port of those parts
//! of `src/brain/providers/openaiCompat.ts`.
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

/// Markup only a tool call has, as the chat templates write it: Qwen's and GLM's
/// `<tool_call>`, Llama's `<function=…>`, Mistral's `[TOOL_CALLS]`, DeepSeek's and gpt-oss's
/// tokens. Each needs what follows the tag in a real call, so a tag named in a sentence
/// ("inside <tool_call> and </tool_call>") isn't one.
const CALL_TAGS: &str = concat!(
    r#"<tool_calls?>\s*(?:[\[{<]|[\w.-]+\s*(?:[({]|<arg_key>)|$)|[}\]>]\s*</tool_calls?>|"#,
    r#"^<function[=/(]|<function=[\w.:-]+\s*>?\s*[\[{<]|"#,
    r#"\[TOOL_CALLS\]\s*(?:[\w.-]+\s*)?[\[({]|<｜tool▁calls?▁begin｜>\s*[\w<]|"#,
    r#"^<\|[a-z_]+\|>\s*(?:[\w.:]+\s*)?[\[({<]|<\|channel\|>(?:analysis|commentary|final)\b|"#,
    r#"<\|message\|>\s*\{|\bto=functions\.\w"#,
);

/// A call written as JSON or as code; each captures the name, compared with the tools on
/// offer. Found anywhere, so a broken object, or words around it, doesn't hide it.
const CALL_SHAPES: [&str; 3] = [
    r#"\{\s*(?:"(?:id|type)"\s*:\s*"[^"]*"\s*,\s*)*"(?:name|tool|tool_name)"\s*:\s*"([^"]+)"\s*,\s*"(?:arguments|parameters|args|input)"\s*:"#,
    r#"([\w.:-]+)\(\s*\{\s*""#,
    r#"^\[?\s*([\w.:-]+)\(\s*[a-z_]+\s*="#,
];

/// Whether `v` is nothing but a call to a tool on offer: its name and its arguments, in any
/// order, with no key a call doesn't have (or a list of those).
fn is_call(v: &Value, offered: &[String]) -> bool {
    const NAME: [&str; 5] = ["name", "tool", "tool_name", "function", "recipient_name"];
    const ARGS: [&str; 5] = ["arguments", "parameters", "args", "input", "tool_input"];
    const OTHER: [&str; 4] = ["id", "type", "index", "call_id"];
    if let Value::Array(calls) = v {
        return !calls.is_empty() && calls.iter().all(|c| is_call(c, offered));
    }
    let Value::Object(call) = v else {
        return false;
    };
    let only = |known: &[&[&str]]| call.keys().all(|k| known.concat().contains(&k.as_str()));
    if let Some(list @ Value::Array(_)) = call.get("tool_calls") {
        return only(&[&["tool_calls"]]) && is_call(list, offered);
    }
    if let Some(function @ Value::Object(_)) = call.get("function") {
        return only(&[&["function"], &OTHER]) && is_call(function, offered);
    }
    only(&[&NAME, &ARGS, &OTHER])
        && ARGS.iter().any(|k| call.contains_key(*k))
        && NAME
            .iter()
            .any(|k| matches!(call.get(*k), Some(Value::String(s)) if on_offer(s, offered)))
}

fn on_offer(name: &str, offered: &[String]) -> bool {
    let name = name.strip_prefix("functions.").unwrap_or(name);
    offered.iter().any(|tool| tool == name)
}

/// A 200 whose text is the tool call itself, written out instead of made: the user would
/// hear `<tool_call>{"name": …` as the answer, and nothing ran. Stricter than
/// [`CALL_MARKUP`], which screens a reply the provider has already refused: here the text
/// is usually a real answer, and it may be JSON or code the user asked for, a
/// `[CHART …]{…}[/CHART]` block, or words about such a tag. So what stands in a code fence
/// or in backticks counts only when one fence is the whole reply and holds nothing but a
/// call to a tool on offer.
pub fn written_call(text: &str, offered: &[String]) -> bool {
    let text = js::trim(text);
    let fenced = js::re(r"^```[\w-]*\s*([\[{][^`]*)```$", "")
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str());
    if json::parse(fenced.unwrap_or(text)).is_some_and(|v| is_call(&v, offered)) {
        return true;
    }
    let shown = js::re(r"```[\s\S]*?(?:```|$)|`[^`\n]*`", "g").replace_all(text, " ");
    let said = js::trim(&shown);
    js::test(CALL_TAGS, "", said)
        || CALL_SHAPES.iter().any(|shape| {
            js::re(shape, "g")
                .captures_iter(said)
                .any(|c| c.get(1).is_some_and(|m| on_offer(m.as_str(), offered)))
        })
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
    fn a_call_written_out_is_not_an_answer() {
        let offered = ["reply", "set_alarm", "device_control"].map(String::from);
        for call in [
            // As each chat template writes one.
            r#"<tool_call>{"name": "set_alarm", "arguments": {"hour": 7}}</tool_call>"#,
            "Sure.\n<tool_call>\n{\"name\": \"set_alarm\", \"arguments\": {\"hour\": 7}}",
            "<tool_call>set_alarm\n<arg_key>hour</arg_key>\n<arg_value>7</arg_value>\n</tool_call>",
            "<tool_call>",
            r#"<function=set_alarm>{"hour": 7}</function>"#,
            r#"<function=device_control{"action":"dnd_on"}>"#,
            "<tool_call>\n<function=set_alarm>\n<parameter=hour>\n7\n</parameter>\n</function>",
            r#"[TOOL_CALLS][{"name": "set_alarm", "arguments": {"hour": 7}}]"#,
            r#"<|channel|>commentary to=functions.set_alarm <|constrain|>json<|message|>{"hour":7}"#,
            r#"I need the alarm. to=functions.set_alarm json {"hour":7}"#,
            "<|channel|>final<|message|>Tokyo.",
            "<|python_tag|>set_alarm(hour=7)",
            r#"[TOOL_CALLS]set_alarm[ARGS]{"hour": 7}"#,
            "<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>set_alarm",
            // Bare JSON or code naming a tool on offer, whole, wrapped, broken or fenced.
            r#"{"name": "set_alarm", "arguments": {"hour": 7}}"#,
            r#"{"name": "reply", "parameters": {"text": "Tokyo."}}"#,
            r#"{"arguments": {"hour": 7}, "tool": "functions.set_alarm"}"#,
            r#"[{"id": "a", "type": "function", "function": {"name": "set_alarm", "arguments": "{}"}}]"#,
            r#"{"tool_calls": [{"name": "set_alarm", "arguments": {"hour": 7}}]}"#,
            r#"{"type": "function", "name": "set_alarm", "parameters": {"hour": 7"#,
            r#"I'll do that: {"name": "set_alarm", "arguments": {"hour": 7}}"#,
            "```json\n{\"name\": \"set_alarm\", \"arguments\": {\"hour\": 7}}\n```",
            r#"device_control({"action": "flashlight_on"})"#,
            r#"[device_control(action="flashlight_on")]"#,
        ] {
            assert!(written_call(call, &offered), "{call}");
        }
        for answer in [
            "It's 7 o'clock, sir.",
            "",
            // JARVIS's own blocks, and JSON or code the user asked for.
            "[CHART type=\"bar\"]{\"labels\":[\"A\"],\"values\":[3]}[/CHART]",
            "[TABLE]{\"columns\":[\"Name\"],\"rows\":[[\"Sam\"]]}[/TABLE]",
            r#"{"name": "Sam", "age": 4}"#,
            r#"{"name": "Sam", "input": "keyboard"}"#,
            r#"[{"name": "reply", "description": "Answers.", "parameters": {"type": "object"}}]"#,
            r#"{"name": "set_alarm"}"#,
            "[1, 2, 3]",
            "```json\n{\"hour\": 7, \"minute\": 30}\n```",
            "```python\nset_alarm(hour=7)\n```",
            "Run this:\n```js\ndevice_control({\"action\": \"dnd_on\"})\n```\nThat turns it on.",
            // Words about the markup.
            "Qwen puts a call inside <tool_call> and </tool_call> tags.",
            "<tool_call> is the tag Qwen opens a call with.",
            "It looks like this:\n```\n<tool_call>{\"name\": \"set_alarm\", \"arguments\": {}}</tool_call>\n```",
            "Llama writes `<function=set_alarm>{\"hour\": 7}</function>` instead.",
            "gpt-oss marks each part with a <|channel|> token.",
            "<|constrain|> is the token that names the format.",
            "Mistral's is the [TOOL_CALLS] token.",
            "Call f(x) = 2x a function; f(name) isn't one.",
        ] {
            assert!(!written_call(answer, &offered), "{answer}");
        }
        // With nothing on offer, JSON that looks like a call is only JSON.
        assert!(!written_call(
            r#"{"name": "set_alarm", "arguments": {"hour": 7}}"#,
            &[]
        ));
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
