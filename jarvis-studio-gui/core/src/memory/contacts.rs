//! Which contact the user meant by a name that matches several ("message Priya" with a
//! Priya Shah and a Priya Mehta saved). Native matching (`DirectMatch.kt`) asks rather than
//! guesses; once the user has answered and the message or call went through, the answer
//! is remembered for that name, and the next time the same name matches the same people
//! it is offered first. The approval card still names the person and number before
//! anything is sent, and declining it forgets the choice. The list is kept by
//! `memory/contactChoices.ts`, on this phone only.

use crate::js;
use serde::{Deserialize, Serialize};

/// The most choices kept; the one made longest ago goes first.
pub const MAX_CHOICES: usize = 100;

/// An answer to "which one?" only counts if the send comes this soon after the question.
pub const ANSWER_WINDOW_MS: f64 = 10.0 * 60_000.0;

/// A remembered answer: the name as said (its [`key`]) and the contact it meant.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Choice {
    pub key: String,
    pub name: String,
    pub at: f64,
}

/// A "which one?" still waiting for its answer: what was said, the contacts offered, when.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Asked {
    pub query: String,
    pub names: Vec<String>,
    pub at: f64,
}

/// How a name is remembered: trimmed, lower case, single spaces ("  priya " = "Priya").
pub fn key(query: &str) -> String {
    js::trim(query)
        .split(js::is_js_space)
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// The contact to offer first for `query`, when one was chosen for it before and is among
/// the `names` it matches now. A choice for someone no longer among them is ignored.
pub fn remembered(choices: &[Choice], query: &str, names: &[String]) -> Option<String> {
    let k = key(query);
    choices
        .iter()
        .find(|c| c.key == k)
        .filter(|c| names.contains(&c.name))
        .map(|c| c.name.clone())
}

/// After a message or call to `name` went through: the choices with the answer to `asked`
/// remembered, when `name` was one of the contacts offered and the send came soon enough.
/// `None` when there's nothing to learn.
pub fn learn(
    choices: Vec<Choice>,
    asked: Option<Asked>,
    name: &str,
    now: f64,
) -> Option<Vec<Choice>> {
    let asked = asked?;
    let fresh = now >= asked.at && now - asked.at <= ANSWER_WINDOW_MS;
    if !fresh || !asked.names.iter().any(|n| n == name) {
        return None;
    }
    let k = key(&asked.query);
    if k.is_empty() {
        return None;
    }
    let mut kept: Vec<Choice> = choices.into_iter().filter(|c| c.key != k).collect();
    kept.push(Choice {
        key: k,
        name: name.to_owned(),
        at: now,
    });
    kept.sort_by(|a, b| b.at.total_cmp(&a.at));
    kept.truncate(MAX_CHOICES);
    Some(kept)
}

/// The choices without the one for `query` (the user declined it, or asked to forget it).
pub fn forget(choices: Vec<Choice>, query: &str) -> Vec<Choice> {
    let k = key(query);
    choices.into_iter().filter(|c| c.key != k).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    fn asked(query: &str, list: &[&str], at: f64) -> Option<Asked> {
        Some(Asked {
            query: query.to_owned(),
            names: names(list),
            at,
        })
    }

    #[test]
    fn keys_ignore_case_and_spacing() {
        assert_eq!(key("  Priya   SHAH "), "priya shah");
        assert_eq!(key("priya\tshah"), "priya shah");
        assert_eq!(key("   "), "");
    }

    #[test]
    fn learns_the_answer_to_which_one() {
        let two = ["Priya Shah", "Priya Mehta"];
        let learned = learn(
            vec![],
            asked("Priya", &two, 1_000.0),
            "Priya Shah",
            61_000.0,
        )
        .unwrap();
        assert_eq!(
            learned,
            vec![Choice {
                key: "priya".into(),
                name: "Priya Shah".into(),
                at: 61_000.0
            }]
        );
        assert_eq!(
            remembered(&learned, " priya ", &names(&two)),
            Some("Priya Shah".into())
        );
    }

    #[test]
    fn learns_nothing_from_someone_not_offered_or_too_late() {
        let two = ["Priya Shah", "Priya Mehta"];
        assert_eq!(learn(vec![], asked("Priya", &two, 0.0), "Rohan", 1.0), None);
        assert_eq!(
            learn(
                vec![],
                asked("Priya", &two, 0.0),
                "Priya Shah",
                ANSWER_WINDOW_MS + 1.0
            ),
            None
        );
        assert_eq!(learn(vec![], None, "Priya Shah", 1.0), None);
    }

    #[test]
    fn a_choice_for_someone_no_longer_matching_is_ignored() {
        let learned = learn(
            vec![],
            asked("Priya", &["Priya Shah", "Priya Mehta"], 0.0),
            "Priya Shah",
            1.0,
        )
        .unwrap();
        assert_eq!(
            remembered(&learned, "Priya", &names(&["Priya Mehta", "Priya Rao"])),
            None
        );
        assert_eq!(remembered(&learned, "Pri", &names(&["Priya Shah"])), None);
    }

    #[test]
    fn a_new_answer_replaces_the_old_and_forget_drops_it() {
        let two = ["Priya Shah", "Priya Mehta"];
        let first = learn(vec![], asked("Priya", &two, 0.0), "Priya Shah", 1.0).unwrap();
        let second = learn(first, asked("PRIYA", &two, 2.0), "Priya Mehta", 3.0).unwrap();
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].name, "Priya Mehta");
        assert!(forget(second, "priya").is_empty());
    }

    #[test]
    fn keeps_the_most_recent_choices() {
        let mut list = vec![];
        for i in 0..(MAX_CHOICES + 5) {
            let q = format!("name {i}");
            list = learn(list, asked(&q, &["A", "B"], i as f64), "A", i as f64).unwrap();
        }
        assert_eq!(list.len(), MAX_CHOICES);
        assert!(list.iter().all(|c| c.key != "name 0"));
    }
}
