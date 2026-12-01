//! Gemini / Vertex `generateContent` decisions: the `generationConfig` a model takes.
//! Port of `genConfig` in `src/brain/providers/gemini.ts`.
//!
//! The request body and the reply parsing stay in TypeScript: a body carries the whole
//! tool palette and chat history (15–30 KB, growing with the chat), and building it here
//! meant shipping that across the bridge on every model call — measured ~10× slower than
//! building it in the WebView.

use crate::js;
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
}
