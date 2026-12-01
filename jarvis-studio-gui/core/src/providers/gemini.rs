//! The Gemini / Vertex `generateContent` wire format: the request body built from the
//! chat and the reply parsed back. Port of the pure half of
//! `src/brain/providers/gemini.ts`; the endpoint, credentials, fetch and quota
//! bookkeeping stay there.

use super::chat::{
    parse_tool_arguments, string_field, text_or_empty, ChatKnobs, ChatMessage, HistoryCall,
    LlmReply, Role, ToolCall, ToolDeclaration,
};
use super::json::{self, Js};
use crate::js;
use serde::Serialize;
use serde_json::{Map, Number, Value};

/// The body of one `generateContent` call.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiRequest<G> {
    pub contents: Vec<Content>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_instruction: Option<SystemInstruction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<[FunctionDeclarations; 1]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_config: Option<ToolConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation_config: Option<G>,
}

/// One turn of `contents`.
#[derive(Debug, Clone, Serialize)]
pub struct Content {
    pub role: ContentRole,
    pub parts: Vec<Part>,
}

/// Gemini knows two speakers: the model, and everyone else.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ContentRole {
    User,
    Model,
}

/// One part of a turn.
#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum Part {
    Text {
        text: String,
    },
    FunctionCall {
        #[serde(rename = "functionCall")]
        function_call: FunctionCall,
        #[serde(rename = "thoughtSignature", skip_serializing_if = "Option::is_none")]
        thought_signature: Option<String>,
    },
    FunctionResponse {
        #[serde(rename = "functionResponse")]
        function_response: FunctionResponse,
    },
    InlineData {
        #[serde(rename = "inlineData")]
        inline_data: InlineData,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct FunctionCall {
    pub name: String,
    pub args: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct FunctionResponse {
    pub name: String,
    pub response: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineData {
    pub mime_type: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemInstruction {
    pub parts: [TextPart; 1],
}

#[derive(Debug, Clone, Serialize)]
pub struct TextPart {
    pub text: String,
}

/// `{ functionDeclarations: [...] }`, the one entry of `tools`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FunctionDeclarations {
    pub function_declarations: Vec<FunctionDeclaration>,
}

/// A tool as Gemini declares it: the palette entry with its schema's types in upper case.
#[derive(Debug, Clone, Serialize)]
pub struct FunctionDeclaration {
    pub name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parameters: Option<Value>,
}

/// `{ functionCallingConfig: { mode: "ANY" } }`: "Model is constrained to always
/// predicting a function call" (ToolConfig, mode ANY).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolConfig {
    pub function_calling_config: FunctionCallingConfig,
}

#[derive(Debug, Clone, Serialize)]
pub struct FunctionCallingConfig {
    pub mode: &'static str,
}

/// Where attachment bytes go in a built body: `contents[content].parts[part].inlineData.data`
/// takes `messages[message].images[image]` or `messages[message].docs[doc].data`.
///
/// The bridge carries JSON, and an image or a PDF is megabytes of base64 that the
/// builder only copies. So the TypeScript facade sends blank data, and puts the real
/// bytes where these slots say after the call: they never cross the bridge.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct InlineSlot {
    pub content: usize,
    pub part: usize,
    pub message: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc: Option<usize>,
}

/// A request body plus where its attachments go.
#[derive(Debug, Clone, Serialize)]
pub struct BuiltRequest<G> {
    pub body: GeminiRequest<G>,
    pub inline: Vec<InlineSlot>,
}

/// `generationConfig` as `genConfig` builds it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<Number>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_config: Option<ThinkingConfig>,
}

/// How to turn thinking down; each generation takes only one of the two forms.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ThinkingConfig {
    /// `{ thinkingBudget: 0 }`: Gemini 2.5.
    #[serde(rename = "thinkingBudget")]
    Budget(u32),
    /// `{ thinkingLevel: "minimal" }`: Gemini 3.x and Gemma 4.
    #[serde(rename = "thinkingLevel")]
    Level(ThinkingLevel),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThinkingLevel {
    Minimal,
}

/// Build a Gemini `generationConfig` from the per-call knobs, or `None` when there is
/// nothing to set.
///
/// Turning thinking off is generation-specific (measured 2026-09-25): 2.5 takes
/// `thinkingBudget: 0` and 400s on `thinkingLevel`; 3.x 400s on budget 0 and takes
/// `thinkingLevel: "minimal"`. Mirrors NativeOperator.kt `thinkingOff`, which must agree.
///
/// Gemma 4 thinks by default and ignores `includeThoughts: false`, so its reasoning came
/// back as extra text parts and was spoken as the answer (2026-09-25). It's a fast-tier
/// fallback — the thinking was also the source of its 30s timeouts — so it is always
/// minimal (Gemma takes minimal|high only, and 400s on `thinkingBudget`).
pub fn generation_config(model: &str, knobs: &ChatKnobs) -> Option<GenerationConfig> {
    let max_output_tokens = knobs
        .max_output_tokens
        .clone()
        .filter(|n| n.as_f64().is_some_and(|f| f > 0.0));
    let thinking_config = if js::test("gemma-4", "i", model) {
        Some(ThinkingConfig::Level(ThinkingLevel::Minimal))
    } else if knobs.disable_thinking && js::test(r"gemini-2\.5", "i", model) {
        Some(ThinkingConfig::Budget(0))
    } else if knobs.disable_thinking && js::test("gemini-[3-9]", "i", model) {
        Some(ThinkingConfig::Level(ThinkingLevel::Minimal))
    } else {
        None
    };
    (max_output_tokens.is_some() || thinking_config.is_some()).then_some(GenerationConfig {
        max_output_tokens,
        thinking_config,
    })
}

/// The request body for `messages` offering `tools`.
///
/// System messages become one `systemInstruction`; assistant turns are the "model";
/// a run of consecutive tool results becomes ONE user turn of `functionResponse`
/// parts. loop.ts emits one `role: "tool"` message per call when the model makes several
/// calls in one turn, and Gemini/Vertex requires ALL of those responses in a SINGLE
/// following turn, matching the model turn's functionCall parts 1:1. One turn per tool
/// message (the old behaviour) split them, which is exactly what produced the Vertex 400
/// "number of function response parts is equal to the number of function call parts" on
/// any reply that used more than one tool at once. Any other message ends the run.
///
/// `force_tool` (with tools offered) sets function calling to mode ANY.
pub fn build_request<G>(
    messages: &[ChatMessage],
    tools: &[ToolDeclaration],
    generation_config: Option<G>,
    force_tool: bool,
) -> BuiltRequest<G> {
    let mut system_parts: Vec<&str> = Vec::new();
    let mut contents: Vec<Content> = Vec::new();
    let mut inline: Vec<InlineSlot> = Vec::new();
    // The open run of tool results; it joins `contents` when the run ends.
    let mut tool_group: Option<Content> = None;

    for (index, m) in messages.iter().enumerate() {
        if m.role != Role::Tool {
            contents.extend(tool_group.take());
        }
        match m.role {
            Role::System => system_parts.push(&m.content),
            Role::Tool => {
                let at = contents.len();
                let group = tool_group.get_or_insert_with(|| Content {
                    role: ContentRole::User,
                    parts: Vec::new(),
                });
                group.parts.push(Part::FunctionResponse {
                    function_response: FunctionResponse {
                        name: tool_result_name(m),
                        response: safe_json(&m.content),
                    },
                });
                push_images(&mut group.parts, at, index, m, &mut inline);
            }
            Role::Assistant if m.calls().is_some() => contents.push(Content {
                role: ContentRole::Model,
                parts: model_call_parts(m),
            }),
            Role::Assistant | Role::User => {
                let at = contents.len();
                let mut parts = Vec::new();
                if !m.content.is_empty() {
                    parts.push(Part::Text {
                        text: m.content.clone(),
                    });
                }
                push_images(&mut parts, at, index, m, &mut inline);
                for (doc_index, doc) in m.docs.iter().flatten().enumerate() {
                    inline.push(InlineSlot {
                        content: at,
                        part: parts.len(),
                        message: index,
                        image: None,
                        doc: Some(doc_index),
                    });
                    parts.push(inline_part(&doc.mime, &doc.data));
                }
                if parts.is_empty() {
                    continue;
                }
                let role = if m.role == Role::Assistant {
                    ContentRole::Model
                } else {
                    ContentRole::User
                };
                contents.push(Content { role, parts });
            }
        }
    }
    contents.extend(tool_group.take());

    let offered = !tools.is_empty();
    BuiltRequest {
        body: GeminiRequest {
            contents,
            system_instruction: (!system_parts.is_empty()).then(|| SystemInstruction {
                parts: [TextPart {
                    text: system_parts.join("\n\n"),
                }],
            }),
            tools: offered.then(|| {
                [FunctionDeclarations {
                    function_declarations: tools.iter().map(function_declaration).collect(),
                }]
            }),
            tool_config: (force_tool && offered).then_some(ToolConfig {
                function_calling_config: FunctionCallingConfig { mode: "ANY" },
            }),
            generation_config,
        },
        inline,
    }
}

/// `m.toolName || m.toolCallId || "tool"` (an empty name falls through).
fn tool_result_name(m: &ChatMessage) -> String {
    [m.tool_name.as_deref(), m.tool_call_id.as_deref()]
        .into_iter()
        .flatten()
        .find(|name| !name.is_empty())
        .unwrap_or("tool")
        .to_owned()
}

/// A tool's result is the JSON it returned, or `{ result: text }` when it isn't JSON.
fn safe_json(content: &str) -> Value {
    json::parse(content).unwrap_or_else(|| {
        let mut wrapped = Map::new();
        wrapped.insert("result".into(), Value::String(content.to_owned()));
        Value::Object(wrapped)
    })
}

/// The parts of an assistant turn that called tools: its text, then each call.
fn model_call_parts(m: &ChatMessage) -> Vec<Part> {
    let mut parts = Vec::new();
    if !m.content.is_empty() {
        parts.push(Part::Text {
            text: m.content.clone(),
        });
    }
    parts.extend(m.calls().unwrap_or_default().iter().map(call_part));
    parts
}

/// A replayed call. Its thought signature must round-trip verbatim, or Gemini/Vertex
/// 2.5+ "thinking" models 400 with "missing a thought_signature" from the 2nd tool round.
fn call_part(tc: &HistoryCall) -> Part {
    Part::FunctionCall {
        function_call: FunctionCall {
            name: tc.name.clone(),
            args: tc.args_or_empty(),
        },
        thought_signature: tc.thought_signature.clone().filter(|s| !s.is_empty()),
    }
}

/// Each of `m`'s images as a JPEG part, recording where its bytes go.
fn push_images(
    parts: &mut Vec<Part>,
    content: usize,
    message: usize,
    m: &ChatMessage,
    inline: &mut Vec<InlineSlot>,
) {
    for (image_index, b64) in m.images.iter().flatten().enumerate() {
        inline.push(InlineSlot {
            content,
            part: parts.len(),
            message,
            image: Some(image_index),
            doc: None,
        });
        parts.push(inline_part("image/jpeg", b64));
    }
}

fn inline_part(mime: &str, data: &str) -> Part {
    Part::InlineData {
        inline_data: InlineData {
            mime_type: mime.to_owned(),
            data: data.to_owned(),
        },
    }
}

/// `toGeminiTools`: the palette entry, its schema's `type`s in upper case.
pub fn function_declaration(tool: &ToolDeclaration) -> FunctionDeclaration {
    FunctionDeclaration {
        name: tool.name.clone(),
        description: tool.description.clone(),
        parameters: tool.parameters.as_ref().map(upper_types),
    }
}

/// Gemini's Schema takes an upper-case type enum: every `type` string in the schema is
/// upper-cased, at any depth.
pub fn upper_types(schema: &Value) -> Value {
    match schema {
        Value::Array(items) => Value::Array(items.iter().map(upper_types).collect()),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, value)| {
                    let converted = match (key.as_str(), value) {
                        ("type", Value::String(t)) => Value::String(t.to_uppercase()),
                        // `Object.entries` of a list keys it by index.
                        ("properties", Value::Array(items)) => Value::Object(
                            items
                                .iter()
                                .enumerate()
                                .map(|(i, item)| (i.to_string(), upper_types(item)))
                                .collect(),
                        ),
                        _ => upper_types(value),
                    };
                    (key.clone(), converted)
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Parse a `generateContent` reply: the answer text, the function calls, and whether
/// the model stopped at its output limit (`MAX_TOKENS`).
///
/// A part marked `thought: true` is reasoning, not answer (Gemma 4 sends its thinking
/// that way): never shown or spoken. An empty reply is returned as one; whether that
/// counts as a failure is the caller's call. A reply shaped so the TypeScript would
/// have thrown (a `null` part, `parts` that isn't a list) is an error.
pub fn parse_response(json: &Value) -> Result<LlmReply, String> {
    let candidate = json.prop("candidates").and_then(|c| c.at(0));
    let parts = candidate
        .and_then(|c| c.prop("content"))
        .and_then(|c| c.prop("parts"));
    let mut text = String::new();
    let mut tool_calls: Vec<ToolCall> = Vec::new();
    for p in json::iterate(parts, "parts")? {
        let p = json::item(p, "part")?;
        if let Some(Value::String(t)) = p.prop("text") {
            if p.prop("thought") != Some(&Value::Bool(true)) {
                text.push_str(t);
            }
        }
        if let Some(call) = p.prop("functionCall").filter(|c| c.truthy()) {
            let (args, argument_error) =
                parse_tool_arguments(Some(call.own("args").unwrap_or(&json::empty_object())));
            tool_calls.push(ToolCall {
                id: format!("gemini-{}", tool_calls.len()),
                name: text_or_empty(call.prop("name")),
                args,
                argument_error,
                thought_signature: string_field(p, "thoughtSignature"),
            });
        }
    }
    let cut_off =
        candidate.and_then(|c| c.prop("finishReason")) == Some(&Value::String("MAX_TOKENS".into()));
    Ok(LlmReply {
        text: js::trim(&text).to_owned(),
        tool_calls,
        cut_off,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn messages(v: Value) -> Vec<ChatMessage> {
        serde_json::from_value(v).unwrap()
    }

    fn tools(v: Value) -> Vec<ToolDeclaration> {
        serde_json::from_value(v).unwrap()
    }

    fn body(msgs: Value, tls: Value, force: bool) -> Value {
        let built = build_request::<Value>(&messages(msgs), &tools(tls), None, force);
        serde_json::to_value(built.body).unwrap()
    }

    #[test]
    fn mode_any_only_when_asked_and_tools_are_offered() {
        let user = json!([{"role": "user", "content": "hi"}]);
        let reply = json!([{"name": "reply", "description": "answer"}]);
        assert_eq!(
            body(user.clone(), reply.clone(), true)["toolConfig"],
            json!({"functionCallingConfig": {"mode": "ANY"}})
        );
        assert!(body(user.clone(), reply, false).get("toolConfig").is_none());
        assert!(body(user, json!([]), true).get("toolConfig").is_none());
    }

    #[test]
    fn a_run_of_tool_results_is_one_turn() {
        let b = body(
            json!([
                {"role": "system", "content": "be brief"},
                {"role": "user", "content": "What day is it and what's the weather?"},
                {"role": "assistant", "content": "", "toolCalls": [
                    {"id": "a", "name": "get_time", "args": {}, "thoughtSignature": "sig"},
                    {"id": "b", "name": "get_weather", "args": {"z": 1, "a": 2}}
                ]},
                {"role": "tool", "toolCallId": "a", "toolName": "get_time", "content": "{\"ok\":true}"},
                {"role": "tool", "toolCallId": "b", "toolName": "", "content": "plain words"},
                {"role": "system", "content": "and kind"},
                {"role": "tool", "content": "7"}
            ]),
            json!([]),
            false,
        );
        assert_eq!(
            b,
            json!({
                "contents": [
                    {"role": "user", "parts": [{"text": "What day is it and what's the weather?"}]},
                    {"role": "model", "parts": [
                        {"functionCall": {"name": "get_time", "args": {}}, "thoughtSignature": "sig"},
                        {"functionCall": {"name": "get_weather", "args": {"z": 1, "a": 2}}}
                    ]},
                    {"role": "user", "parts": [
                        {"functionResponse": {"name": "get_time", "response": {"ok": true}}},
                        {"functionResponse": {"name": "b", "response": {"result": "plain words"}}}
                    ]},
                    {"role": "user", "parts": [{"functionResponse": {"name": "tool", "response": 7}}]}
                ],
                "systemInstruction": {"parts": [{"text": "be brief\n\nand kind"}]}
            })
        );
        // Key order is the model's own, not sorted.
        assert_eq!(
            json::stringify(&b["contents"][1]["parts"][1]),
            r#"{"functionCall":{"name":"get_weather","args":{"z":1,"a":2}}}"#
        );
    }

    #[test]
    fn attachments_are_slotted_where_their_bytes_go() {
        let built = build_request::<Value>(
            &messages(json!([
                {"role": "user", "content": "", "images": [""]},
                {"role": "assistant", "content": "", "images": []},
                {"role": "user", "content": "look", "images": ["", ""],
                 "docs": [{"mime": "application/pdf", "data": ""}]},
                {"role": "tool", "content": "{}", "images": [""]}
            ])),
            &[],
            None,
            false,
        );
        let slot = |content, part, message, image, doc| InlineSlot {
            content,
            part,
            message,
            image,
            doc,
        };
        assert_eq!(
            built.inline,
            vec![
                slot(0, 0, 0, Some(0), None),
                slot(1, 1, 2, Some(0), None),
                slot(1, 2, 2, Some(1), None),
                slot(1, 3, 2, None, Some(0)),
                slot(2, 1, 3, Some(0), None),
            ]
        );
        let b = serde_json::to_value(built.body).unwrap();
        assert_eq!(b["contents"].as_array().unwrap().len(), 3); // the empty assistant turn is dropped
        assert_eq!(
            b["contents"][1]["parts"][3],
            json!({"inlineData": {"mimeType": "application/pdf", "data": ""}})
        );
    }

    #[test]
    fn declarations_take_upper_case_types() {
        let b = body(
            json!([]),
            json!([
                {"name": "a", "description": "A", "parameters": {"type": "object",
                    "properties": {"n": {"type": "integer", "description": "type", "minimum": 1}},
                    "required": ["n"]}},
                {"name": "b", "description": "B"}
            ]),
            false,
        );
        assert_eq!(
            b["tools"],
            json!([{"functionDeclarations": [
                {"name": "a", "description": "A", "parameters": {"type": "OBJECT",
                    "properties": {"n": {"type": "INTEGER", "description": "type", "minimum": 1}},
                    "required": ["n"]}},
                {"name": "b", "description": "B"}
            ]}])
        );
    }

    #[test]
    fn thinking_off_per_generation_agrees_with_the_native_operator() {
        let off = ChatKnobs {
            disable_thinking: true,
            ..ChatKnobs::default()
        };
        let thinking = |model: &str, knobs: &ChatKnobs| {
            generation_config(model, knobs).and_then(|c| c.thinking_config)
        };
        let minimal = Some(ThinkingConfig::Level(ThinkingLevel::Minimal));
        // NativeOperator.kt thinkingOff: gemma-4 → minimal, 2.5 → budget 0, 3+ → minimal.
        assert_eq!(thinking("gemma-4-26b-a4b-it", &off), minimal);
        assert_eq!(
            thinking("gemini-2.5-flash", &off),
            Some(ThinkingConfig::Budget(0))
        );
        assert_eq!(thinking("Gemini-3.5-Flash", &off), minimal);
        assert_eq!(thinking("gemini-1.5-flash", &off), None);
        // Gemma 4 is always minimal; the others only when asked.
        assert_eq!(thinking("gemma-4-31b-it", &ChatKnobs::default()), minimal);
        assert_eq!(
            generation_config("gemini-2.5-flash", &ChatKnobs::default()),
            None
        );
        let capped = ChatKnobs {
            max_output_tokens: Some(256.into()),
            disable_thinking: true,
            ..ChatKnobs::default()
        };
        assert_eq!(
            serde_json::to_value(generation_config("gemini-2.5-flash", &capped)).unwrap(),
            json!({"maxOutputTokens": 256, "thinkingConfig": {"thinkingBudget": 0}})
        );
        let zero = ChatKnobs {
            max_output_tokens: Some(0.into()),
            ..ChatKnobs::default()
        };
        assert_eq!(generation_config("gemini-2.5-flash", &zero), None);
    }

    #[test]
    fn parses_text_calls_and_the_output_limit() {
        let reply = parse_response(&json!({"candidates": [{
            "content": {"parts": [
                {"text": "thinking it over", "thought": true},
                {"text": " # Notes\n- one "},
                {"functionCall": {"name": "set_alarm", "args": {"time": "7:00"}}, "thoughtSignature": "s1"},
                {"functionCall": {"name": "no_args"}},
                {"functionCall": {"name": "bad", "args": null}}
            ]},
            "finishReason": "MAX_TOKENS"
        }]}))
        .unwrap();
        assert_eq!(reply.text, "# Notes\n- one");
        assert!(reply.cut_off);
        let calls: Vec<_> = reply
            .tool_calls
            .iter()
            .map(|c| (c.id.as_str(), c.name.as_str(), c.argument_error.is_some()))
            .collect();
        assert_eq!(
            calls,
            vec![
                ("gemini-0", "set_alarm", false),
                ("gemini-1", "no_args", false),
                ("gemini-2", "bad", true),
            ]
        );
        assert_eq!(reply.tool_calls[0].thought_signature.as_deref(), Some("s1"));
        assert_eq!(reply.tool_calls[1].args, json!({}));

        let stop = parse_response(&json!({"candidates": [{"finishReason": "STOP"}]})).unwrap();
        assert_eq!((stop.text.as_str(), stop.cut_off), ("", false));
        assert!(parse_response(&Value::Null).unwrap().tool_calls.is_empty());
        assert!(parse_response(&json!({"candidates": [{"content": {"parts": [null]}}]})).is_err());
        assert!(parse_response(&json!({"candidates": [{"content": {"parts": {}}}]})).is_err());
    }
}
