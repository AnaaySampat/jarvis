//! The OpenAI-style chat-completions wire format Groq, OpenRouter, Mistral and NVIDIA NIM
//! share: the request body and the reply parsed back. Port of the pure half of
//! `src/brain/providers/openaiCompat.ts`; the presets (`OPENAI_COMPAT`), keys, fetch and
//! quota bookkeeping stay there.

use super::chat::{
    parse_tool_arguments, text_or_empty, ChatKnobs, ChatMessage, HistoryCall, LlmReply, Role,
    ToolCall, ToolDeclaration,
};
use super::json::{self, type_error, Js};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};

/// What a provider preset (`CompatPreset`) says about the body. Its label and URLs are
/// ignored here.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatShape {
    /// Groq takes `max_completion_tokens`; Mistral, OpenRouter and NVIDIA take `max_tokens`.
    pub max_tokens_field: MaxTokensField,
    /// Groq accepts `reasoning_effort` on gpt-oss/qwen; elsewhere it is left out.
    #[serde(default)]
    pub reasoning_effort: bool,
    /// The documented tool_choice that requires a call. Checked 2026-11-29: Groq and
    /// OpenRouter "required", Mistral "any"; NVIDIA NIM documents none, so it stays auto.
    #[serde(default)]
    pub force_choice: Option<ToolChoice>,
}

/// The body field that caps output.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaxTokensField {
    MaxCompletionTokens,
    MaxTokens,
}

/// `tool_choice`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolChoice {
    Auto,
    Required,
    Any,
}

/// The body of one chat-completions call.
#[derive(Debug, Clone, Serialize)]
pub struct OpenAiRequest {
    pub model: String,
    pub messages: Vec<OpenAiMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<OpenAiTool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_choice: Option<ToolChoice>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_completion_tokens: Option<Number>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<Number>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<&'static str>,
}

/// One chat-completions message.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "role", rename_all = "lowercase")]
pub enum OpenAiMessage {
    System {
        content: String,
    },
    Tool {
        tool_call_id: String,
        content: String,
    },
    Assistant {
        /// `null` on a turn that only called tools.
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        tool_calls: Option<Vec<OpenAiCall>>,
    },
    User {
        content: String,
    },
}

/// A replayed call: its arguments travel as JSON text.
#[derive(Debug, Clone, Serialize)]
pub struct OpenAiCall {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub function: OpenAiFunctionCall,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenAiFunctionCall {
    pub name: String,
    pub arguments: String,
}

/// A tool as OpenAI-style APIs declare it (`toOpenAITools`, a port of `openai_tools()`):
/// the schema as is, lower-case types.
#[derive(Debug, Clone, Serialize)]
pub struct OpenAiTool {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub function: OpenAiFunction,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenAiFunction {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// `reasoning_effort` for `model` on this preset: "low" where the field is accepted (Groq's
/// gpt-oss and qwen); `None` elsewhere, since a plain llama 400s on an unknown param.
pub fn reasoning_effort(preset: &CompatShape, model: &str) -> Option<&'static str> {
    (preset.reasoning_effort && js::test("gpt-oss|qwen", "i", model)).then_some("low")
}

/// The request body for `messages` offering `tools` to `model`.
///
/// `force_tool` requires a call with the preset's documented `tool_choice` (auto where
/// there is none). A mechanical caller's caps go in the preset's own max-tokens field,
/// and turning thinking off lowers `reasoning_effort` where it is accepted.
pub fn build_request(
    model: &str,
    messages: &[ChatMessage],
    tools: &[ToolDeclaration],
    preset: &CompatShape,
    knobs: &ChatKnobs,
) -> OpenAiRequest {
    let offered = !tools.is_empty();
    let cap = knobs
        .max_output_tokens
        .clone()
        .filter(|n| n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()));
    let (max_completion_tokens, max_tokens) = match preset.max_tokens_field {
        MaxTokensField::MaxCompletionTokens => (cap, None),
        MaxTokensField::MaxTokens => (None, cap),
    };
    OpenAiRequest {
        model: model.to_owned(),
        messages: messages.iter().map(message).collect(),
        tools: offered.then(|| tools.iter().map(tool).collect()),
        tool_choice: offered.then(|| {
            preset
                .force_choice
                .filter(|_| knobs.force_tool)
                .unwrap_or(ToolChoice::Auto)
        }),
        max_completion_tokens,
        max_tokens,
        reasoning_effort: if knobs.disable_thinking {
            reasoning_effort(preset, model)
        } else {
            None
        },
    }
}

/// `toOpenAIMessages` for one message.
fn message(m: &ChatMessage) -> OpenAiMessage {
    match m.role {
        Role::System => OpenAiMessage::System {
            content: m.content.clone(),
        },
        Role::Tool => OpenAiMessage::Tool {
            tool_call_id: m.tool_call_id.clone().unwrap_or_else(|| "call_0".into()),
            content: m.content.clone(),
        },
        Role::Assistant => match m.calls() {
            Some(calls) => OpenAiMessage::Assistant {
                content: Some(m.content.clone()).filter(|c| !c.is_empty()),
                tool_calls: Some(calls.iter().enumerate().map(call).collect()),
            },
            None => OpenAiMessage::Assistant {
                content: Some(m.content.clone()),
                tool_calls: None,
            },
        },
        Role::User => OpenAiMessage::User {
            content: m.content.clone(),
        },
    }
}

fn call((i, tc): (usize, &HistoryCall)) -> OpenAiCall {
    OpenAiCall {
        id: tc.id.clone().unwrap_or_else(|| format!("call_{i}")),
        kind: "function",
        function: OpenAiFunctionCall {
            name: tc.name.clone(),
            // Exactly JSON.stringify's text: the model reads it back in its history.
            arguments: json::stringify(&tc.args_or_empty()),
        },
    }
}

fn tool(t: &ToolDeclaration) -> OpenAiTool {
    OpenAiTool {
        kind: "function",
        function: OpenAiFunction {
            name: t.name.clone(),
            description: t.description.clone(),
            parameters: t.parameters.clone().unwrap_or_else(|| {
                let mut schema = Map::new();
                schema.insert("type".into(), Value::String("object".into()));
                schema.insert("properties".into(), json::empty_object());
                Value::Object(schema)
            }),
        },
    }
}

/// Parse a chat-completions reply from `provider` (its name prefixes ids the reply
/// left out).
///
/// `Ok(None)`: a 200 with no text and no tool calls. That is a failed call, not an
/// answer — OpenRouter's free nemotron did this 3× in a row on 2026-09-23 and the reply
/// would have been blank — so the caller fails it as a retryable 5xx and the ladder
/// tries the next route. A reply shaped so the TypeScript would have thrown (a `null`
/// call, `tool_calls` that isn't a list, non-text `content`) is an error.
pub fn parse_response(json: &Value, provider: &str) -> Result<Option<LlmReply>, String> {
    let choice = json.prop("choices").and_then(|c| c.at(0));
    let msg = choice.and_then(|c| c.prop("message"));
    let calls = match msg.and_then(|m| m.prop("tool_calls")) {
        None => &[][..],
        Some(Value::Array(calls)) => calls,
        Some(_) => return Err(type_error("tool_calls.map is not a function")),
    };
    let tool_calls = calls
        .iter()
        .enumerate()
        .map(|(i, tc)| parse_call(i, tc, provider))
        .collect::<Result<Vec<_>, _>>()?;
    let text = match msg.and_then(|m| m.prop("content")) {
        None => String::new(),
        Some(Value::String(s)) => js::trim(s).to_owned(),
        Some(_) => return Err(type_error("content.trim is not a function")),
    };
    if text.is_empty() && tool_calls.is_empty() {
        return Ok(None);
    }
    let cut_off =
        choice.and_then(|c| c.prop("finish_reason")) == Some(&Value::String("length".into()));
    Ok(Some(LlmReply {
        text,
        tool_calls,
        cut_off,
    }))
}

fn parse_call(i: usize, tc: &Value, provider: &str) -> Result<ToolCall, String> {
    let tc = json::item(tc, "tool call")?;
    let function = tc.prop("function");
    let (args, argument_error) = parse_tool_arguments(function.and_then(|f| f.own("arguments")));
    Ok(ToolCall {
        id: match tc.prop("id") {
            None => format!("{provider}-{i}"),
            id => text_or_empty(id),
        },
        name: text_or_empty(function.and_then(|f| f.prop("name"))),
        args,
        argument_error,
        thought_signature: None,
    })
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

    fn body(model: &str, msgs: Value, tools: Value, p: &CompatShape, knobs: &ChatKnobs) -> Value {
        let msgs: Vec<ChatMessage> = serde_json::from_value(msgs).unwrap();
        let tools: Vec<ToolDeclaration> = serde_json::from_value(tools).unwrap();
        serde_json::to_value(build_request(model, &msgs, &tools, p, knobs)).unwrap()
    }

    #[test]
    fn tool_choice_requires_a_call_only_where_documented() {
        let reply = json!([{"name": "reply", "description": "answer"}]);
        let hi = json!([{"role": "user", "content": "hi"}]);
        let forced = ChatKnobs {
            force_tool: true,
            ..ChatKnobs::default()
        };
        let choice = |p: &CompatShape, k: &ChatKnobs| {
            body("m", hi.clone(), reply.clone(), p, k)["tool_choice"].clone()
        };
        let mistral = preset(json!({"maxTokensField": "max_tokens", "forceChoice": "any"}));
        let nvidia = preset(json!({"maxTokensField": "max_tokens"}));
        assert_eq!(choice(&groq(), &forced), json!("required"));
        assert_eq!(choice(&mistral, &forced), json!("any"));
        assert_eq!(choice(&nvidia, &forced), json!("auto"));
        assert_eq!(choice(&groq(), &ChatKnobs::default()), json!("auto"));
        // No tools, no tool_choice.
        assert!(body("m", hi, json!([]), &groq(), &forced)
            .get("tool_choice")
            .is_none());
    }

    #[test]
    fn builds_the_whole_body() {
        let knobs = ChatKnobs {
            max_output_tokens: Some(512.into()),
            disable_thinking: true,
            force_tool: false,
        };
        let b = body(
            "openai/gpt-oss-120b",
            json!([
                {"role": "system", "content": "sys"},
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": "", "toolCalls": [
                    {"id": "x", "name": "set_alarm", "args": {"time": "7", "a": 0.000001}},
                    {"name": "get_time"}
                ]},
                {"role": "tool", "content": "{\"ok\":true}"},
                {"role": "assistant", "content": "done"}
            ]),
            json!([{"name": "t", "description": "T"}]),
            &groq(),
            &knobs,
        );
        assert_eq!(
            b,
            json!({
                "model": "openai/gpt-oss-120b",
                "messages": [
                    {"role": "system", "content": "sys"},
                    {"role": "user", "content": "hi"},
                    {"role": "assistant", "content": null, "tool_calls": [
                        {"id": "x", "type": "function", "function":
                            {"name": "set_alarm", "arguments": "{\"time\":\"7\",\"a\":0.000001}"}},
                        {"id": "call_1", "type": "function", "function":
                            {"name": "get_time", "arguments": "{}"}}
                    ]},
                    {"role": "tool", "tool_call_id": "call_0", "content": "{\"ok\":true}"},
                    {"role": "assistant", "content": "done"}
                ],
                "tools": [{"type": "function", "function": {"name": "t", "description": "T",
                    "parameters": {"type": "object", "properties": {}}}}],
                "tool_choice": "auto",
                "max_completion_tokens": 512,
                "reasoning_effort": "low"
            })
        );
        // A plain llama takes no reasoning_effort; Mistral caps with max_tokens.
        let mistral = preset(json!({"maxTokensField": "max_tokens"}));
        let plain = body("llama-3.3-70b", json!([]), json!([]), &mistral, &knobs);
        assert_eq!(
            plain,
            json!({"model": "llama-3.3-70b", "messages": [], "max_tokens": 512})
        );
    }

    #[test]
    fn parses_replies_and_refuses_empty_ones() {
        let reply = parse_response(
            &json!({"choices": [{"message": {"content": null, "tool_calls": [
                {"id": "x", "function": {"name": "set_alarm", "arguments": "{not-json"}},
                {"function": {"name": "ok", "arguments": "{\"b\":1,\"a\":2}"}}
            ]}}]}),
            "groq",
        )
        .unwrap()
        .unwrap();
        assert_eq!(reply.text, "");
        assert_eq!(reply.tool_calls[0].args, json!({}));
        assert!(reply.tool_calls[0].argument_error.is_some());
        assert_eq!(reply.tool_calls[1].id, "groq-1");
        assert_eq!(
            json::stringify(&reply.tool_calls[1].args),
            r#"{"b":1,"a":2}"#
        );

        let empty = json!({"choices": [{"message": {"role": "assistant", "content": null},
            "finish_reason": "stop"}]});
        assert_eq!(parse_response(&empty, "openrouter"), Ok(None));
        assert_eq!(
            parse_response(&json!({"error": {}}), "openrouter"),
            Ok(None)
        );

        let cut = parse_response(
            &json!({"choices": [{"message": {"content": " <html><bo "}, "finish_reason": "length"}]}),
            "x",
        )
        .unwrap()
        .unwrap();
        assert_eq!((cut.text.as_str(), cut.cut_off), ("<html><bo", true));

        let shaped = |v: Value| parse_response(&v, "x").is_err();
        assert!(shaped(
            json!({"choices": [{"message": {"tool_calls": {}}}]})
        ));
        assert!(shaped(
            json!({"choices": [{"message": {"tool_calls": [null]}}]})
        ));
        assert!(shaped(json!({"choices": [{"message": {"content": 5}}]})));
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
