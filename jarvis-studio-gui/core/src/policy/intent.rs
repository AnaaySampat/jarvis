//! Typed intent, logged beside the word lists (MASTERPLAN F5, first step). The `reply`
//! tool carries the model's own read of how demanding the request was; the groups it
//! needed are the ones whose tools it called or loaded. Both are compared here with what
//! the English cue words decided (`task_model_class`, the `TOOL_GROUPS` cues), so a week
//! of real requests shows where the word lists fall off (Hinglish, Gujarati, slang).
//! Logging only: nothing here changes what a turn advertises or how it runs.

use super::ModelClass;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// What one turn decided, by the word lists and by the model.
#[derive(Debug, Clone, Deserialize)]
pub struct IntentFacts {
    /// `task_model_class` of the request.
    pub regex_class: ModelClass,
    /// The groups the request's own words cued.
    pub cued: Vec<String>,
    /// The groups the last two answers used (offered too, but not from these words).
    #[serde(default)]
    pub recent: Vec<String>,
    /// `reply`'s `class`: "chat", "normal" or "hard"; absent when the turn ended otherwise.
    #[serde(default)]
    pub model_class: Option<String>,
    /// The groups the model called tools from or loaded.
    #[serde(default)]
    pub used: Vec<String>,
}

/// Where the two disagreed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentDiff {
    /// The model's class, mapped onto the strength labels; None when it gave none.
    pub model_class: Option<ModelClass>,
    /// None when there is nothing to compare.
    pub class_differs: Option<bool>,
    /// Groups the model needed that nothing offered up front: each cost a load_tools round.
    pub missed: Vec<String>,
    /// Groups the words cued that the model never used: their tools were sent for nothing.
    pub unused: Vec<String>,
}

/// The model's word for a request's class, as a strength label.
pub fn model_class_word(word: &str) -> Option<ModelClass> {
    match word.trim().to_lowercase().as_str() {
        "chat" => Some(ModelClass::Dumb),
        "normal" => Some(ModelClass::Smart),
        "hard" => Some(ModelClass::VerySmart),
        _ => None,
    }
}

pub fn intent_diff(facts: &IntentFacts) -> IntentDiff {
    let model_class = facts.model_class.as_deref().and_then(model_class_word);
    let cued: BTreeSet<&str> = facts.cued.iter().map(String::as_str).collect();
    let offered: BTreeSet<&str> = cued
        .iter()
        .copied()
        .chain(facts.recent.iter().map(String::as_str))
        .collect();
    let used: BTreeSet<&str> = facts.used.iter().map(String::as_str).collect();
    IntentDiff {
        model_class,
        class_differs: model_class.map(|m| m != facts.regex_class),
        missed: used.difference(&offered).map(|g| g.to_string()).collect(),
        unused: cued.difference(&used).map(|g| g.to_string()).collect(),
    }
}

/// One logged turn, as the summary reads it.
#[derive(Debug, Clone, Deserialize)]
pub struct LoggedIntent {
    pub regex_class: ModelClass,
    pub diff: IntentDiff,
}

/// A week of turns in numbers (Settings ▸ Diagnostics).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct IntentSummary {
    pub turns: u32,
    /// Turns whose reply carried a class.
    pub labelled: u32,
    pub class_differs: u32,
    /// The words rated the request lighter than the model did: its thinking was capped
    /// lower than it needed.
    pub words_lighter: u32,
    /// The words rated it heavier: a stronger model or more thinking than it needed.
    pub words_heavier: u32,
    /// Turns that needed a group nothing offered.
    pub missed_turns: u32,
    /// Turns whose words cued a group that wasn't used.
    pub unused_turns: u32,
    pub missed_by_group: BTreeMap<String, u32>,
    pub unused_by_group: BTreeMap<String, u32>,
}

fn rank(class: ModelClass) -> u8 {
    match class {
        ModelClass::Dumb => 0,
        ModelClass::Smart => 1,
        ModelClass::VerySmart | ModelClass::Image => 2,
    }
}

pub fn intent_summary(entries: &[LoggedIntent]) -> IntentSummary {
    let mut out = IntentSummary {
        turns: 0,
        labelled: 0,
        class_differs: 0,
        words_lighter: 0,
        words_heavier: 0,
        missed_turns: 0,
        unused_turns: 0,
        missed_by_group: BTreeMap::new(),
        unused_by_group: BTreeMap::new(),
    };
    for entry in entries {
        out.turns += 1;
        if let Some(model) = entry.diff.model_class {
            out.labelled += 1;
            let (words, model) = (rank(entry.regex_class), rank(model));
            if words != model {
                out.class_differs += 1;
            }
            if words < model {
                out.words_lighter += 1;
            }
            if words > model {
                out.words_heavier += 1;
            }
        }
        if !entry.diff.missed.is_empty() {
            out.missed_turns += 1;
        }
        if !entry.diff.unused.is_empty() {
            out.unused_turns += 1;
        }
        for g in &entry.diff.missed {
            *out.missed_by_group.entry(g.clone()).or_default() += 1;
        }
        for g in &entry.diff.unused {
            *out.unused_by_group.entry(g.clone()).or_default() += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(
        regex: ModelClass,
        cued: &[&str],
        recent: &[&str],
        model: Option<&str>,
        used: &[&str],
    ) -> IntentFacts {
        let v = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect();
        IntentFacts {
            regex_class: regex,
            cued: v(cued),
            recent: v(recent),
            model_class: model.map(str::to_string),
            used: v(used),
        }
    }

    #[test]
    fn the_models_words_map_onto_strengths() {
        assert_eq!(model_class_word("chat"), Some(ModelClass::Dumb));
        assert_eq!(model_class_word(" Normal "), Some(ModelClass::Smart));
        assert_eq!(model_class_word("hard"), Some(ModelClass::VerySmart));
        assert_eq!(model_class_word("medium"), None);
    }

    #[test]
    fn a_hinglish_request_the_cues_missed_shows_up() {
        // "kal subah 6 baje ka alarm laga do": no English cue, the model loaded the clock.
        let diff = intent_diff(&facts(
            ModelClass::Smart,
            &[],
            &[],
            Some("normal"),
            &["clock"],
        ));
        assert_eq!(diff.class_differs, Some(false));
        assert_eq!(diff.missed, vec!["clock"]);
        assert!(diff.unused.is_empty());
    }

    #[test]
    fn recent_groups_count_as_offered_but_not_as_cued() {
        let diff = intent_diff(&facts(
            ModelClass::VerySmart,
            &["web"],
            &["editor"],
            Some("chat"),
            &["editor"],
        ));
        assert_eq!(diff.model_class, Some(ModelClass::Dumb));
        assert_eq!(diff.class_differs, Some(true));
        assert!(diff.missed.is_empty());
        assert_eq!(diff.unused, vec!["web"]);
    }

    #[test]
    fn no_class_from_the_model_is_nothing_to_compare() {
        let diff = intent_diff(&facts(ModelClass::Smart, &[], &[], None, &[]));
        assert_eq!(diff.model_class, None);
        assert_eq!(diff.class_differs, None);
        let odd = intent_diff(&facts(ModelClass::Smart, &[], &[], Some("??"), &[]));
        assert_eq!(odd.class_differs, None);
    }

    #[test]
    fn the_summary_counts_each_kind_of_disagreement() {
        let logged = |regex, f: IntentFacts| LoggedIntent {
            regex_class: regex,
            diff: intent_diff(&f),
        };
        let entries = vec![
            logged(
                ModelClass::Smart,
                facts(ModelClass::Smart, &[], &[], Some("hard"), &["clock"]),
            ),
            logged(
                ModelClass::VerySmart,
                facts(ModelClass::VerySmart, &["web"], &[], Some("chat"), &[]),
            ),
            logged(
                ModelClass::Smart,
                facts(ModelClass::Smart, &[], &[], None, &["clock", "web"]),
            ),
        ];
        let s = intent_summary(&entries);
        assert_eq!((s.turns, s.labelled, s.class_differs), (3, 2, 2));
        assert_eq!((s.words_lighter, s.words_heavier), (1, 1));
        assert_eq!((s.missed_turns, s.unused_turns), (2, 1));
        assert_eq!(s.missed_by_group.get("clock"), Some(&2));
        assert_eq!(s.missed_by_group.get("web"), Some(&1));
        assert_eq!(s.unused_by_group.get("web"), Some(&1));
        assert_eq!(intent_summary(&[]).turns, 0);
    }
}
