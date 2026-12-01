//! Keyword recall: the memory store's embeddings-free fact ranker and the pure
//! decisions behind `PersistentStore` (fact identity, tombstones, forgetting, clipping).
//! Port of the pure parts of `src/brain/memory/store.ts`. This is the *keyword* store;
//! semantic recall (`vectorStore.ts`) and procedural workflows are separate systems.

use crate::js;
use serde::Serialize;
use std::collections::HashSet;

/// Filtered out of both sides before scoring so common words (the, a, is, what)
/// don't drown out genuine keyword overlap.
const STOPWORDS: &[&str] = &[
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "i", "me", "my", "you",
    "your", "he", "she", "it", "we", "they", "them", "and", "or", "but", "if", "of", "at", "by",
    "for", "with", "about", "to", "from", "in", "on", "up", "down", "out", "so", "than", "that",
    "this", "these", "those", "what", "when", "where", "who", "how", "do", "does", "did", "can",
    "could", "will", "would", "should", "just",
];

/// How long a "forgotten" tombstone is kept (ms).
pub const GONE_KEEP_MS: f64 = 90.0 * 86_400_000.0;
/// At most this many tombstones survive a merge (the newest).
const GONE_MAX: usize = 2000;
/// A single turn's content is clipped to this many UTF-16 units before persisting.
pub const CLIP_CHARS: usize = 2800;

/// Lower-cased `[a-z0-9']+` words of more than one character that aren't stopwords.
fn tokenize(text: &str) -> Vec<String> {
    js::re(r"[a-z0-9']+", "g")
        .find_iter(&text.to_lowercase())
        .map(|m| m.as_str().to_owned())
        .filter(|w| w.len() > 1 && !STOPWORDS.contains(&w.as_str()))
        .collect()
}

/// `array.slice(0, k)` end index for a JavaScript number `k` (negative counts from the end).
fn slice_end(len: usize, k: f64) -> usize {
    if k.is_nan() {
        return 0;
    }
    let k = k.trunc();
    let len_f = len as f64;
    let end = if k < 0.0 {
        (len_f + k).max(0.0)
    } else {
        k.min(len_f)
    };
    end as usize
}

/// Embeddings-free fact ranker for tiers without Vertex (no semantic search
/// available). Scores each fact by how many distinct query keywords it shares and
/// returns the top `k` (a stable sort, so ties keep their stored order). Falls back to
/// `facts` unranked when nothing overlaps at all — better to hand over everything than
/// to arbitrarily drop facts the ranker has no real signal about.
pub fn keyword_rank(query: &str, facts: &[String], k: f64) -> Vec<String> {
    let query_words: HashSet<String> = tokenize(query).into_iter().collect();
    if query_words.is_empty() {
        return facts.to_vec();
    }
    let mut scored: Vec<(usize, &String)> = facts
        .iter()
        .map(|f| {
            let score = tokenize(f)
                .iter()
                .filter(|w| query_words.contains(*w))
                .count();
            (score, f)
        })
        .collect();
    if !scored.iter().any(|(score, _)| *score > 0) {
        return facts.to_vec();
    }
    scored.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
    let end = slice_end(scored.len(), k);
    scored
        .into_iter()
        .take(end)
        .map(|(_, f)| f.clone())
        .collect()
}

/// A fact's identity across devices: its text, lower-cased, spacing collapsed, no
/// trailing full stop. Mirrors the desktop's `memory_sync.fact_key`.
pub fn fact_key(text: &str) -> String {
    let lower = js::trim(text).to_lowercase();
    let spaced = js::re(r"\s+", "g").replace_all(&lower, " ");
    let trimmed = js::re(r"[ .!]+$", "").replace(&spaced, "");
    js::utf16_slice(&trimmed, 0, 300)
}

/// The result of [`split_forgotten`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ForgetSplit {
    /// Facts that stay.
    pub kept: Vec<String>,
    /// Facts the request removed, in stored order.
    pub removed: Vec<String>,
}

/// Which facts `forget(text)` removes: every fact containing `text` (trimmed,
/// case-insensitive). An empty `text` matches everything, as the substring test does.
pub fn split_forgotten(facts: &[String], text: &str) -> ForgetSplit {
    let needle = js::trim(text).to_lowercase();
    let (removed, kept) = facts
        .iter()
        .cloned()
        .partition(|f| f.to_lowercase().contains(&needle));
    ForgetSplit { kept, removed }
}

/// Fold forgotten fact keys into the tombstone list (`(key, ms)` in storage order).
///
/// With a non-zero `at`, each key is stamped (never moving a newer stamp backwards);
/// with `at` 0 the keys are cleared (the fact is known again). Tombstones older than
/// [`GONE_KEEP_MS`] before `now` age out, and only the newest 2000 survive, returned
/// oldest first.
pub fn merge_tombstones(
    mut gone: Vec<(String, f64)>,
    keys: &[String],
    at: f64,
    now: f64,
) -> Vec<(String, f64)> {
    for key in keys.iter().filter(|k| !k.is_empty()) {
        let at_index = gone.iter().position(|(k, _)| k == key);
        if at != 0.0 && !at.is_nan() {
            match at_index.and_then(|i| gone.get_mut(i)) {
                Some(entry) => entry.1 = entry.1.max(at),
                None => gone.push((key.clone(), at)),
            }
        } else if let Some(i) = at_index {
            gone.remove(i);
        }
    }
    let cutoff = now - GONE_KEEP_MS;
    gone.retain(|(_, t)| *t >= cutoff);
    gone.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let drop = gone.len().saturating_sub(GONE_MAX);
    gone.split_off(drop)
}

/// Clip a single turn's content before persisting it: [`CLIP_CHARS`] UTF-16 units and
/// an ellipsis, so a long answer can't blow up the stored history.
pub fn clip(text: &str) -> String {
    if js::utf16_len(text) > CLIP_CHARS {
        format!("{}…", js::utf16_slice(text, 0, CLIP_CHARS))
    } else {
        text.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn ranks_by_shared_keywords_and_falls_back_to_everything() {
        let facts = v(&[
            "My sister is called Priya",
            "I like green tea",
            "My dog is called Rex",
            "I live in Leeds",
            "I work as a nurse",
        ]);
        assert_eq!(
            keyword_rank("what is my sister called", &facts, 1.0),
            v(&["My sister is called Priya"])
        );
        assert_eq!(keyword_rank("zzz qqq", &facts, 3.0), facts);
        assert_eq!(keyword_rank("the a is", &facts, 3.0), facts);
        // Ties keep stored order.
        assert_eq!(
            keyword_rank("called", &facts, 2.0),
            v(&["My sister is called Priya", "My dog is called Rex"])
        );
    }

    #[test]
    fn slice_end_follows_array_slice() {
        assert_eq!(slice_end(5, 3.0), 3);
        assert_eq!(slice_end(5, 9.0), 5);
        assert_eq!(slice_end(5, -2.0), 3);
        assert_eq!(slice_end(5, -9.0), 0);
        assert_eq!(slice_end(5, f64::NAN), 0);
    }

    #[test]
    fn fact_key_normalises() {
        assert_eq!(fact_key("  My  Name\tis   Tony. ! "), "my name is tony");
        assert_eq!(fact_key("x".repeat(400).as_str()).len(), 300);
    }

    #[test]
    fn forgetting_splits_on_substring() {
        let facts = v(&["I like Tea", "I like coffee", "My cat is Tom"]);
        let split = split_forgotten(&facts, "  LIKE ");
        assert_eq!(split.removed, v(&["I like Tea", "I like coffee"]));
        assert_eq!(split.kept, v(&["My cat is Tom"]));
        assert_eq!(split_forgotten(&facts, "").removed.len(), 3);
    }

    #[test]
    fn tombstones_stamp_clear_age_and_cap() {
        let day = 86_400_000.0;
        let now = 200.0 * day;
        let old = vec![
            ("old".to_owned(), 1.0 * day),
            ("keep".to_owned(), 150.0 * day),
        ];
        let merged = merge_tombstones(old, &v(&["new", "", "keep"]), 190.0 * day, now);
        assert_eq!(
            merged,
            vec![
                ("keep".to_owned(), 190.0 * day),
                ("new".to_owned(), 190.0 * day)
            ]
        );
        let cleared = merge_tombstones(merged, &v(&["new"]), 0.0, now);
        assert_eq!(cleared, vec![("keep".to_owned(), 190.0 * day)]);

        let many: Vec<(String, f64)> = (0..2100)
            .map(|i| (format!("k{i}"), now - 1000.0 + f64::from(i)))
            .collect();
        let capped = merge_tombstones(many, &[], 0.0, now);
        assert_eq!(capped.len(), 2000);
        assert_eq!(capped.first().map(|e| e.0.as_str()), Some("k100"));
    }

    #[test]
    fn clip_counts_utf16_units() {
        assert_eq!(clip("short"), "short");
        let long = "a".repeat(2801);
        assert_eq!(js::utf16_len(&clip(&long)), 2801);
        assert!(clip(&long).ends_with('…'));
    }
}
