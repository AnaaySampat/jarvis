//! Smart routing's ranking decisions: scoring every reachable (provider, model), the
//! tier-first ladder over a ranking, and reading the grounded LLM's estimates.
//! Port of the pure parts of `src/brain/modelRanker.ts` (`modelRanker.test.ts` runs
//! against it); the ranking state, its storage and the network stay TypeScript.
//!
//! Two orderings deliberately stay with the shell: [`rows`] answers the rows in
//! discovery order and the facade sorts them (best first, then `localeCompare` on the
//! model id, an ICU collation); and [`ladder`] answers indices into the ranking, so the
//! facade can cache the order and never ships the whole ranking per turn.

use super::catalog::{self, CatalogHit, RankTier};
use super::wire::{self, JsNum};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

/// The tiers, weakest first (`TIERS` in the facade).
const TIERS: [&str; 3] = ["fast", "mid", "flagship"];

/// Below this a model is worse than no answer: on 2026-09-25 the phone operator's
/// ladder held groq/allam-2-7b (AA 2), whose replies aren't usable commands — each
/// one burns a step. Above the unscored guesses (4/6), so a new model still gets in.
const MIN_ROUTE_SCORE: f64 = 3.0;

/// Estimates on another scale (e.g. LMArena Elo ~1200) are rejected whole.
const MAX_ESTIMATE: f64 = 70.0;

/// Discovered chat models per provider, as `Object.entries` lists them.
pub type Listing = Vec<(String, Vec<String>)>;

/// Stored estimates by normalized id, as `Object.entries` lists them.
pub type Entries = Vec<(String, Value)>;

/// Where a ranked score came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Benchmark,
    Llm,
    Guess,
}

/// One ranked (provider, model), field for field and in the order of the facade's
/// `RankedModel` (the ranking is persisted, so the key order is the stored bytes').
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Ranked {
    pub provider: String,
    pub model: String,
    pub score: f64,
    pub tier: RankTier,
    pub tools: bool,
    pub source: Source,
    pub basis: String,
}

/// A cached LLM estimate, as stored: `{chat: false}` or `{score, basis}`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Estimate {
    NotChat { chat: bool },
    Scored { score: f64, basis: String },
}

/// `pairKey` in the facade: `"provider/model"` (the same text names the pair in
/// `noTools`, and two pairs that print the same are one pair, as they were).
fn pair_key(provider: &str, model: &str) -> String {
    format!("{provider}/{model}")
}

/// What a stored estimate says about a model the catalog doesn't know: `None` when
/// there is none (a falsy value), `Some(None)` for "not a chat model" (an object with
/// a `chat` key, whatever its value), else the score and basis.
fn estimate_of(value: Option<&Value>) -> Result<Option<Option<(f64, String)>>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    let falsy = match value {
        Value::Null => true,
        Value::Bool(b) => !b,
        Value::Number(n) => n.as_f64().is_none_or(|n| n == 0.0),
        Value::String(s) => s.is_empty(),
        _ => false,
    };
    if falsy {
        return Ok(None);
    }
    let Value::Object(fields) = value else {
        return Err("an estimate is not an object".into());
    };
    if fields.contains_key("chat") {
        return Ok(Some(None));
    }
    let score = fields.get("score").and_then(Value::as_f64);
    let basis = fields.get("basis").and_then(Value::as_str);
    match (score, basis) {
        (Some(score), Some(basis)) => Ok(Some(Some((score, basis.to_owned())))),
        _ => Err("an estimate needs a numeric score and a text basis".into()),
    }
}

/// `compute` in the facade, before its sort: every (provider, model) in `available`
/// (provider order as `Object.entries` gave it), scored from the catalog, else the
/// cached estimate (keyed by normalized id), else a conservative guess. Non-chat
/// models and duplicates are dropped; `no_tools` pairs are marked tool-less.
pub fn rows(
    available: &[(String, Vec<String>)],
    estimates: &[(String, Value)],
    no_tools: &[String],
) -> Result<Vec<Ranked>, String> {
    let estimates: HashMap<&str, &Value> = estimates.iter().map(|(k, v)| (k.as_str(), v)).collect();
    let no_tools: HashSet<&str> = no_tools.iter().map(String::as_str).collect();
    // What the catalog says per distinct model id (a model listed by several
    // providers is looked up once): `None` for an excluded model, else its entry.
    // The catalog's regexes are the cost here, so each question is asked of every
    // model in one pass (measured faster than interleaving them per model) and
    // nothing is asked that isn't used.
    let mut listed: Vec<&str> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    for model in available.iter().flat_map(|(_, ids)| ids) {
        index.entry(model.as_str()).or_insert_with(|| {
            listed.push(model.as_str());
            listed.len() - 1
        });
    }
    let excluded: Vec<bool> = listed.iter().map(|m| catalog::excluded(m)).collect();
    let hits: Vec<Option<CatalogHit>> = listed
        .iter()
        .zip(&excluded)
        .map(|(m, ex)| if *ex { None } else { catalog::lookup(m) })
        .collect();
    // The unknown models' speed (it sets both the guess and the tier).
    let unknown = |i: usize| {
        !excluded.get(i).copied().unwrap_or(true) && hits.get(i).is_some_and(Option::is_none)
    };
    let speedy: Vec<bool> = (0..listed.len())
        .map(|i| unknown(i) && listed.get(i).is_some_and(|m| catalog::is_speedy(m)))
        .collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for (provider, ids) in available {
        for model in ids {
            let key = pair_key(provider, model);
            if seen.contains(&key) {
                continue;
            }
            let Some(&i) = index.get(model.as_str()) else {
                continue;
            };
            if excluded.get(i).copied().unwrap_or(true) {
                continue;
            }
            seen.insert(key.clone());
            let (score, tier, basis, source) = match hits.get(i).and_then(Option::as_ref) {
                Some(CatalogHit::NotChat { .. }) => continue,
                Some(CatalogHit::Scored { score, tier, basis }) => {
                    (f64::from(*score), *tier, basis.clone(), Source::Benchmark)
                }
                None => {
                    let speedy = speedy.get(i).copied().unwrap_or(false);
                    let normalized = catalog::normalize(model);
                    let (score, basis, source) =
                        match estimate_of(estimates.get(normalized.as_str()).copied())? {
                            Some(None) => continue,
                            Some(Some((score, basis))) => (score, basis, Source::Llm),
                            None => (
                                f64::from(catalog::guess_by(speedy)),
                                "no benchmark data yet".to_owned(),
                                Source::Guess,
                            ),
                        };
                    (score, catalog::tier_by(speedy, score), basis, source)
                }
            };
            out.push(Ranked {
                provider: provider.clone(),
                model: model.clone(),
                score: wire::round(score * 10.0) / 10.0,
                tier,
                tools: !no_tools.contains(key.as_str()),
                source,
                basis: js::utf16_slice(&basis, 0, 80),
            });
        }
    }
    Ok(out)
}

/// One ranked model as the ladder sees it: `[tier, score, tools, provider allowed]`.
#[derive(Debug, Clone, Deserialize)]
pub struct LadderFacts(pub Option<String>, pub JsNum, pub bool, pub bool);

/// `TIERS.indexOf(tier)`: -1 for anything that isn't a tier.
fn tier_index(tier: Option<&str>) -> i64 {
    tier.and_then(|t| TIERS.iter().position(|x| *x == t))
        .map_or(-1, |i| i as i64)
}

/// `ladder` in the facade, as indices into the ranking: the models good enough to
/// route to (score at least [`MIN_ROUTE_SCORE`], provider allowed, tools when the turn
/// needs them), the wanted tier best-first, then each stronger tier, then the weaker
/// ones. A stable sort, as `Array.prototype.sort` is.
pub fn ladder(tier: Option<&str>, needs_tools: bool, models: &[LadderFacts]) -> Vec<usize> {
    let want = tier_index(tier);
    let group = |t: &Option<String>| {
        let t = tier_index(t.as_deref());
        if t == want {
            0
        } else if t > want {
            t - want
        } else {
            10 + (want - t)
        }
    };
    let mut picked: Vec<(usize, i64, f64)> = models
        .iter()
        .enumerate()
        .filter(|(_, LadderFacts(_, score, tools, allowed))| {
            score.0 >= MIN_ROUTE_SCORE && *allowed && (*tools || !needs_tools)
        })
        .map(|(i, LadderFacts(tier, score, ..))| (i, group(tier), score.0))
        .collect();
    // `group(a) - group(b) || b.score - a.score`; a NaN difference compares equal.
    picked.sort_by(|a, b| {
        a.1.cmp(&b.1)
            .then_with(|| (b.2 - a.2).partial_cmp(&0.0).unwrap_or(Ordering::Equal))
    });
    picked.into_iter().map(|(i, ..)| i).collect()
}

/// Chat models the benchmark catalog doesn't cover: normalized, de-duplicated, in
/// listing order.
pub fn unknown_models(listed: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for model in listed {
        if catalog::excluded(model) || catalog::lookup(model).is_some() {
            continue;
        }
        let n = catalog::normalize(model);
        if seen.insert(n.clone()) {
            out.push(n);
        }
    }
    out
}

/// The question the grounded LLM is asked about `ids`, dated `today`.
pub fn estimate_prompt(ids: &[String], today: &str) -> String {
    let mut lines = vec![
        format!(
            "Today is {today}. Estimate each model's Artificial Analysis Intelligence \
             Index. For reference, these are REAL current values on that scale:"
        ),
        catalog::anchors(40.0),
        String::new(),
        "Models to estimate (copy each id exactly):".to_owned(),
    ];
    lines.extend(ids.iter().map(|i| format!("- {i}")));
    lines.push(String::new());
    lines.push(
        "Return [{\"id\": \"<id>\", \"score\": <number on the scale above>, \
         \"basis\": \"<max 8 words: where the estimate came from>\"}]. Use the published \
         value when one exists; otherwise compare with the reference models of the \
         same generation and size. A model that is not a general chat model (speech, \
         image, embedding, OCR, safety classifier, translation-only) gets {\"id\": \
         \"<id>\", \"chat\": false}."
            .to_owned(),
    );
    lines.join("\n")
}

/// The JSON array in an LLM's answer: inside a ```` ``` ```` fence when there is one,
/// from the first `[` to the last `]`. `None` when there is no such span. (The facade
/// parses it with `JSON.parse`, whose answers serde can't match exactly.)
pub fn json_array_text(text: &str) -> Option<String> {
    let mut t = js::trim(text);
    // /```(?:json)?\s*([\s\S]*?)```/: the first fence that has a closing one. A later
    // opening can't have a closing when the first doesn't (its search starts later).
    if let Some(open) = t.find("```") {
        let rest = t.get(open + 3..).unwrap_or_default();
        let rest = rest.strip_prefix("json").unwrap_or(rest);
        let rest = js::trim_start(rest);
        if let Some(close) = rest.find("```") {
            t = js::trim(rest.get(..close).unwrap_or_default());
        }
    }
    let start = t.find('[')?;
    let end = t.rfind(']')?;
    if end <= start {
        return None;
    }
    t.get(start..=end).map(str::to_owned)
}

/// One element of the parsed array, with JavaScript's coercions already applied by
/// the facade: `None` for an element that isn't an object; else `String(row.id ??
/// "")`, `row.chat === false`, `row.score` through `Number()` (`None` when it was
/// `null` or missing) and `String(row.basis ?? "")`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EstimateRow {
    pub id: String,
    pub not_chat: bool,
    pub score: Option<JsNum>,
    pub basis: String,
}

/// `parseEstimates` after the JSON parse: `(normalized id, estimate)` for the ids
/// asked about, first answer per id, in answer order. Any score above
/// [`MAX_ESTIMATE`] means the batch is on another scale: nothing is kept.
pub fn parse_estimates(rows: &[Option<EstimateRow>], ids: &[String]) -> Vec<(String, Estimate)> {
    let mut out: Vec<(String, Estimate)> = Vec::new();
    for row in rows.iter().flatten() {
        let n = catalog::normalize(&row.id);
        if !ids.contains(&n) || out.iter().any(|(k, _)| *k == n) {
            continue;
        }
        if row.not_chat {
            out.push((n, Estimate::NotChat { chat: false }));
            continue;
        }
        let Some(JsNum(score)) = row.score else {
            continue;
        };
        if !score.is_finite() {
            continue;
        }
        if score > MAX_ESTIMATE {
            return Vec::new();
        }
        // Math.max(0, score): never -0.
        let score = if score > 0.0 { score } else { 0.0 };
        out.push((
            n,
            Estimate::Scored {
                score: wire::round(score * 10.0) / 10.0,
                basis: format!("est. {}", js::utf16_slice(&row.basis, 0, 70)),
            },
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn listing(entries: &[(&str, &[&str])]) -> Vec<(String, Vec<String>)> {
        entries
            .iter()
            .map(|(p, ids)| {
                (
                    (*p).to_owned(),
                    ids.iter().map(|m| (*m).to_owned()).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn rows_score_from_the_catalog_then_estimates_then_a_guess() {
        let available = listing(&[
            (
                "gemini",
                &[
                    "gemini-3.8-flash",
                    "gemini-embedding-001",
                    "gemini-3.8-flash",
                ],
            ),
            ("groq", &["mystery-model", "acme-mini", "skip-me"]),
        ]);
        let estimates = vec![
            (
                "acme-mini".to_owned(),
                json!({"score": 40, "basis": "est. x"}),
            ),
            ("skip-me".to_owned(), json!({"chat": false})),
        ];
        let out = rows(&available, &estimates, &["groq/mystery-model".to_owned()]);
        let Ok(out) = out else {
            panic!("rows failed: {out:?}");
        };
        let models: Vec<&str> = out.iter().map(|r| r.model.as_str()).collect();
        assert_eq!(models, ["gemini-3.8-flash", "mystery-model", "acme-mini"]);
        assert_eq!(out[0].source, Source::Benchmark);
        assert_eq!(
            (out[1].score, out[1].tier, out[1].tools),
            (6.0, RankTier::Mid, false)
        );
        assert_eq!(out[1].basis, "no benchmark data yet");
        // The speed word wins over the flagship-level estimate.
        assert_eq!((out[2].source, out[2].tier), (Source::Llm, RankTier::Fast));
    }

    #[test]
    fn a_malformed_estimate_is_refused_not_guessed() {
        let available = listing(&[("groq", &["mystery-model"])]);
        let bad = vec![("mystery-model".to_owned(), json!({"score": "x"}))];
        assert!(rows(&available, &bad, &[]).is_err());
        let falsy = vec![("mystery-model".to_owned(), json!(0))];
        assert_eq!(
            rows(&available, &falsy, &[]).map(|r| r[0].source),
            Ok(Source::Guess)
        );
    }

    #[test]
    fn ladder_groups_tiers_and_keeps_ties_stable() {
        let f = |tier: &str, score: f64, tools: bool, allowed: bool| {
            LadderFacts(Some(tier.to_owned()), JsNum(score), tools, allowed)
        };
        let models = [
            f("flagship", 40.0, true, true),
            f("mid", 30.0, true, true),
            f("fast", 20.0, true, true),
            f("mid", 30.0, true, true),
            f("mid", 2.0, true, true),
            f("mid", 50.0, false, true),
            f("mid", 50.0, true, false),
        ];
        assert_eq!(ladder(Some("mid"), true, &models), [1, 3, 0, 2]);
        assert_eq!(ladder(Some("mid"), false, &models), [5, 1, 3, 0, 2]);
        assert_eq!(ladder(Some("fast"), true, &models), [2, 1, 3, 0]);
        // Not a tier: everything is "weaker", the tiers in reverse.
        let odd = [
            LadderFacts(Some("huge".into()), JsNum(9.0), true, true),
            f("fast", 9.0, true, true),
        ];
        assert_eq!(ladder(Some("mid"), true, &odd), [1, 0]);
        assert_eq!(ladder(None, true, &odd), [0, 1]);
    }

    #[test]
    fn unknown_models_are_normalized_once() {
        let listed: Vec<String> = [
            "a/Mystery:free",
            "mystery",
            "gemini-3.8-flash",
            "whisper-large-v3",
        ]
        .iter()
        .map(|m| (*m).to_owned())
        .collect();
        assert_eq!(unknown_models(&listed), ["mystery"]);
    }

    #[test]
    fn finds_the_json_array() {
        assert_eq!(json_array_text(" x [1] y "), Some("[1]".into()));
        assert_eq!(
            json_array_text("```json\n[{\"a\": [2]}]\n```"),
            Some("[{\"a\": [2]}]".into())
        );
        assert_eq!(json_array_text("```[1]"), Some("[1]".into()));
        assert_eq!(json_array_text("] ["), None);
        assert_eq!(json_array_text(""), None);
    }

    #[test]
    fn parses_estimates_for_the_asked_ids_only() {
        let row = |id: &str, score: Option<f64>, basis: &str| {
            Some(EstimateRow {
                id: id.into(),
                not_chat: false,
                score: score.map(JsNum),
                basis: basis.into(),
            })
        };
        let ids = vec!["a".to_owned(), "b".to_owned(), "c".to_owned()];
        let rows = vec![
            None,
            row("x/A:free", Some(12.34), "AA"),
            row("a", Some(50.0), "second answer ignored"),
            row("b", Some(-3.0), ""),
            Some(EstimateRow {
                id: "c".into(),
                not_chat: true,
                score: None,
                basis: String::new(),
            }),
            row("zzz", Some(500.0), "not asked, so not checked"),
        ];
        let got = parse_estimates(&rows, &ids);
        assert_eq!(
            got,
            vec![
                (
                    "a".into(),
                    Estimate::Scored {
                        score: 12.3,
                        basis: "est. AA".into()
                    }
                ),
                (
                    "b".into(),
                    Estimate::Scored {
                        score: 0.0,
                        basis: "est. ".into()
                    }
                ),
                ("c".into(), Estimate::NotChat { chat: false }),
            ]
        );
        assert!(parse_estimates(&[row("a", Some(71.0), "")], &ids).is_empty());
        assert!(parse_estimates(&[row("a", Some(f64::INFINITY), "")], &ids).is_empty());
    }

    #[test]
    fn the_prompt_lists_every_id() {
        let p = estimate_prompt(&["m1".to_owned(), "m2".to_owned()], "2 December 2026");
        assert!(p.starts_with("Today is 2 December 2026. Estimate"));
        assert!(
            p.contains("\n\nModels to estimate (copy each id exactly):\n- m1\n- m2\n\nReturn [{")
        );
        assert!(p.ends_with("\"chat\": false}."));
    }
}
