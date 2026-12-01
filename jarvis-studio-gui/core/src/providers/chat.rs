//! The provider-neutral shapes both wire formats are built from and parsed into:
//! `ChatMessage`, `ToolCall`, `ToolDeclaration` and `LLMReply` from
//! `src/brain/types.ts` / `src/brain/providers/index.ts`, plus the per-call knobs
//! (`ChatOpts`) that change a request body.

use super::json::{self, Js};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

/// Who said a message. Anything that isn't system, assistant or tool is sent as the
/// user's, as the TypeScript did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    System,
    Assistant,
    Tool,
    #[serde(other)]
    User,
}

/// One turn of the conversation, as a provider reads it. The fields only the app reads
/// (`display`, `trace`, `uiId`…) are ignored.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: Role,
    #[serde(default, deserialize_with = "null_as_empty")]
    pub content: String,
    /// role "tool": the call this answers.
    #[serde(default)]
    pub tool_call_id: Option<String>,
    /// role "tool": the function's name (Gemini's functionResponse needs it).
    #[serde(default)]
    pub tool_name: Option<String>,
    /// role "assistant": the calls the model made this turn.
    #[serde(default)]
    pub tool_calls: Option<Vec<HistoryCall>>,
    /// Base64 JPEGs.
    #[serde(default)]
    pub images: Option<Vec<String>>,
    /// Attached documents (base64), for providers that read them (Gemini).
    #[serde(default)]
    pub docs: Option<Vec<Doc>>,
}

impl ChatMessage {
    /// A message with just a role and text.
    pub fn new(role: Role, content: &str) -> Self {
        ChatMessage {
            role,
            content: content.to_owned(),
            tool_call_id: None,
            tool_name: None,
            tool_calls: None,
            images: None,
            docs: None,
        }
    }

    /// The calls on an assistant message, when there are any (`m.toolCalls?.length`).
    pub fn calls(&self) -> Option<&[HistoryCall]> {
        self.tool_calls.as_deref().filter(|calls| !calls.is_empty())
    }
}

/// A user's attachment: its MIME type and base64 bytes.
#[derive(Debug, Clone, Deserialize)]
pub struct Doc {
    pub mime: String,
    #[serde(default)]
    pub data: String,
}

/// A call from an earlier turn, replayed to the model in the history.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCall {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: String,
    /// The arguments object (absent reads as `{}`).
    #[serde(default)]
    pub args: Option<Value>,
    /// Gemini's opaque signature for this call; must go back verbatim.
    #[serde(default)]
    pub thought_signature: Option<String>,
}

impl HistoryCall {
    /// `tc.args ?? {}`.
    pub fn args_or_empty(&self) -> Value {
        self.args.clone().unwrap_or_else(json::empty_object)
    }
}

/// One entry of the tool palette (`ToolDeclaration`). `parameters` is a JSON Schema
/// object and is kept as one: the converters walk it generically, as the TypeScript did.
#[derive(Debug, Clone, Deserialize)]
pub struct ToolDeclaration {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub parameters: Option<Value>,
}

/// The per-call knobs of `ChatOpts` that shape a request body.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatKnobs {
    /// Cap on generated tokens (only a positive one is sent to Gemini).
    #[serde(default)]
    pub max_output_tokens: Option<Number>,
    /// Turn the model's thinking off, where the model takes a way to.
    #[serde(default)]
    pub disable_thinking: bool,
    /// Require a function call where the provider documents how.
    #[serde(default)]
    pub force_tool: bool,
}

/// A call the model made this turn (`ToolCall`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// The decoded arguments object; `{}` when they were malformed.
    pub args: Value,
    /// Set when the wire arguments weren't a JSON object, so validation refuses the
    /// call instead of running it with default arguments.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub argument_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thought_signature: Option<String>,
}

/// A provider's answer for one turn (`LLMReply`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmReply {
    pub text: String,
    pub tool_calls: Vec<ToolCall>,
    /// The model stopped at its output limit: the text ends mid-way. Sent only when true.
    #[serde(skip_serializing_if = "is_false")]
    pub cut_off: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// The error `parseToolArguments` gives arguments that aren't a JSON object.
pub const ARGUMENT_ERROR: &str = "Arguments must be a valid JSON object.";

/// `parseToolArguments` (src/brain/tools/validation.ts), for the parsers here: wire
/// arguments are a JSON object, or a string holding one (OpenAI-style). Anything else
/// — malformed text, an array, `null`, nothing at all — is kept distinguishable from a
/// valid empty object, as `{}` plus an error, so it can never run as default arguments.
pub fn parse_tool_arguments(raw: Option<&Value>) -> (Value, Option<String>) {
    let decoded = match raw {
        Some(Value::String(text)) => json::parse(text),
        other => other.cloned(),
    };
    match decoded {
        Some(args @ Value::Object(_)) => (args, None),
        _ => (json::empty_object(), Some(ARGUMENT_ERROR.to_owned())),
    }
}

/// A string field the provider may send as something else: `x ?? ""`, then `String(x)`
/// for a value of the wrong type (never seen; the TypeScript passed it through as is).
pub(crate) fn text_or_empty(v: Option<&Value>) -> String {
    match v {
        None => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => json::js_string(other),
    }
}

/// `typeof v === "string" ? v : undefined`.
pub(crate) fn string_field(v: &Value, key: &str) -> Option<String> {
    v.prop(key).and_then(Value::as_str).map(str::to_owned)
}

fn null_as_empty<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Option::<String>::deserialize(d).map(Option::unwrap_or_default)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tool_arguments_must_be_an_object() {
        let ok = |raw: Value| parse_tool_arguments(Some(&raw));
        assert_eq!(ok(json!({"a": 1})), (json!({"a": 1}), None));
        assert_eq!(ok(json!(r#"{"b":2}"#)), (json!({"b": 2}), None));
        for bad in [
            json!("{not-json"),
            json!("[1]"),
            json!([1]),
            json!(null),
            json!(3),
        ] {
            assert_eq!(ok(bad), (json!({}), Some(ARGUMENT_ERROR.to_owned())));
        }
        assert_eq!(
            parse_tool_arguments(None),
            (json!({}), Some(ARGUMENT_ERROR.to_owned()))
        );
    }

    #[test]
    fn messages_read_like_the_typescript() {
        let m: ChatMessage = serde_json::from_value(json!({
            "role": "tool", "content": null, "toolName": "x", "trace": [], "uiId": "u"
        }))
        .unwrap();
        assert_eq!((m.role, m.content.as_str()), (Role::Tool, ""));
        let odd: ChatMessage = serde_json::from_value(json!({"role": "narrator"})).unwrap();
        assert_eq!(odd.role, Role::User);
        let user: ChatMessage = serde_json::from_value(json!({"role": "user"})).unwrap();
        assert_eq!(user.role, Role::User);
    }
}
