//! The `providers` domain: model-provider decisions. Operations are called as
//! `"providers.<name>"` (see `bridge::call`).
//!
//! * [`catalog`] — which listed models are usable chat models (the extra providers'
//!   pickers, the Gemini and Groq Settings lists);
//! * [`gemini`] — the `generationConfig` a Gemini/Gemma model takes, and which calls in a
//!   request carry Google's thought-signature bypass;
//! * [`openai`] — where `reasoning_effort` is accepted, when a rejected forced call is
//!   really an answer, and when an answer is really a call written out as text;
//! * [`json`] — JavaScript reads (`?.`, truthiness, `JSON.parse`) on untyped replies.
//!
//! The TypeScript facades (`src/brain/providers/{gemini,openaiCompat,catalog,models}.ts`)
//! keep the endpoints, credentials, fetch, timeouts, quota bookkeeping, the errors they
//! throw, and the request bodies and reply parsing: a body is the whole tool palette and
//! chat history, and shipping it across the bridge on every model call was measured
//! ~10× slower than building it in the WebView. Listings cross once per discovery, with
//! only the fields the pickers read.

pub mod catalog;
pub mod gemini;
pub mod json;
pub mod openai;

use crate::bridge::{run, try_run, unknown, CoreError};
use gemini::ChatKnobs;
use openai::CompatShape;
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "gemini_generation_config" => run(args, |(model, knobs): (String, ChatKnobs)| {
            gemini::generation_config(&model, &knobs)
        }),
        "gemini_unsigned_steps" => run(
            args,
            |(model, steps): (String, Vec<gemini::SignatureStep>)| {
                gemini::unsigned_steps(&model, &steps)
            },
        ),
        "openai_reasoning_effort" => run(args, |(preset, model): (CompatShape, String)| {
            openai::reasoning_effort(&preset, &model)
        }),
        "openai_chat_reasoning_effort" => run(
            args,
            |(preset, model, knobs): (CompatShape, String, ChatKnobs)| {
                openai::chat_reasoning_effort(&preset, &model, &knobs)
            },
        ),
        "words_instead_of_call" => run(args, |(detail,): (String,)| {
            openai::words_instead_of_call(&detail)
        }),
        "written_call" => run(args, |(text, offered): (String, Vec<String>)| {
            openai::written_call(&text, &offered)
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
        assert_eq!(
            call(
                "providers.gemini_generation_config",
                json!(["gemini-2.5-flash", {}])
            ),
            Ok(json!(null))
        );
        assert_eq!(
            call(
                "providers.gemini_generation_config",
                json!(["gemini-2.5-flash", {"maxOutputTokens": 64, "disableThinking": true}])
            ),
            Ok(json!({"maxOutputTokens": 64, "thinkingConfig": {"thinkingBudget": 0}}))
        );
        assert_eq!(
            call("providers.words_instead_of_call", json!(["nope"])),
            Ok(json!(""))
        );
        assert_eq!(
            call("providers.written_call", json!(["<tool_call>{", ["reply"]])),
            Ok(json!(true))
        );
        assert_eq!(
            call(
                "providers.openai_reasoning_effort",
                json!([{"maxTokensField": "max_tokens", "reasoningEffort": true}, "qwen3"])
            ),
            Ok(json!("none"))
        );
        assert_eq!(
            call(
                "providers.openai_chat_reasoning_effort",
                json!([{"reasoningEffort": true}, "openai/gpt-oss-120b", {"thinking": "low"}])
            ),
            Ok(json!("low"))
        );
        assert_eq!(
            call(
                "providers.gemini_generation_config",
                json!(["gemini-3.6-flash", {"thinking": "minimal"}])
            ),
            Ok(json!({"thinkingConfig": {"thinkingLevel": "minimal"}}))
        );
        assert_eq!(
            call(
                "providers.gemini_unsigned_steps",
                json!([
                    "gemini-3.6-flash",
                    [{"userText": true}, {"calls": true, "model": "openai/gpt-oss-120b"}, {}]
                ])
            ),
            Ok(json!([1]))
        );
        assert!(call("providers.pick_openrouter", json!([{"data": 5}])).is_err());
    }
}
