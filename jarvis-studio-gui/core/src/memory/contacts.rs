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

/// The most people one "which one?" offers; native matching names no more than this.
pub const MAX_OPTIONS: usize = 5;

/// "Which Priya?", asked as a choice (MASTERPLAN F4: a question decision) instead of an
/// error the model has to turn into a question.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Question {
    /// The card's and the notification's title: "Which Priya?".
    pub title: String,
    /// What JARVIS says or writes: "Which Priya, sir: Priya Shah or Priya Mehta?".
    pub spoken: String,
    pub pick: &'static str,
    /// The people to pick from, as saved, each once, at most [`MAX_OPTIONS`].
    pub options: Vec<String>,
}

/// The question for `query` among `names`, or `None` when there is nothing to choose
/// between (fewer than two different people, or no name said).
pub fn question(query: &str, names: &[String]) -> Option<Question> {
    let said = js::trim(query)
        .split(js::is_js_space)
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut options: Vec<String> = Vec::new();
    for n in names {
        let n = js::trim(n);
        if !n.is_empty() && !options.iter().any(|o| o == n) {
            options.push(n.to_owned());
        }
    }
    options.truncate(MAX_OPTIONS);
    if said.is_empty() || options.len() < 2 {
        return None;
    }
    // Said in lower case ("message priya"): asked back as a name ("Which Priya?").
    let shown = if said.chars().any(char::is_uppercase) {
        said
    } else {
        said.split(' ')
            .map(|w| {
                let mut c = w.chars();
                c.next()
                    .map(|f| f.to_uppercase().chain(c).collect::<String>())
                    .unwrap_or_default()
            })
            .collect::<Vec<_>>()
            .join(" ")
    };
    let (last, rest) = options.split_last()?;
    let list = format!("{} or {last}", rest.join(", "));
    Some(Question {
        title: format!("Which {shown}?"),
        spoken: format!("Which {shown}, sir: {list}?"),
        pick: if options.len() > 3 {
            "Pick one under “Waiting for you” in JARVIS"
        } else {
            "Pick one on the notification"
        },
        options,
    })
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

    #[test]
    fn asks_which_one_among_different_people() {
        let q = question(
            "  priya ",
            &names(&["Priya Shah", "Priya Mehta", "Priya Shah"]),
        )
        .unwrap();
        assert_eq!(q.title, "Which Priya?");
        assert_eq!(q.spoken, "Which Priya, sir: Priya Shah or Priya Mehta?");
        assert_eq!(q.options, names(&["Priya Shah", "Priya Mehta"]));
        let three = question("Rahul", &names(&["Rahul Gym", "Rahul Verma", "Rahul K"])).unwrap();
        assert_eq!(
            three.spoken,
            "Which Rahul, sir: Rahul Gym, Rahul Verma or Rahul K?"
        );
    }

    #[test]
    fn parked_contact_choices_point_to_buttons_that_exist() {
        let people = names(&["A", "B", "C", "D"]);
        let pick = |n| question("Sam", &people[..n]).unwrap().pick;
        assert_eq!(pick(3), "Pick one on the notification");
        assert_eq!(pick(4), "Pick one under “Waiting for you” in JARVIS");
    }

    #[test]
    fn no_question_without_a_choice() {
        assert_eq!(question("Priya", &names(&["Priya Shah"])), None);
        assert_eq!(
            question("Priya", &names(&["Priya Shah", " Priya Shah "])),
            None
        );
        assert_eq!(question("  ", &names(&["A", "B"])), None);
    }

    #[test]
    fn offers_at_most_five_and_keeps_the_name_as_said() {
        let many: Vec<String> = (0..8).map(|i| format!("Sam {i}")).collect();
        let q = question("SAM", &many).unwrap();
        assert_eq!(q.options.len(), MAX_OPTIONS);
        assert_eq!(q.title, "Which SAM?");
    }
}
