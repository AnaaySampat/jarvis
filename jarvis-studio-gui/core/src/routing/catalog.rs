//! Curated model catalog: real benchmark scores for the model families JARVIS can
//! reach, so smart routing doesn't depend on an LLM's guess.
//! Port of `src/brain/modelCatalog.ts` (`modelRanker.test.ts` runs against it).
//!
//! [`KNOWN`] mirrors the desktop app's `llm/model_catalog.py` — keep the two tables
//! identical, row for row (docs/ARCHITECTURE.md §2).
//!
//! Scores are the Artificial Analysis Intelligence Index (artificialanalysis.ai,
//! snapshot [`SNAPSHOT`]). Measured on the desktop, an LLM ranking from search alone
//! was far off: gpt-oss-120b 33-65 (real: 12 at high effort), Gemini 3.1 Pro above
//! 3.8 Flash (real: 30 vs 41). The table is the ground truth; the ranker asks an LLM
//! only about models that aren't in it.
//!
//! Where AA lists several reasoning efforts, the score is the one JARVIS actually
//! runs at: Groq gpt-oss gets reasoning_effort=low; other providers use their
//! default, taken as the middle of the published range. Older models AA no longer
//! tracks sit below their tracked successor (marked "older").
//!
//! To update: re-read the leaderboard, edit KNOWN (here AND on the desktop), bump
//! SNAPSHOT (here AND in `modelCatalog.ts`, which exports it as a constant).

use crate::js;
use regex::Regex;
use serde::{Deserialize, Serialize};

/// A model's speed/strength tier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RankTier {
    Fast,
    Mid,
    Flagship,
}

/// When the scores were read off the leaderboard.
pub const SNAPSHOT: &str = "Sep 2026";

/// At/above this a model is "flagship" (unless it is a small/fast model).
const FLAGSHIP_MIN: f64 = 35.0;

const FAST: Option<RankTier> = Some(RankTier::Fast);
const MID: Option<RankTier> = Some(RankTier::Mid);
const FLAGSHIP: Option<RankTier> = Some(RankTier::Flagship);
/// Not a chat model (score -1).
const NONE: Option<RankTier> = None;

/// (pattern on the normalized id, score, tier, note). First match wins, so a more
/// specific pattern must come before a general one. Score -1 = not a chat model.
/// Patterns are JavaScript regex sources, as on the desktop.
#[rustfmt::skip]
pub const KNOWN: &[(&str, i32, Option<RankTier>, &str)] = &[
    // ── Google Gemini / Gemma ──
    (r"^gemini-3\.8-flash-lite", 24, FAST, "AA est. (3.5 Flash-Lite 22-24)"),
    (r"^gemini-3\.8-flash", 41, FLAGSHIP, "AA 41"),
    (r"^gemini-3\.7-flash", 39, FLAGSHIP, "AA 37-40"),
    (r"^gemini-3\.6-flash", 34, MID, "AA 34"),
    (r"^gemini-3\.5-flash-lite", 22, FAST, "AA 22"),
    (r"^gemini-3\.5-flash", 33, MID, "AA 33-34"),
    (r"^gemini-3\.1-pro", 30, MID, "AA 30"),
    (r"^gemini-3\.1-flash-lite", 16, FAST, "AA 16"),
    (r"^gemini-3-flash", 26, MID, "AA 26"),
    (r"^gemini-2\.5-pro", 16, MID, "AA 16"),
    (r"^gemini-2\.5-flash-lite", 9, FAST, "AA 9"),
    (r"^gemini-2\.5-flash", 13, MID, "AA 13"),
    (r"^gemini-2\.0-flash-lite", 5, FAST, "older"),
    (r"^gemini-2\.0-flash", 7, FAST, "older"),
    (r"^gemma-4-31b", 19, MID, "AA 19"),
    (r"^gemma-4-26b", 17, MID, "AA 17"),
    (r"^gemma-4-12b", 14, FAST, "AA 14"),
    (r"^gemma-4-e4b", 9, FAST, "AA 9"),
    (r"^gemma-4-e2b", 8, FAST, "AA 8"),
    (r"^gemma-3n", 5, FAST, "AA 5"),
    (r"^gemma-3-", 5, FAST, "AA 4-5"),
    (r"^(recurrent)?gemma-2", 2, FAST, "older"),
    // ── OpenAI open weights (Groq runs them at reasoning_effort=low) ──
    (r"^gpt-oss-120b", 10, MID, "AA 10 (low effort)"),
    (r"^gpt-oss-20b", 9, FAST, "AA 9-10"),
    (r"^gpt-oss-safeguard", -1, NONE, "classifier"),
    // Not in NON_CHAT as "omni": that would also drop nemotron-3-nano-omni, the one
    // NVIDIA model known to answer.
    (r"^gemini-omni", -1, NONE, "multimodal generation, not chat"),
    // ── Qwen / Kimi / GLM / DeepSeek / MiniMax ──
    (r"^qwen3\.8-27b", 26, MID, "AA 20-34 by effort"),
    (r"^qwen3\.6-35b", 18, MID, "AA 18"),
    (r"^qwen3\.5-9b", 14, FAST, "AA 14"),
    (r"^qwen3\.5-4b", 13, FAST, "AA 13"),
    (r"^kimi-k3", 39, FLAGSHIP, "AA 34-44 by effort"),
    (r"^kimi-k2\.7", 26, MID, "AA 26"),
    (r"^glm-5\.3-flash", 42, FLAGSHIP, "AA 42"),
    (r"^glm-5\.3", 40, FLAGSHIP, "AA 45 max effort"),
    (r"^deepseek-v4\.1-flash", 35, FLAGSHIP, "AA 39 max effort"),
    (r"^deepseek-coder", 1, FAST, "older"),
    (r"^minimax-m3", 29, MID, "AA 29"),
    // ── NVIDIA Nemotron ──
    (r"^nemotron-3-ultra", 23, MID, "AA 23"),
    (r"^nemotron-3\.5-lightning", 13, FAST, "AA 13"),
    (r"^nemotron-3-super", 13, MID, "AA 13"),
    (r"^nemotron-3-nano-omni", 10, FAST, "AA 10"),
    (r"^nemotron-(3-nano|nano-3)", 9, FAST, "AA 9"),
    (r"^llama-3\.1-nemotron-ultra", 8, MID, "AA 8"),
    (r"^llama-3\.1-nemotron-70b", 5, MID, "older"),
    (r"^llama-3\.1-nemotron-51b", 4, MID, "older"),
    (r"^nemotron-4-340b", 4, MID, "older"),
    (r"^mistral-nemo-minitron", 2, FAST, "older"),
    (r"^llama3-chatqa", 2, MID, "older"),
    // ── Meta Llama ──
    (r"^llama-4-maverick", 10, MID, "AA 10"),
    (r"^llama-4-scout", 8, FAST, "AA 8"),
    (r"^llama-3\.3-70b", 8, MID, "AA 8"),
    (r"^llama-3\.1-405b", 7, MID, "AA 7"),
    (r"^llama-3\.2-90b", 6, MID, "AA 6"),
    (r"^llama-3\.2-11b", 5, FAST, "AA 5"),
    (r"^llama-?2", 1, FAST, "older"),
    (r"^muse-glimmer", 17, MID, "AA 17"),
    // ── Mistral (Mistral API ids and NVIDIA-hosted ones) ──
    (r"^mistral-large-2(-|$)", 4, MID, "older"),
    (r"^mistral-large-(latest|3|25)", 9, MID, "AA 9"),
    (r"^mistral-large$", 4, MID, "older"),
    (r"^mistral-medium", 14, MID, "AA 14"),
    (r"^mistral-small", 11, FAST, "AA 9-11"),
    (r"^magistral-medium", 12, MID, "AA 12"),
    (r"^magistral-small", 9, FAST, "AA 9"),
    (r"^ministral-(3-)?14b|^ministral-14b", 6, FAST, "AA 6"),
    (r"^ministral", 5, FAST, "AA 5"),
    (r"^mistral-7b", 2, FAST, "older"),
    (r"^mistral-nemo-\d", 3, FAST, "older"), // not mistral-nemotron (2025)
    (r"^mixtral", 3, MID, "older"),
    (r"^(codestral|devstral)", 6, MID, "coding model"),
    (r"^pixtral", 5, MID, "older"),
    // ── Others seen on NVIDIA / OpenRouter / Groq ──
    (r"^inkling-small", 28, FAST, "AA 28"),
    (r"^inkling", 25, MID, "AA 25"),
    (r"^ling-3\.0-flash-fin", 23, MID, "AA 23"),
    (r"^ling-3\.0-flash", 25, MID, "AA 25"),
    (r"^north-mini-code", 10, FAST, "AA 10"),
    (r"^lfm-?2\.5-2\.6b", 8, FAST, "AA 8"),
    (r"^jamba-1\.7", 6, MID, "AA 6"),
    (r"^jamba", 4, MID, "older"),
    (r"^phi-4", 6, FAST, "AA 6"),
    (r"^phi-3", 2, FAST, "older"),
    (r"^granite-4\.2-30b", 15, MID, "AA 15"),
    (r"^granite-4\.2-8b", 11, FAST, "AA 11"),
    (r"^granite", 2, FAST, "older"),
    (r"^(yi-large|dbrx)", 2, MID, "older"),
    (r"^(sea-lion|zamba2|allam)", 2, FAST, "older / small"),
    (r"^palmyra", 4, MID, "domain model"),
];

/// Not general chat models — never routed to, whatever an LLM says.
const NON_CHAT: &str = concat!(
    "embed|guard|safety|reward|rerank|retriev|whisper|tts|transcribe|parse|ocr|",
    "clip|robotics|computer-use|image|imagen|veo|lyria|detector|calibration|",
    "deplot|kosmos|diffusion|safeguard|cosmos-reason|deep-research|antigravity|",
    "nano-banana|orpheus|fuyu|neva|vila|translate|starcoder|codegemma|codellama",
);

/// Aliases that silently re-point to another model; the concrete ids are ranked.
const ALIAS: &str = r"-latest$";
const ALIAS_OK: &str = r"^(mistral|magistral|ministral|codestral|devstral|pixtral)";

/// Whole tokens only: a bare "mini" would match inside "gemini".
const SPEED: &str = r"(^|[-_.])(lite|mini|nano|tiny|small|xs|instant|lightning|haiku|e\d+b|[1-9]b|1[0-4]b)([-_.:]|$)";

thread_local! {
    /// [`KNOWN`]'s patterns, compiled once (the ranker looks up every listed model).
    static KNOWN_RE: Vec<Regex> = KNOWN.iter().map(|(pattern, ..)| js::re(pattern, "")).collect();
}

/// What the catalog knows about a model (`modelCatalog.ts` `CatalogHit`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum CatalogHit {
    /// A known non-chat model: `{chat: false}` (`chat` is always false).
    NotChat { chat: bool },
    /// A known family's benchmark score.
    Scored {
        score: i32,
        tier: RankTier,
        basis: String,
    },
}

/// "nvidia/nemotron-3-super-120b-a12b:free" → "nemotron-3-super-120b-a12b".
pub fn normalize(model: &str) -> String {
    let lower = js::trim(model).to_lowercase();
    let m = lower.strip_suffix(":free").unwrap_or(&lower);
    m.rsplit_once('/').map_or(m, |(_, last)| last).to_owned()
}

/// Non-chat models, and auto-updating aliases (their target is ranked itself).
pub fn excluded(model: &str) -> bool {
    let n = normalize(model);
    js::test(NON_CHAT, "", &n) || (js::test(ALIAS, "", &n) && !js::test(ALIAS_OK, "", &n))
}

/// Score for a known family, `NotChat` for a known non-chat model, `None` when the
/// table doesn't know it.
pub fn lookup(model: &str) -> Option<CatalogHit> {
    let n = normalize(model);
    let at = KNOWN_RE.with(|compiled| compiled.iter().position(|re| re.is_match(&n)))?;
    let &(_, score, tier, note) = KNOWN.get(at)?;
    let Some(tier) = tier.filter(|_| score >= 0) else {
        return Some(CatalogHit::NotChat { chat: false });
    };
    let basis = if note.starts_with("AA") {
        format!("{note} ({SNAPSHOT})")
    } else {
        note.to_owned()
    };
    Some(CatalogHit::Scored { score, tier, basis })
}

/// Tier for a model the table doesn't know: small/fast by name, else by score.
pub fn tier_for(model: &str, score: f64) -> RankTier {
    tier_by(is_speedy(model), score)
}

/// Conservative score for an unknown model with no LLM estimate: below every
/// tracked current model of its class, so it is only a late fallback.
pub fn guess_score(model: &str) -> i32 {
    guess_by(is_speedy(model))
}

/// A small/fast model by name (a speed word as a whole token of the normalized id).
pub fn is_speedy(model: &str) -> bool {
    js::test(SPEED, "", &normalize(model))
}

/// [`tier_for`] given [`is_speedy`]'s answer.
pub fn tier_by(speedy: bool, score: f64) -> RankTier {
    if speedy {
        RankTier::Fast
    } else if score >= FLAGSHIP_MIN {
        RankTier::Flagship
    } else {
        RankTier::Mid
    }
}

/// [`guess_score`] given [`is_speedy`]'s answer.
pub fn guess_by(speedy: bool) -> i32 {
    if speedy {
        4
    } else {
        6
    }
}

/// Everything the ranker needs to know about one listed model, in one answer.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CatalogFacts {
    pub excluded: bool,
    pub normalized: String,
    pub hit: Option<CatalogHit>,
    pub guess: i32,
}

/// [`excluded`], [`normalize`], [`lookup`] and [`guess_score`] for every model in
/// one call: the ranker looks at every listed model (hundreds with OpenRouter and
/// NVIDIA), and one bridge crossing per fact per model would cost more than the
/// facts themselves.
pub fn describe(models: &[String]) -> Vec<CatalogFacts> {
    models
        .iter()
        .map(|model| CatalogFacts {
            excluded: excluded(model),
            normalized: normalize(model),
            hit: lookup(model),
            guess: guess_score(model),
        })
        .collect()
}

/// [`tier_for`] for each `(model, score)` pair, in order.
pub fn tiers_for(pairs: &[(String, f64)]) -> Vec<RankTier> {
    pairs
        .iter()
        .map(|(model, score)| tier_for(model, *score))
        .collect()
}

/// Known scores as reference points for the LLM that estimates unknown models:
/// `- name: score` lines, best first, thinned evenly to at most `limit`.
pub fn anchors(limit: f64) -> String {
    let mut rows: Vec<(&str, i32)> = KNOWN
        .iter()
        .filter(|(_, score, _, note)| *score > 0 && note.starts_with("AA"))
        .map(|&(pattern, score, ..)| (pattern, score))
        .collect();
    rows.sort_by_key(|row| std::cmp::Reverse(row.1));
    // Math.floor(rows.length / limit), so a limit of 0 or NaN picks no or one row,
    // as the TypeScript did.
    let step = (rows.len() as f64 / limit).floor();
    let step = if step.is_nan() {
        f64::NAN
    } else {
        step.max(1.0)
    };
    let picked: Vec<String> = rows
        .iter()
        .enumerate()
        .filter(|(i, _)| (*i as f64) % step == 0.0)
        .map(|(_, &(pattern, score))| format!("- {}: {score}", anchor_name(pattern)))
        .collect();
    let end = slice_end(limit, picked.len());
    picked.get(..end).unwrap_or_default().join("\n")
}

/// A pattern as a readable family name: "^mistral-large-(latest|3|25)" → "mistral-large".
fn anchor_name(pattern: &str) -> String {
    let bare = pattern.strip_prefix('^').unwrap_or(pattern);
    let bare = bare.strip_suffix('$').unwrap_or(bare).replace('\\', "");
    let head = bare.split('(').next().unwrap_or_default();
    head.trim_end_matches('-').to_owned()
}

/// The end index `array.slice(0, end)` uses for a JavaScript number.
fn slice_end(end: f64, len: usize) -> usize {
    let end = if end.is_nan() { 0.0 } else { end.trunc() };
    let len_f = len as f64;
    let at = if end < 0.0 {
        (len_f + end).max(0.0)
    } else {
        end.min(len_f)
    };
    at as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scored(model: &str) -> Option<(i32, RankTier)> {
        match lookup(model)? {
            CatalogHit::Scored { score, tier, .. } => Some((score, tier)),
            CatalogHit::NotChat { .. } => None,
        }
    }

    #[test]
    fn the_batches_answer_as_the_single_calls_do() {
        let models: Vec<String> = [
            "nvidia/nemotron-3-super-120b-a12b:free",
            "gemini-3.8-flash",
            "text-embedding-004",
            "mistral-large-latest",
            "gpt-4o-latest",
            "vendor/unknown-mini:free",
            "",
        ]
        .iter()
        .map(|m| (*m).to_owned())
        .collect();
        let facts = describe(&models);
        assert_eq!(facts.len(), models.len());
        for (model, f) in models.iter().zip(&facts) {
            assert_eq!(f.excluded, excluded(model), "{model}");
            assert_eq!(f.normalized, normalize(model), "{model}");
            assert_eq!(f.hit, lookup(model), "{model}");
            assert_eq!(f.guess, guess_score(model), "{model}");
        }
        let pairs: Vec<(String, f64)> = models.iter().map(|m| (m.clone(), 50.0)).collect();
        let tiers = tiers_for(&pairs);
        for ((model, score), tier) in pairs.iter().zip(tiers) {
            assert_eq!(tier, tier_for(model, *score), "{model}");
        }
    }

    #[test]
    fn every_pattern_compiles() {
        for (pattern, score, tier, _) in KNOWN {
            assert!(js::try_re(pattern, "").is_ok(), "{pattern}");
            // A chat model has a tier; a non-chat one (score -1) has none.
            assert_eq!(tier.is_some(), *score >= 0, "{pattern}");
        }
    }

    #[test]
    fn scores_known_families() {
        assert_eq!(scored("openai/gpt-oss-120b"), Some((10, RankTier::Mid)));
        assert_eq!(
            scored("gemini-3.8-flash-lite").map(|s| s.1),
            Some(RankTier::Fast)
        );
        assert_eq!(
            scored("nvidia/nemotron-3-super-120b-a12b:free").map(|s| s.0),
            Some(13)
        );
        assert_eq!(lookup("some-new-model"), None);
        assert_eq!(
            lookup("openai/gpt-oss-safeguard-20b"),
            Some(CatalogHit::NotChat { chat: false })
        );
        assert_eq!(
            lookup("gemini-3.8-flash"),
            Some(CatalogHit::Scored {
                score: 41,
                tier: RankTier::Flagship,
                basis: "AA 41 (Sep 2026)".into()
            })
        );
        assert!(
            matches!(lookup("gemini-2.0-flash"), Some(CatalogHit::Scored { basis, .. }) if basis == "older")
        );
    }

    #[test]
    fn excludes_non_chat_and_moving_aliases() {
        assert!(excluded("whisper-large-v3-turbo"));
        assert!(excluded("gemini-flash-latest"));
        assert!(!excluded("mistral-small-latest"));
        assert!(!excluded("openai/gpt-oss-120b"));
    }

    #[test]
    fn speed_words_match_whole_tokens_only() {
        assert_eq!(tier_for("acme-mini-9", 40.0), RankTier::Fast);
        assert_eq!(tier_for("acmegemini-9", 40.0), RankTier::Flagship);
        assert_eq!(tier_for("acmegemini-9", f64::NAN), RankTier::Mid);
        assert_eq!(guess_score("acme-7b"), 4);
        assert_eq!(guess_score("acme"), 6);
    }

    #[test]
    fn normalizes_ids() {
        assert_eq!(normalize(" NVIDIA/Nemotron-3:free "), "nemotron-3");
        assert_eq!(normalize("a/b/c"), "c");
        assert_eq!(normalize(""), "");
    }

    #[test]
    fn anchors_are_best_first_names() {
        let all = anchors(40.0);
        let lines: Vec<&str> = all.lines().collect();
        assert_eq!(lines.first(), Some(&"- glm-5.3-flash: 42"));
        assert_eq!(lines.len(), 40);
        assert_eq!(
            anchor_name(r"^mistral-large-(latest|3|25)"),
            "mistral-large"
        );
        assert_eq!(
            anchor_name(r"^ministral-(3-)?14b|^ministral-14b"),
            "ministral"
        );
        assert_eq!(anchor_name(r"^gemini-3\.8-flash"), "gemini-3.8-flash");
        assert_eq!(anchor_name(r"^mistral-large$"), "mistral-large");
        assert_eq!(anchors(0.0), "");
        assert_eq!(anchors(f64::NAN), "");
        assert_eq!(anchors(2.0).lines().count(), 2);
    }
}
