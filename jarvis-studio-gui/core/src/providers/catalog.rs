//! Which listed models are usable chat models: the pure half of
//! `src/brain/providers/catalog.ts` (the pooled providers' pickers) and
//! `src/brain/providers/models.ts` (Gemini's and Groq's listings for the model picker).
//! The listing calls, the on-device cache and the dead-model marks stay there, and so
//! does the picker's sort, which is locale collation (`localeCompare`, ICU).

use super::json::{self, js_string, type_error, Js};
use crate::js;
use serde::Serialize;
use serde_json::Value;

/// Ranked candidates kept per pooled provider, so a pick that turns out dead is
/// replaced from the last listing without another network call.
pub const CANDIDATES_PER_PROVIDER: usize = 8;

/// Names that say "not a general chat model": safety/embedding/code tools, and
/// domain- or modality-specialised variants (finance, health, vision-language…).
const NOT_CHAT: &str = r"safety|guard|embed|rerank|reward|moderation|code|coder|ocr|parse|retriev|-vl\b|-vl:|vision|omni|-fin\b|-fin:|sante|medic|legal|-mini\b|-mini:|nano|lite\b";

fn not_chat(id: &str) -> bool {
    js::test(NOT_CHAT, "i", id)
}

/// Tiny models can't hold the operator's one-JSON-command protocol; giant ones are
/// slow on free capacity. A stated 20–150B is preferred.
const MIN_BILLIONS: f64 = 20.0;
const MAX_BILLIONS: f64 = 150.0;

/// NVIDIA's public /v1/models is a stale catalog, not what a key can call. On
/// 2026-09-23 a free account's model page offered three models: two answered 410
/// "reached its end of life" (llama-3.3-70b-instruct, qwen2.5-coder-32b), and every
/// listed pick 404'd or timed out. The one that answered is this — which the name
/// filter drops ("nano", "omni") — so it leads regardless. When NVIDIA retires it, its
/// 404/410 marks it dead (`markModelDead`) for a week at the cost of one call.
const NVIDIA_SEED: &str = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning";

/// Mistral's stable aliases, preferred in this order (small first — fast).
const MISTRAL_PREFERRED: [&str; 3] = [
    "mistral-small-latest",
    "mistral-medium-latest",
    "mistral-large-latest",
];

/// The largest parameter count a model id states ("26b-a4b" → 26), or `None`.
///
/// The TypeScript matched `/(?:^|[-_\/:.])(\d+(?:\.\d+)?)b(?=$|[-_:.])/gi`; the
/// lookahead is written out here: a size is digits (with an optional decimal part)
/// and a `b`, after the start or a separator, before the end or a separator (`/` only
/// counts before it). The trailing separator isn't consumed, so "x-7b-8b" states both.
pub fn stated_billions(id: &str) -> Option<f64> {
    let bytes = id.as_bytes();
    let mut sizes: Vec<f64> = Vec::new();
    let mut at = 0;
    while at <= bytes.len() {
        match size_at(bytes, at) {
            Some((end, size)) => {
                sizes.push(size);
                at = end.max(at + 1);
            }
            None => at += 1,
        }
    }
    sizes.into_iter().reduce(f64::max)
}

/// One match of the size pattern starting at `at`: where it ends and the size. Tries
/// the regex's alternatives in its order (`^` first, then a separator).
fn size_at(bytes: &[u8], at: usize) -> Option<(usize, f64)> {
    let starts = [
        (at == 0).then_some(at),
        bytes
            .get(at)
            .filter(|b| matches!(b, b'-' | b'_' | b'/' | b':' | b'.'))
            .map(|_| at + 1),
    ];
    starts
        .into_iter()
        .flatten()
        .find_map(|digits_at| size_from(bytes, digits_at))
}

/// `(\d+(?:\.\d+)?)b(?=$|[-_:.])` at `from`, with the regex's backtracking: the decimal
/// part is tried first, then without it.
fn size_from(bytes: &[u8], from: usize) -> Option<(usize, f64)> {
    let int_end = digits_end(bytes, from);
    if int_end == from {
        return None;
    }
    let with_fraction = (bytes.get(int_end) == Some(&b'.'))
        .then(|| digits_end(bytes, int_end + 1))
        .filter(|&end| end > int_end + 1);
    [with_fraction, Some(int_end)]
        .into_iter()
        .flatten()
        .find_map(|number_end| {
            let after = number_end + 1;
            let b_ok = matches!(bytes.get(number_end), Some(b'b' | b'B'));
            let boundary_ok = matches!(bytes.get(after), None | Some(b'-' | b'_' | b':' | b'.'));
            if !(b_ok && boundary_ok) {
                return None;
            }
            let text = std::str::from_utf8(bytes.get(from..number_end)?).ok()?;
            text.parse::<f64>().ok().map(|size| (after, size))
        })
}

fn digits_end(bytes: &[u8], from: usize) -> usize {
    let mut end = from;
    while bytes.get(end).is_some_and(u8::is_ascii_digit) {
        end += 1;
    }
    end
}

/// Stated sizes in the 20–150B band first, largest first, then unsized ids in the
/// provider's own order; stated sizes outside the band are dropped.
pub fn rank_by_size(ids: &[String]) -> Vec<String> {
    let mut sized: Vec<(f64, &String)> = ids
        .iter()
        .filter_map(|id| stated_billions(id).map(|b| (b, id)))
        .filter(|(b, _)| (MIN_BILLIONS..=MAX_BILLIONS).contains(b))
        .collect();
    // Stable, like Array.prototype.sort.
    sized.sort_by(|a, b| b.0.total_cmp(&a.0));
    sized
        .into_iter()
        .map(|(_, id)| id.clone())
        .chain(
            ids.iter()
                .filter(|id| stated_billions(id).is_none())
                .cloned(),
        )
        .collect()
}

/// The entries of a listing's `data` (`json?.data ?? []`).
fn entries<'a>(listing: &'a Value, field: &str) -> Result<&'a [Value], String> {
    match listing.prop(field) {
        None => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        Some(_) => Err(type_error(&format!("{field}.filter is not a function"))),
    }
}

/// An entry's id when it is a string (`typeof m?.id === "string"`).
fn string_id(m: &Value) -> Option<&str> {
    m.prop("id").and_then(Value::as_str)
}

/// `[...new Set(ids)].slice(0, n)`.
fn unique_first(ids: impl IntoIterator<Item = String>, n: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for id in ids {
        if out.len() == n {
            break;
        }
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

/// OpenRouter: free (`:free`), tool-capable (the chat loop sends tools), general,
/// mid-to-large.
pub fn pick_openrouter(listing: &Value) -> Result<Vec<String>, String> {
    let mut ids: Vec<String> = Vec::new();
    for m in entries(listing, "data")? {
        let Some(id) = string_id(m).filter(|id| id.ends_with(":free")) else {
            continue;
        };
        let takes_tools = match m.prop("supported_parameters") {
            None => false,
            Some(params) => json::includes(params, "tools")?,
        };
        if takes_tools && !not_chat(id) {
            ids.push(id.to_owned());
        }
    }
    let mut ranked = rank_by_size(&ids);
    ranked.truncate(CANDIDATES_PER_PROVIDER);
    Ok(ranked)
}

/// Mistral publishes capabilities per model and stable "-latest" aliases: prefer
/// those aliases (small first — fast), else any chat + function-calling model that
/// isn't deprecated.
pub fn pick_mistral(listing: &Value) -> Result<Vec<String>, String> {
    let ids: Vec<String> = entries(listing, "data")?
        .iter()
        .filter_map(|m| {
            let id = string_id(m)?;
            let capable = |flag: &str| {
                m.prop("capabilities").and_then(|c| c.prop(flag)) != Some(&Value::Bool(false))
            };
            let deprecated = m.prop("deprecation").is_some_and(Js::truthy);
            (capable("completion_chat")
                && capable("function_calling")
                && !deprecated
                && !not_chat(id))
            .then(|| id.to_owned())
        })
        .collect();
    let preferred = MISTRAL_PREFERRED
        .iter()
        .filter(|alias| ids.iter().any(|id| id == *alias))
        .map(|alias| (*alias).to_owned());
    Ok(unique_first(
        preferred.chain(ids.iter().cloned()),
        CANDIDATES_PER_PROVIDER,
    ))
}

/// NVIDIA's listing carries no capability flags, so choose instruct-tuned general
/// models by name, with OpenRouter's size preference, after the one seed known to answer.
pub fn pick_nvidia(listing: &Value) -> Result<Vec<String>, String> {
    let ids: Vec<String> = entries(listing, "data")?
        .iter()
        .filter_map(string_id)
        .filter(|id| js::test("instruct|chat|gpt-oss", "i", id) && !not_chat(id))
        .map(str::to_owned)
        .collect();
    Ok(unique_first(
        std::iter::once(NVIDIA_SEED.to_owned()).chain(rank_by_size(&ids)),
        CANDIDATES_PER_PROVIDER,
    ))
}

/// A model picker option (`ModelOpt`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModelOpt {
    pub value: String,
    pub label: String,
}

/// Gemini SKUs that aren't free-tier chat models.
const GEMINI_DROP: &str =
    r"embedding|aqa|imagen|veo|-tts|image|learnlm|vision-latest|exp-|preview|thinking|native-audio";

/// No Whisper/TTS/guard/embedding models in Groq's chat picker.
const GROQ_DROP: &str =
    r"whisper|distil-whisper|tts|guard|embed|moderation|playai|orpheus|canopylabs|distil";

/// The chat models in a Gemini `GET /models` listing, in listing order: those that
/// `generateContent`, named gemini*/gemma*, minus embeddings, image, audio, preview and
/// experimental SKUs. Labelled with the display name where there is one.
pub fn gemini_chat_models(listing: &Value) -> Result<Vec<ModelOpt>, String> {
    let mut out = Vec::new();
    for m in json::iterate(listing.prop("models"), "models")? {
        let m = json::item(m, "model")?;
        let generates = match m.prop("supportedGenerationMethods") {
            None => false,
            Some(methods) => json::includes(methods, "generateContent")?,
        };
        if !generates {
            continue;
        }
        let name = m.prop("name").map(js_string).unwrap_or_default();
        let id = name.strip_prefix("models/").unwrap_or(&name);
        if id.is_empty() || !js::test("^(gemini|gemma)", "i", id) || js::test(GEMINI_DROP, "i", id)
        {
            continue;
        }
        let label = m
            .prop("displayName")
            .filter(|d| d.truthy())
            .map_or_else(|| id.to_owned(), js_string);
        out.push(ModelOpt {
            value: id.to_owned(),
            label,
        });
    }
    Ok(out)
}

/// The chat models in Groq's `GET /models` listing, in listing order.
pub fn groq_chat_models(listing: &Value) -> Result<Vec<ModelOpt>, String> {
    let mut out = Vec::new();
    for m in json::iterate(listing.prop("data"), "data")? {
        let id = json::item(m, "model")?
            .prop("id")
            .map(js_string)
            .unwrap_or_default();
        if id.is_empty() || js::test(GROQ_DROP, "i", &id) {
            continue;
        }
        out.push(ModelOpt {
            value: id.clone(),
            label: id,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_stated_sizes() {
        assert_eq!(stated_billions("google/gemma-4-26b-a4b-it"), Some(26.0));
        assert_eq!(stated_billions("x-7b-8b"), Some(8.0));
        assert_eq!(stated_billions("meta/llama-3.1-405B-instruct"), Some(405.0));
        assert_eq!(stated_billions("m-1.5b:free"), Some(1.5));
        assert_eq!(
            stated_billions("nvidia/nemotron-3-super-120b-a12b:free"),
            Some(120.0)
        );
        assert_eq!(stated_billions("70b"), Some(70.0));
        assert_eq!(stated_billions("a/70b"), Some(70.0));
        assert_eq!(stated_billions("a-70bx"), None);
        assert_eq!(stated_billions("a-70b/x"), None);
        assert_eq!(stated_billions("gpt-4o"), None);
        assert_eq!(stated_billions("a.1.5b"), Some(1.5));
    }

    #[test]
    fn openrouter_picks_free_tool_capable_mid_to_large() {
        let picks = pick_openrouter(&json!({"data": [
            {"id": "a/model-8b:free", "supported_parameters": ["tools"]},
            {"id": "b/model-70b:free", "supported_parameters": ["tools"]},
            {"id": "c/model-120b:free", "supported_parameters": ["tools"]},
            {"id": "d/unsized:free", "supported_parameters": ["tools"]},
            {"id": "e/no-tools-70b:free", "supported_parameters": []},
            {"id": "f/coder-70b:free", "supported_parameters": ["tools"]},
            {"id": "openai/gpt-6-luna-pro", "supported_parameters": ["tools"]},
            {"id": 7},
            null
        ]}))
        .unwrap();
        assert_eq!(
            picks,
            vec!["c/model-120b:free", "b/model-70b:free", "d/unsized:free"]
        );
        assert!(pick_openrouter(&json!({"data": {}})).is_err());
        assert_eq!(pick_openrouter(&Value::Null), Ok(vec![]));
    }

    #[test]
    fn mistral_prefers_latest_aliases() {
        let picks = pick_mistral(&json!({"data": [
            {"id": "codestral-latest", "capabilities": {"completion_chat": true, "function_calling": true}},
            {"id": "mistral-large-latest", "capabilities": {"completion_chat": true, "function_calling": true}},
            {"id": "open-mistral-7b", "capabilities": {"completion_chat": true, "function_calling": false}},
            {"id": "mistral-small-latest", "capabilities": {"completion_chat": true, "function_calling": true}},
            {"id": "mistral-old", "capabilities": {"completion_chat": true}, "deprecation": "2026-01-01"}
        ]}))
        .unwrap();
        assert_eq!(picks, vec!["mistral-small-latest", "mistral-large-latest"]);
    }

    #[test]
    fn nvidia_leads_with_its_seed() {
        let picks = pick_nvidia(&json!({"data": [
            {"id": "nvidia/nv-embedqa-e5-v5"},
            {"id": "meta/llama-3.1-8b-instruct"},
            {"id": "meta/llama-3.3-70b-instruct"},
            {"id": "meta/llama-3.1-405b-instruct"},
            {"id": "openai/gpt-oss-120b"},
            {"id": NVIDIA_SEED}
        ]}))
        .unwrap();
        assert_eq!(
            picks,
            vec![
                NVIDIA_SEED,
                "openai/gpt-oss-120b",
                "meta/llama-3.3-70b-instruct"
            ]
        );
    }

    #[test]
    fn listings_for_the_model_picker() {
        let gemini = gemini_chat_models(&json!({"models": [
            {"name": "models/gemini-2.5-flash", "displayName": "Gemini 2.5 Flash",
             "supportedGenerationMethods": ["generateContent", "countTokens"]},
            {"name": "models/gemma-4-31b-it", "displayName": "",
             "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-embedding-001", "supportedGenerationMethods": ["embedContent"]},
            {"name": "models/gemini-3.5-flash-preview", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/imagen-4", "supportedGenerationMethods": ["generateContent"]},
            {"supportedGenerationMethods": ["generateContent"]}
        ]}))
        .unwrap();
        assert_eq!(
            gemini,
            vec![
                ModelOpt {
                    value: "gemini-2.5-flash".into(),
                    label: "Gemini 2.5 Flash".into()
                },
                ModelOpt {
                    value: "gemma-4-31b-it".into(),
                    label: "gemma-4-31b-it".into()
                },
            ]
        );
        assert!(gemini_chat_models(&json!({"models": [null]})).is_err());
        assert!(
            gemini_chat_models(&json!({"models": [{"supportedGenerationMethods": 1}]})).is_err()
        );

        let groq = groq_chat_models(&json!({"data": [
            {"id": "openai/gpt-oss-20b"}, {"id": "whisper-large-v3"}, {"id": ""}, {}
        ]}))
        .unwrap();
        assert_eq!(
            groq.iter().map(|o| o.value.as_str()).collect::<Vec<_>>(),
            vec!["openai/gpt-oss-20b"]
        );
    }
}
