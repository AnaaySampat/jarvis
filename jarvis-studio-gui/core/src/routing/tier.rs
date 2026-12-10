//! Which provider and model a stored config starts from: the decision half of
//! `src/brain/resolveConfig.ts` `resolveBrainConfig` (its tests run against it).
//!
//! Only facts cross the bridge — which credentials exist, the picked model, the stored
//! provider choice. The keys themselves, the service-account JSON and the Vertex
//! project stay in the facade, which splits them and assembles the `BrainConfig`.

use super::ladder::Defaults;
use crate::js;
use crate::policy::{model_class_for, ModelClass};
use serde::{Deserialize, Serialize};

/// Every provider the user can pick in Settings ▸ Models, besides "auto".
const SCOPE_PROVIDERS: [&str; 6] = [
    "vertex",
    "gemini",
    "groq",
    "openrouter",
    "nvidia",
    "mistral",
];

/// Which credentials the user has stored (each `Boolean(...)` in the facade).
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default)]
pub struct Credentials {
    pub vertex: bool,
    pub gemini: bool,
    pub groq: bool,
    pub openrouter: bool,
    pub nvidia: bool,
    pub mistral: bool,
}

impl Credentials {
    fn for_provider(&self, id: &str) -> bool {
        match id {
            "vertex" => self.vertex,
            "gemini" => self.gemini,
            "groq" => self.groq,
            "openrouter" => self.openrouter,
            "nvidia" => self.nvidia,
            "mistral" => self.mistral,
            _ => false,
        }
    }
}

/// What [`resolve`] reads from the stored settings.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TierInput {
    /// `stored.model || ""` (untrimmed).
    #[serde(default)]
    pub model: String,
    /// `stored.providerMode || ""` (unnormalised).
    #[serde(default)]
    pub provider_mode: String,
    pub has: Credentials,
    pub defaults: Defaults,
}

/// The decided part of a `BrainConfig`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TierChoice {
    pub tier: &'static str,
    pub model: String,
    pub auto_model: bool,
    pub provider_scope: String,
}

/// `/^prefix/i` for an ASCII prefix: JavaScript's non-unicode `i` flag never folds a
/// non-ASCII character onto an ASCII one, so an ASCII comparison is exact.
fn starts_with_ci(id: &str, prefix: &str) -> bool {
    id.as_bytes()
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix.as_bytes()))
}

fn is_gemini_model(id: &str) -> bool {
    starts_with_ci(id, "gemini") || starts_with_ci(id, "gemma")
}

/// Image models are reserved for the image-generation route; they can never be
/// selected as a conversational model, even through the free-form override.
fn is_gemini_chat_model(id: &str) -> bool {
    is_gemini_model(id) && model_class_for(id) != ModelClass::Image
}

fn is_groq_model(id: &str) -> bool {
    if id.is_empty() || is_gemini_model(id) {
        return false;
    }
    id.contains('/')
        || [
            "llama",
            "mixtral",
            "gemma",
            "qwen",
            "deepseek",
            "openai/gpt-oss",
        ]
        .iter()
        .any(|p| starts_with_ci(id, p))
}

/// The stored provider choice: a provider id, "auto", or "" (never chosen — older
/// installs, which inferred the provider from the picked model instead).
fn normalize_mode(raw: &str) -> String {
    let m = js::trim(raw).to_lowercase();
    if m == "auto" || SCOPE_PROVIDERS.contains(&m.as_str()) {
        m
    } else {
        String::new()
    }
}

/// Resolve the tier and a concrete model id the chosen provider can actually serve.
pub fn resolve(input: &TierInput) -> TierChoice {
    let picked = js::trim(&input.model);
    let auto = picked.is_empty() || picked.to_lowercase() == "auto";
    let has = input.has;
    let d = &input.defaults;
    let choice = |tier: &'static str, model: &str, auto_model: bool, scope: &str| TierChoice {
        tier,
        model: model.to_owned(),
        auto_model,
        provider_scope: scope.to_owned(),
    };

    // The provider the user scoped routing to. One whose key has since been removed
    // falls back to auto rather than leaving the user with no routes at all.
    let mode = normalize_mode(&input.provider_mode);
    let scope = if !mode.is_empty() && mode != "auto" && has.for_provider(&mode) {
        mode.as_str()
    } else {
        "auto"
    };

    match scope {
        // Honor the user's picked model when it's one the Gemini family can serve;
        // only fall back to the default on "auto" or a foreign (Groq) model id.
        "vertex" | "gemini" => {
            let fallback = if scope == "vertex" {
                &d.vertex
            } else {
                &d.gemini
            };
            let model = if !auto && is_gemini_chat_model(picked) {
                picked
            } else {
                fallback
            };
            let tier = if scope == "vertex" {
                "vertex"
            } else {
                "gemini"
            };
            return choice(tier, model, auto, scope);
        }
        // Anything but a Google id: the picker only offers what Groq's own listing
        // returned, and ids like "allam-2-7b" match no family pattern.
        "groq" => {
            let model = if !auto && !is_gemini_model(picked) {
                picked
            } else {
                &d.groq
            };
            return choice("groq", model, auto, scope);
        }
        _ => {}
    }

    // Google surface + tier for everything the route ladder doesn't choose (and for
    // the ladder's head before the first ranking). Vertex only when it's the one
    // Google credential: GeminiProvider picks its endpoint from the tier, so the
    // tier has to BE vertex for a Vertex route to reach Vertex.
    let (auto_tier, auto_model) = if has.gemini {
        if has.groq {
            ("groq", &d.groq)
        } else {
            ("gemini", &d.gemini)
        }
    } else if has.vertex {
        ("vertex", &d.vertex)
    } else if has.groq {
        ("groq", &d.groq)
    } else {
        ("gemini", &d.gemini)
    };

    if scope != "auto" {
        // A pooled provider (OpenRouter / NVIDIA / Mistral): its routes come from the
        // ladder; the tier stays a keyed Google/Groq one for everything else.
        return choice(auto_tier, if auto { "" } else { picked }, auto, scope);
    }

    // No provider chosen but a model is (installs from before the provider choice):
    // the model's family decides.
    if !auto {
        if is_gemini_chat_model(picked) && has.gemini {
            return choice("gemini", picked, auto, "gemini");
        }
        if is_groq_model(picked) && has.groq {
            return choice("groq", picked, auto, "groq");
        }
        if has.groq {
            let model = if is_groq_model(picked) {
                picked
            } else {
                &d.groq
            };
            return choice("groq", model, auto, "groq");
        }
        if has.gemini {
            let model = if is_gemini_chat_model(picked) {
                picked
            } else {
                &d.gemini
            };
            return choice("gemini", model, auto, "gemini");
        }
    }

    choice(auto_tier, auto_model, true, "auto")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(model: &str, mode: &str, has: Credentials) -> TierInput {
        TierInput {
            model: model.into(),
            provider_mode: mode.into(),
            has,
            defaults: Defaults {
                gemini: "g-default".into(),
                groq: "q-default".into(),
                vertex: "v-default".into(),
            },
        }
    }

    fn pick(model: &str, mode: &str, has: Credentials) -> (&'static str, String, bool, String) {
        let c = resolve(&input(model, mode, has));
        (c.tier, c.model, c.auto_model, c.provider_scope)
    }

    const GEMINI: Credentials = Credentials {
        vertex: false,
        gemini: true,
        groq: false,
        openrouter: false,
        nvidia: false,
        mistral: false,
    };

    #[test]
    fn a_scoped_provider_keeps_a_model_it_can_serve() {
        let both = Credentials {
            groq: true,
            ..GEMINI
        };
        assert_eq!(
            pick(" gemini-x-pro ", "Gemini", both),
            ("gemini", "gemini-x-pro".into(), false, "gemini".into())
        );
        // An image model is never a chat model.
        assert_eq!(pick("gemini-x-image", "gemini", both).1, "g-default");
        // Groq takes anything but a Google id.
        assert_eq!(pick("allam-2-7b", "groq", both).1, "allam-2-7b");
        assert_eq!(pick("Gemma-3", "groq", both).1, "q-default");
    }

    #[test]
    fn a_scope_without_its_key_falls_back_to_auto() {
        assert_eq!(
            pick("auto", "groq", GEMINI),
            ("gemini", "g-default".into(), true, "auto".into())
        );
        let vertex_only = Credentials {
            vertex: true,
            gemini: false,
            ..GEMINI
        };
        assert_eq!(pick("", "nonsense", vertex_only).0, "vertex");
    }

    #[test]
    fn a_pooled_scope_keeps_a_keyed_tier() {
        let pooled = Credentials {
            groq: true,
            openrouter: true,
            ..GEMINI
        };
        assert_eq!(
            pick("vendor/model:free", "openrouter", pooled),
            (
                "groq",
                "vendor/model:free".into(),
                false,
                "openrouter".into()
            )
        );
        assert_eq!(pick("AUTO", "openrouter", pooled).1, "");
    }

    #[test]
    fn legacy_installs_infer_the_provider_from_the_model() {
        let both = Credentials {
            groq: true,
            ..GEMINI
        };
        assert_eq!(
            pick("llama-3.3-70b", "", both),
            ("groq", "llama-3.3-70b".into(), false, "groq".into())
        );
        assert_eq!(
            pick("gemini-x-flash", "", both),
            ("gemini", "gemini-x-flash".into(), false, "gemini".into())
        );
        // Unknown family with a Groq key: Groq's default.
        assert_eq!(pick("mystery", "", both).1, "q-default");
        assert_eq!(pick("mystery", "", GEMINI).1, "g-default");
    }
}
