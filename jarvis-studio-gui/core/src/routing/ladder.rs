//! The route ladder's shape: which model leads a turn and in what order the rest are
//! tried. Port of the pure part of `src/brain/routes.ts` `routesFor` and of
//! `src/brain/ask.ts` `fastFirst` (their tests run against it).
//!
//! [`plan`] depends only on the config and the turn's class, so the facade caches it.
//! What changes between turns stays with the shell and is filled in there: the ranked
//! ladders ([`super::rank::ladder`]), the quota book (which ranked model leads), the
//! retired-model remap, dead pooled models and the pooled providers' discovered
//! models, then the de-duplicated chain is expanded to one route per key.

use crate::js;
use crate::policy::{model_class_for, ModelClass};
use serde::{Deserialize, Serialize};

/// Groq's fast/cheap tier — the last thing to try before giving up on Groq.
/// Matches the desktop app's `_AUTO_FAST_GROQ`.
const GROQ_FAST: &str = "openai/gpt-oss-20b";

/// The built-in defaults, which live in `resolveConfig.ts` (the facade passes them).
#[derive(Debug, Clone, Deserialize)]
pub struct Defaults {
    pub gemini: String,
    pub groq: String,
    pub vertex: String,
}

/// What [`plan`] reads from the config, with JavaScript's truthiness applied.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanInput {
    /// `cfg.tier`.
    pub tier: Option<String>,
    /// `Boolean(cfg.vertexServiceAccountJson)`.
    pub vertex_account: bool,
    /// `cfg.providerScope` (empty or absent means "auto").
    pub provider_scope: Option<String>,
    /// `Boolean(cfg.autoModel)`.
    pub auto_model: bool,
    /// `cfg.model`.
    pub model: Option<String>,
    /// `cfg.autoSwitchModels !== false`.
    pub auto_switch: bool,
    /// The turn's requested `ChatModelClass`, if any.
    pub requested_class: Option<String>,
    pub defaults: Defaults,
    /// `EXTRA_PROVIDERS`: the pooled free providers, in fallback order.
    pub pooled: Vec<String>,
}

/// One stretch of the chain after its head.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Step {
    /// The ranked ladder over the scoped provider.
    Scoped,
    /// The ranked ladder over every keyed, non-pooled provider.
    Ranked,
    /// A provider's built-in models.
    Models {
        provider: String,
        models: Vec<String>,
    },
    /// A pooled provider's discovered models (`catalogModels`, read by the shell).
    Pooled { provider: String },
}

/// The chain's head. `model` absent: the first of a pooled provider's discovered
/// models (or none).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Head {
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// Everything about a turn's ladder that the config decides.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutePlan {
    /// The Google provider this config talks to: "vertex" or "gemini".
    pub google: String,
    /// "auto" or the one provider routing is scoped to.
    pub scope: String,
    /// The ranking tier this turn wants (absent for a class that has none).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rank_tier: Option<&'static str>,
    /// Auto mode: the first scoped ranked model with a usable route leads, when the
    /// scoped ladder isn't empty; `head` otherwise.
    pub ranked_head: bool,
    pub head: Head,
    /// The chain after the head, when the head's provider isn't Groq…
    pub steps: Vec<Step>,
    /// …and when it is (Groq's built-in models then come before Google's).
    pub groq_head_steps: Vec<Step>,
}

/// `/^(gemini|gemma)/i` (non-Unicode `i`: ASCII letters only).
fn is_gemini_model(id: &str) -> bool {
    ["gemini", "gemma"].iter().any(|p| {
        id.as_bytes()
            .get(..p.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(p.as_bytes()))
    })
}

/// Google's cheapest tier — a smaller model answering beats no answer. Vertex and
/// the Developer API have separate model lifecycles (see resolveConfig.ts), so they
/// get separate picks: each id appears in that surface's curated list in
/// `providers/models.ts`, and using the other one 404s.
fn google_fast(google: &str) -> String {
    if google == "vertex" {
        "gemini-2.5-flash-lite".into()
    } else {
        "gemini-3.5-flash".into() // 2.0-flash-lite retired 2026-09-22
    }
}

/// Best known chat model in each strength bucket for Auto mode. These remain
/// intentionally conservative: the route ladder still tries lower-capability
/// fallbacks if a preferred model is unavailable to the user's key.
fn google_smart(google: &str, d: &Defaults) -> String {
    if google == "vertex" {
        "gemini-2.5-flash".into()
    } else {
        d.gemini.clone()
    }
}

/// The Gemini Developer API's broadly available default is Flash. Do not send
/// free-tier keys to a Pro SKU merely because a request sounds difficult.
fn google_very_smart(google: &str, d: &Defaults) -> String {
    if google == "vertex" {
        d.vertex.clone()
    } else {
        d.gemini.clone()
    }
}

/// `routesFor`'s decisions for one config and turn class (see the module docs).
///
/// The user's choice decides the head and how far the ladder may stray from it:
///   - a specific model → that model, then (fallback on) its provider's others, then all;
///   - Auto on one provider → the best of that provider's models for this turn, then
///     (fallback on) everything else;
///   - Auto on Auto → the whole ranking. The fallback switch has nothing to pin here.
///
/// Tail is graceful degradation: same provider first (identical wire shape and tool
/// support, so the switch is invisible), then the others, then the pooled providers.
pub fn plan(input: &PlanInput) -> RoutePlan {
    let d = &input.defaults;
    // Vertex when a Service Account is configured, else the Gemini Developer API.
    let google = if input.tier.as_deref() == Some("vertex") && input.vertex_account {
        "vertex"
    } else {
        "gemini"
    };
    let google_default = if google == "vertex" {
        &d.vertex
    } else {
        &d.gemini
    };
    let scope = match input.provider_scope.as_deref() {
        None | Some("") => "auto",
        Some(s) => s,
    };
    let class = input.requested_class.as_deref();
    let rank_tier = match class.unwrap_or("smart") {
        "dumb" => Some("fast"),
        "smart" => Some("mid"),
        "very-smart" => Some("flagship"),
        _ => None,
    };

    let requested_google = match class {
        Some("dumb") => google_fast(google),
        Some("very-smart") => google_very_smart(google, d),
        _ => google_smart(google, d),
    };
    let requested_groq = if class == Some("dumb") {
        GROQ_FAST.to_owned()
    } else {
        d.groq.clone()
    };
    let google_models = if input.auto_model {
        vec![
            requested_google,
            google_smart(google, d),
            google_very_smart(google, d),
            google_fast(google),
        ]
    } else {
        vec![google_default.clone(), google_fast(google)]
    };
    let groq_models = if input.auto_model {
        vec![requested_groq, d.groq.clone(), GROQ_FAST.to_owned()]
    } else {
        vec![d.groq.clone(), GROQ_FAST.to_owned()]
    };
    // The built-in models for one provider — what it offers before any ranking.
    let built_in = |provider: &str| -> Step {
        let models = |models: &[String]| Step::Models {
            provider: provider.to_owned(),
            models: models.to_vec(),
        };
        if provider == "groq" {
            models(&groq_models)
        } else if provider == google {
            models(&google_models)
        } else if input.pooled.iter().any(|p| p == provider) {
            Step::Pooled {
                provider: provider.to_owned(),
            }
        } else {
            models(&[])
        }
    };

    let head = if !input.auto_model {
        let configured = js::trim(input.model.as_deref().unwrap_or_default());
        let provider = if scope != "auto" {
            scope
        } else if is_gemini_model(configured) {
            google
        } else {
            "groq"
        };
        // Image models only make images; never route chat through one.
        let (provider, model) = if model_class_for(configured) == ModelClass::Image {
            if provider == "groq" {
                (provider, d.groq.as_str())
            } else {
                (google, google_default.as_str())
            }
        } else {
            (provider, configured)
        };
        Head {
            provider: provider.to_owned(),
            model: Some(model.to_owned()),
        }
    } else {
        // Before the first ranking: the built-in pick for this turn.
        let provider = if scope != "auto" {
            scope
        } else if input.tier.as_deref() == Some("groq") {
            "groq"
        } else {
            google
        };
        let model = match built_in(provider) {
            Step::Models { models, .. } => Some(models.into_iter().next().unwrap_or_default()),
            _ => None,
        };
        Head {
            provider: provider.to_owned(),
            model,
        }
    };

    // Automatic switching off keeps every turn inside the user's choice: the one
    // model they picked, or the one provider they picked. Its keys are still walked
    // by the shell: a second key is the same model with its own quota, not a
    // different model answering. Auto on Auto has no choice to stay inside.
    let fallback = input.auto_switch;
    let pinned_model =
        !input.auto_model && !fallback && head.model.as_deref().is_some_and(|m| !m.is_empty());
    let pinned_provider = input.auto_model && scope != "auto" && !fallback;

    let steps_after = |head_provider: &str| -> Vec<Step> {
        let mut steps = Vec::new();
        if pinned_model {
            return steps;
        }
        // The chosen provider's other models first (cheapest switch).
        if scope != "auto" {
            steps.push(Step::Scoped);
            steps.push(built_in(scope));
        }
        if !pinned_provider {
            steps.push(Step::Ranked);
            let first = if head_provider == "groq" {
                "groq"
            } else {
                google
            };
            let second = if first == "groq" { google } else { "groq" };
            steps.push(built_in(first));
            steps.push(built_in(second));
            // Then the pooled free providers, each with the models discovered for it.
            // More free quota, never a replacement for the primary.
            steps.extend(input.pooled.iter().map(|p| built_in(p)));
        }
        steps
    };

    RoutePlan {
        google: google.to_owned(),
        scope: scope.to_owned(),
        rank_tier,
        ranked_head: input.auto_model,
        steps: steps_after(""),
        groq_head_steps: steps_after("groq"),
        head,
    }
}

/// `fastFirst`'s order: the routes that were slow lately moved behind the rest, the
/// order otherwise kept. Indices into the input.
pub fn fast_first(slow: &[bool]) -> Vec<usize> {
    let fast = slow.iter().enumerate().filter(|(_, s)| !**s);
    let slow = slow.iter().enumerate().filter(|(_, s)| **s);
    fast.chain(slow).map(|(i, _)| i).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(auto_model: bool, scope: &str, model: &str, auto_switch: bool) -> PlanInput {
        PlanInput {
            tier: Some("groq".into()),
            vertex_account: false,
            provider_scope: Some(scope.into()),
            auto_model,
            model: Some(model.into()),
            auto_switch,
            requested_class: Some("smart".into()),
            defaults: Defaults {
                gemini: "gem-default".into(),
                groq: "groq-default".into(),
                vertex: "vertex-default".into(),
            },
            pooled: vec!["openrouter".into(), "nvidia".into()],
        }
    }

    fn models(provider: &str, ids: &[&str]) -> Step {
        Step::Models {
            provider: provider.into(),
            models: ids.iter().map(|m| (*m).to_owned()).collect(),
        }
    }

    #[test]
    fn auto_on_auto_walks_the_whole_ranking_then_built_ins_then_pools() {
        let p = plan(&input(true, "", "", true));
        assert_eq!(
            (p.google.as_str(), p.scope.as_str(), p.rank_tier),
            ("gemini", "auto", Some("mid"))
        );
        assert!(p.ranked_head);
        assert_eq!(
            p.head,
            Head {
                provider: "groq".into(),
                model: Some("groq-default".into())
            }
        );
        let groq = models("groq", &["groq-default", "groq-default", GROQ_FAST]);
        let gemini = models(
            "gemini",
            &[
                "gem-default",
                "gem-default",
                "gem-default",
                "gemini-3.5-flash",
            ],
        );
        let pooled = |p: &str| Step::Pooled { provider: p.into() };
        assert_eq!(
            p.groq_head_steps,
            [
                Step::Ranked,
                groq.clone(),
                gemini.clone(),
                pooled("openrouter"),
                pooled("nvidia")
            ]
        );
        assert_eq!(
            p.steps,
            [
                Step::Ranked,
                gemini,
                groq,
                pooled("openrouter"),
                pooled("nvidia")
            ]
        );
    }

    #[test]
    fn a_pinned_model_or_provider_stays_put() {
        let pinned = plan(&input(false, "auto", " Gemma-3 ", false));
        assert_eq!(
            pinned.head,
            Head {
                provider: "gemini".into(),
                model: Some("Gemma-3".into())
            }
        );
        assert!(pinned.steps.is_empty() && pinned.groq_head_steps.is_empty());
        // An empty model pins nothing.
        assert!(!plan(&input(false, "auto", "", false)).steps.is_empty());

        let provider = plan(&input(true, "openrouter", "", false));
        assert_eq!(
            provider.head,
            Head {
                provider: "openrouter".into(),
                model: None
            }
        );
        assert_eq!(
            provider.steps,
            [
                Step::Scoped,
                Step::Pooled {
                    provider: "openrouter".into()
                }
            ]
        );
    }

    #[test]
    fn image_models_never_lead_and_vertex_needs_an_account() {
        let mut i = input(false, "auto", "gemini-2.5-flash-image", true);
        i.tier = Some("vertex".into());
        assert_eq!(plan(&i).head.model.as_deref(), Some("gem-default"));
        i.vertex_account = true;
        let p = plan(&i);
        assert_eq!(
            (p.google.as_str(), p.head.model.as_deref()),
            ("vertex", Some("vertex-default"))
        );
        i.requested_class = Some("image".into());
        assert_eq!(plan(&i).rank_tier, None);
        i.requested_class = None;
        assert_eq!(plan(&i).rank_tier, Some("mid"));
    }

    #[test]
    fn fast_first_is_a_stable_partition() {
        assert_eq!(fast_first(&[true, false, true, false]), [1, 3, 0, 2]);
        assert!(fast_first(&[]).is_empty());
    }
}
