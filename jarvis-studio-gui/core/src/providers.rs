//! The `providers` domain: model-provider wire shaping. Operations are called as
//! `"providers.<name>"` (see `bridge::call`).
//!
//! Every provider speaks one of two wire formats, and the brain's chat, tools and
//! replies are provider-neutral, so this domain translates both ways: the request body
//! for a chat ([`gemini::build_request`], [`openai::build_request`]) and the reply back to
//! text and tool calls ([`gemini::parse_response`], [`openai::parse_response`]), plus which
//! listed models are usable ([`catalog`]). The TypeScript facades
//! (`src/brain/providers/{gemini,openaiCompat,catalog,models}.ts`) keep the endpoints,
//! credentials, fetch, timeouts, quota bookkeeping and the errors they throw.
//!
//! Attachments stay out of the bridge: a request is built with blank image/PDF data
//! and [`gemini::InlineSlot`]s say where the facade puts the bytes back.

pub mod catalog;
pub mod chat;
pub mod gemini;
pub mod json;
pub mod openai;

use crate::bridge::{run, try_run, unknown, CoreError};
use chat::{ChatKnobs, ChatMessage, ToolDeclaration};
use openai::CompatShape;
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "gemini_generation_config" => run(args, |(model, knobs): (String, ChatKnobs)| {
            gemini::generation_config(&model, &knobs)
        }),
        "gemini_request" => run(
            args,
            |(messages, tools, generation_config, force_tool): (
                Vec<ChatMessage>,
                Vec<ToolDeclaration>,
                Option<Value>,
                bool,
            )| {
                gemini::build_request(&messages, &tools, generation_config, force_tool)
            },
        ),
        "gemini_response" => try_run(args, |(json,): (Value,)| gemini::parse_response(&json)),
        "openai_request" => run(
            args,
            |(model, messages, tools, preset, knobs): (
                String,
                Vec<ChatMessage>,
                Vec<ToolDeclaration>,
                CompatShape,
                ChatKnobs,
            )| openai::build_request(&model, &messages, &tools, &preset, &knobs),
        ),
        "openai_response" => try_run(args, |(json, provider): (Value, String)| {
            openai::parse_response(&json, &provider)
        }),
        "openai_reasoning_effort" => run(args, |(preset, model): (CompatShape, String)| {
            openai::reasoning_effort(&preset, &model)
        }),
        "words_instead_of_call" => run(args, |(detail,): (String,)| {
            openai::words_instead_of_call(&detail)
        }),
        "pick_openrouter" => try_run(args, |(listing,): (Value,)| {
            catalog::pick_openrouter(&listing)
        }),
        "pick_mistral" => try_run(args, |(listing,): (Value,)| catalog::pick_mistral(&listing)),
        "pick_nvidia" => try_run(args, |(listing,): (Value,)| catalog::pick_nvidia(&listing)),
        "gemini_chat_models" => try_run(args, |(listing,): (Value,)| {
            catalog::gemini_chat_models(&listing)
        }),
        "groq_chat_models" => try_run(args, |(listing,): (Value,)| {
            catalog::groq_chat_models(&listing)
        }),
        _ => unknown(name),
    }
}

#[cfg(test)]
mod tests {
    use crate::bridge::call;
    use serde_json::json;

    #[test]
    fn operations_answer_through_the_bridge() {
        let built = call(
            "providers.gemini_request",
            json!([[{"role": "user", "content": "hi", "images": [""]}], [], null, false]),
        )
        .unwrap();
        assert_eq!(
            built,
            json!({
                "body": {"contents": [{"role": "user", "parts": [
                    {"text": "hi"}, {"inlineData": {"mimeType": "image/jpeg", "data": ""}}
                ]}]},
                "inline": [{"content": 0, "part": 1, "message": 0, "image": 0}]
            })
        );
        assert_eq!(
            call(
                "providers.gemini_generation_config",
                json!(["gemini-2.5-flash", {}])
            ),
            Ok(json!(null))
        );
        assert_eq!(
            call(
                "providers.openai_response",
                json!([{"choices": []}, "groq"])
            ),
            Ok(json!(null))
        );
        assert!(call(
            "providers.gemini_response",
            json!([{"candidates": [{"content": {"parts": 1}}]}])
        )
        .is_err());
        assert_eq!(
            call("providers.words_instead_of_call", json!(["nope"])),
            Ok(json!(""))
        );
        assert_eq!(
            call(
                "providers.openai_reasoning_effort",
                json!([{"maxTokensField": "max_tokens", "reasoningEffort": true}, "qwen3"])
            ),
            Ok(json!("low"))
        );
    }

    #[test]
    fn a_request_body_keeps_the_key_order_it_was_given() {
        let body = call(
            "providers.openai_request",
            json!([
                "m",
                [{"role": "assistant", "content": "", "toolCalls": [{"id": "1", "name": "f", "args": {"z": 1, "a": 2}}]}],
                [],
                {"maxTokensField": "max_tokens"},
                {}
            ]),
        )
        .unwrap();
        assert_eq!(
            body["messages"][0]["tool_calls"][0]["function"]["arguments"],
            json!(r#"{"z":1,"a":2}"#)
        );
        let keys: Vec<&String> = body.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["model", "messages"]);
    }
}
