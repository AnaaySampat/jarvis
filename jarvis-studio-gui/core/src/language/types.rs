//! The conversation shapes of `src/brain/types.ts`, field for field.
//!
//! Optional TypeScript fields are `Option`s that vanish when absent (never `null`),
//! so a message that makes the round trip compares equal to the one sent.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// A tool's arguments: `Record<string, unknown>`.
pub type Args = Map<String, Value>;

/// One turn in the conversation the model is given (`ChatMessage`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    /// "system", "user", "assistant" or "tool".
    pub role: String,
    pub content: String,
    /// For role "tool": which tool call this is the result of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    /// For role "tool": the function name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    /// For role "assistant": the calls the model requested.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
    /// Base64 JPEG images.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<String>>,
    /// Attached documents (base64).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docs: Option<Vec<Doc>>,
    /// What the chat shows when it isn't what the model got.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display: Option<String>,
    /// For role "assistant" in saved history: the calls behind this answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace: Option<Vec<ToolTrace>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_pending: Option<bool>,
    /// Someone else's words, or the reply to them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external: Option<bool>,
}

impl ChatMessage {
    /// A message with just a role and its text.
    pub fn new(role: &str, content: &str) -> Self {
        ChatMessage {
            role: role.to_owned(),
            content: content.to_owned(),
            ..ChatMessage::default()
        }
    }
}

/// A document attached to a user message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Doc {
    pub mime: String,
    pub data: String,
}

/// A function call emitted by the model (`ToolCall`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub args: Args,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub argument_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thought_signature: Option<String>,
    /// The model that made the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// One call a past turn made, kept with its answer (`ToolTrace`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolTrace {
    pub name: String,
    pub args: Args,
    pub ok: bool,
    pub summary: String,
}
