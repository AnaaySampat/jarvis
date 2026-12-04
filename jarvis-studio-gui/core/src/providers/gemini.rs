//! Gemini / Vertex `generateContent` decisions: the `generationConfig` a model takes
//! (port of `genConfig` in `src/brain/providers/gemini.ts`), and which calls in a request
//! need Google's signature bypass ([`unsigned_steps`]).
//!
//! The request body and the reply parsing stay in TypeScript: a body carries the whole
//! tool palette and chat history (15–30 KB, growing with the chat), and building it here
//! meant shipping that across the bridge on every model call — measured ~10× slower than
//! building it in the WebView. [`unsigned_steps`] gets one small summary per message.

use crate::js;
use crate::policy::Thinking;
use serde::{Deserialize, Serialize};
use serde_json::Number;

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
    /// Cap the model's thinking at this level (a chat round, `policy::chat_thinking`).
    /// `disable_thinking` wins when both are set.
    #[serde(default)]
    pub thinking: Option<Thinking>,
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
    /// `{ thinkingBudget: n }`: Gemini 2.5 (0 turns it off where the model allows).
    #[serde(rename = "thinkingBudget")]
    Budget(u32),
    /// `{ thinkingLevel: "minimal" | "low" }`: Gemini 3.x and Gemma 4.
    #[serde(rename = "thinkingLevel")]
    Level(ThinkingLevel),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThinkingLevel {
    Minimal,
    Low,
}

/// Gemini 2.5's budget for [`Thinking::Low`]: Google's own mapping of "low" onto a 2.5
/// budget (its OpenAI-compatible `reasoning_effort: "low"`).
const LOW_BUDGET: u32 = 1024;
/// The smallest budget 2.5 Pro takes: it can't think less, and 400s on 0.
const PRO_MIN_BUDGET: u32 = 128;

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
        knobs.thinking.and_then(|level| capped(model, level))
    };
    (max_output_tokens.is_some() || thinking_config.is_some()).then_some(GenerationConfig {
        max_output_tokens,
        thinking_config,
    })
}

/// The knob that caps `model`'s thinking at `level`, in the form its generation takes, or
/// `None` for a model with no known way (it keeps its default).
///
/// Every value is one the generation documents for that size of model: 2.5 Flash takes
/// 0–24576, 2.5 Pro 128–32768 (it can't stop thinking), 2.5 Flash-Lite doesn't think
/// unless asked; 3.x Flash takes minimal|low|medium|high, 3.x Pro low|high, and the
/// 3.x Flash-Lite took "minimal" from the native operator (NativeOperator.kt).
fn capped(model: &str, level: Thinking) -> Option<ThinkingConfig> {
    let lite = js::test(r"(?:^|[-_/])lite(?:$|[-_/.])", "i", model);
    let pro = js::test(r"(?:^|[-_/])pro(?:$|[-_/.])", "i", model);
    if js::test(r"gemini-2\.5", "i", model) {
        Some(ThinkingConfig::Budget(match level {
            _ if lite => 0,
            Thinking::Minimal if pro => PRO_MIN_BUDGET,
            Thinking::Minimal => 0,
            Thinking::Low => LOW_BUDGET,
        }))
    } else if js::test("gemini-[3-9]", "i", model) {
        Some(ThinkingConfig::Level(match level {
            _ if lite => ThinkingLevel::Minimal,
            _ if pro => ThinkingLevel::Low,
            Thinking::Minimal => ThinkingLevel::Minimal,
            Thinking::Low => ThinkingLevel::Low,
        }))
    } else {
        None
    }
}

/// One message of a Gemini request, as far as thought signatures go (`buildRequest`
/// sends one per message, in order; anything else is `{}`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureStep {
    /// A user message with text. Google's current turn starts at the last one: a
    /// function response doesn't start one, the loop's own notes (user text) do.
    #[serde(default)]
    pub user_text: bool,
    /// A model step of function calls (one assistant message).
    #[serde(default)]
    pub calls: bool,
    /// The model that made the step's calls (`ToolCall.model`), when known.
    #[serde(default)]
    pub model: Option<String>,
    /// The step's first call carries a thought signature.
    #[serde(default)]
    pub signed: bool,
}

/// The steps (message indexes) whose first function call must carry Google's bypass
/// value instead of what it has, in a request to `model`.
///
/// Gemini 3 400s on a request whose current turn (everything after the last user message
/// with text) has a step of calls whose first call lacks a thought signature, and a
/// signature is only valid for the model that made it. A step answered by another route
/// (Groq winning the 6 s hedge, a fallback Gemini model) has none, or a foreign one;
/// Google documents `skip_thought_signature_validator` for calls it didn't generate. Every
/// Gemini model gets it (2.5 accepts it too); Gemma isn't sent it. Earlier turns aren't
/// validated, so their calls (history replayed unsigned) are left as they are.
pub fn unsigned_steps(model: &str, steps: &[SignatureStep]) -> Vec<usize> {
    if !js::test("^gemini", "i", model) {
        return Vec::new();
    }
    let current = steps.iter().rposition(|s| s.user_text).map_or(0, |i| i + 1);
    steps
        .iter()
        .enumerate()
        .skip(current)
        .filter(|(_, step)| {
            let own = step.model.as_deref().is_none_or(|made_by| made_by == model);
            step.calls && !(step.signed && own)
        })
        .map(|(i, _)| i)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_current_turn_calls_without_an_own_signature_get_the_bypass() {
        let user = || SignatureStep {
            user_text: true,
            ..SignatureStep::default()
        };
        let other = SignatureStep::default;
        let calls = |model: Option<&str>, signed: bool| SignatureStep {
            calls: true,
            model: model.map(str::to_owned),
            signed,
            ..SignatureStep::default()
        };
        let flash = "gemini-3.6-flash";
        let steps = [
            user(),
            calls(None, false), // history replayed unsigned: an earlier turn
            other(),
            other(),
            user(), // the request: the current turn starts after it
            calls(Some("openai/gpt-oss-120b"), false), // Groq won the hedge
            other(),
            calls(Some("gemini-3.5-flash"), true), // another Gemini model's signature
            other(),
            calls(Some(flash), true), // this model's own
            other(),
            calls(Some(flash), false), // its own, but unsigned
            other(),
            calls(None, true), // made by an unknown model, signed: kept
        ];
        assert_eq!(unsigned_steps(flash, &steps), vec![5, 7, 11]);
        // 2.5 accepts the bypass too; Gemma isn't sent it.
        assert_eq!(
            unsigned_steps("Gemini-2.5-flash", &steps),
            vec![5, 7, 9, 11]
        );
        assert_eq!(
            unsigned_steps("gemma-4-31b-it", &steps),
            Vec::<usize>::new()
        );
        // The loop's own note is user text: the calls before it are an earlier turn.
        let mut noted = steps.to_vec();
        noted.push(user());
        assert_eq!(unsigned_steps(flash, &noted), Vec::<usize>::new());
        // No user text at all: the whole request is the current turn.
        assert_eq!(unsigned_steps(flash, &[calls(None, false)]), vec![0]);
        assert_eq!(unsigned_steps(flash, &[]), Vec::<usize>::new());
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
            thinking: None,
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
    fn a_chat_round_caps_thinking_in_the_form_each_model_takes() {
        let at = |level: Thinking| ChatKnobs {
            thinking: Some(level),
            ..ChatKnobs::default()
        };
        let thinking = |model: &str, level: Thinking| {
            generation_config(model, &at(level)).and_then(|c| c.thinking_config)
        };
        let budget = |n| Some(ThinkingConfig::Budget(n));
        let level = |l| Some(ThinkingConfig::Level(l));
        use Thinking::{Low, Minimal};
        // 2.5: a budget. Flash-Lite stays off; Pro can't go below 128.
        assert_eq!(thinking("gemini-2.5-flash", Low), budget(1024));
        assert_eq!(thinking("gemini-2.5-flash", Minimal), budget(0));
        assert_eq!(thinking("gemini-2.5-flash-lite", Low), budget(0));
        assert_eq!(thinking("gemini-2.5-pro", Minimal), budget(128));
        assert_eq!(thinking("gemini-2.5-pro", Low), budget(1024));
        // 3.x: a level. Pro has no "minimal"; Flash-Lite is the fast tier and stays minimal.
        assert_eq!(thinking("gemini-3.6-flash", Low), level(ThinkingLevel::Low));
        assert_eq!(
            thinking("gemini-3.6-flash", Minimal),
            level(ThinkingLevel::Minimal)
        );
        assert_eq!(
            thinking("gemini-3.5-flash-lite", Low),
            level(ThinkingLevel::Minimal)
        );
        assert_eq!(
            thinking("gemini-3-pro-preview", Minimal),
            level(ThinkingLevel::Low)
        );
        assert_eq!(thinking("gemini-3.1-pro", Low), level(ThinkingLevel::Low));
        // "pro"/"lite" only as a word of the id.
        assert_eq!(
            thinking("gemini-3.6-flash-prompt", Low),
            level(ThinkingLevel::Low)
        );
        // Gemma 4 is always minimal; an unknown family keeps its default.
        assert_eq!(
            thinking("gemma-4-31b-it", Low),
            level(ThinkingLevel::Minimal)
        );
        assert_eq!(thinking("gemini-1.5-flash", Low), None);
        assert_eq!(
            generation_config("gemini-2.5-flash", &ChatKnobs::default()),
            None
        );
        // Turning thinking off wins over a cap.
        let both = ChatKnobs {
            disable_thinking: true,
            thinking: Some(Low),
            ..ChatKnobs::default()
        };
        assert_eq!(
            generation_config("gemini-2.5-flash", &both).and_then(|c| c.thinking_config),
            budget(0)
        );
        assert_eq!(
            serde_json::to_value(generation_config("gemini-3.6-flash", &at(Low))).unwrap(),
            json!({"thinkingConfig": {"thinkingLevel": "low"}})
        );
    }
}
