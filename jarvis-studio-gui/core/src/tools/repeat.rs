//! The repeat guard: a model that calls the same tool with the same arguments again and
//! again, in a row, is told to change course and then stopped. Modelled on OpenClaw's
//! tool repeat guard (a note on the 3rd identical call, a block later), scaled to
//! JARVIS's turn, which allows 24 calls in all.
//!
//! It compares calls, never results, so a call that keeps failing and one that keeps
//! "succeeding" count alike. A call to a tool that isn't available counts by its name
//! only, so a model trying a missing tool with new arguments each time is caught too.
//! Steps that repeat on purpose (`repeatable_step`: "skip three songs") are left alone
//! and break no streak. The streak lives in the turn (TS `TurnState`), passed in and
//! handed back; a new request starts a new one.
//!
//! The older, stricter check stays beside it: the same call with the same result twice
//! back to back ends the turn at once (`stuck_on_repeat`).

use serde::{Deserialize, Serialize};

/// The call that gets the note: the third identical one in a row.
pub const NOTE_AT: u32 = 3;
/// The call that is refused: the sixth identical one in a row.
pub const BLOCK_AT: u32 = 6;

/// The run of identical calls so far this turn.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Streak {
    /// What the calls are compared by: the call signature, or `name:` for a tool that
    /// isn't available. Empty before the first call.
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub count: u32,
}

/// One call, as the guard sees it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallFacts {
    pub name: String,
    /// `callSig(name, args)` (the facade's: canonical arguments, ICU key order).
    pub sig: String,
    /// The tool is offered to this turn and the call is valid.
    pub available: bool,
    /// A step that repeats on purpose (`repeatable_step`).
    #[serde(default)]
    pub repeatable: bool,
    /// It already ran: a read started with the batch before it. It can't be refused any
    /// more, so it gets the note instead.
    #[serde(default)]
    pub ran: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Run,
    /// Run it, and tell the model it is repeating itself.
    Note,
    /// Don't run it.
    Block,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Verdict {
    pub streak: Streak,
    pub action: Action,
    /// What the model is told with the call's result (`Note`) or in its place (`Block`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Decide one call against the streak before it.
pub fn check(prev: &Streak, call: &CallFacts) -> Verdict {
    if call.repeatable {
        return Verdict {
            streak: prev.clone(),
            action: Action::Run,
            message: None,
        };
    }
    let key = if call.available {
        call.sig.clone()
    } else {
        format!("{}:", call.name)
    };
    let count = if !prev.key.is_empty() && prev.key == key {
        prev.count.saturating_add(1)
    } else {
        1
    };
    let streak = Streak { key, count };
    let (action, message) = if count >= BLOCK_AT && !call.ran {
        (
            Action::Block,
            Some(format!(
                "Not run: {} was called with the same arguments {count} times in a row. Stop \
                 repeating it. Answer with what you have, say plainly what didn't work, or do \
                 something different.",
                call.name
            )),
        )
    } else if count >= NOTE_AT {
        (
            Action::Note,
            Some(format!(
                "Note: this is call {count} in a row to {} with the same arguments. Repeating it \
                 won't change the outcome; change your approach or answer with what you have.",
                call.name
            )),
        )
    } else {
        (Action::Run, None)
    };
    Verdict {
        streak,
        action,
        message,
    }
}

/// What the user is told when every call of a round was refused by the guard.
pub fn stop_reply(name: &str) -> String {
    format!(
        "I stopped: I kept trying the same step ({name}) and it wasn't getting anywhere. \
         Send a new message to continue."
    )
}

/// The last call of the turn: its signature and its result's.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallRecord {
    pub sig: String,
    pub result_sig: String,
}

/// True when the last call had the exact same signature and result as this one.
pub fn stuck_on_repeat(last: Option<&CallRecord>, sig: &str, result_sig: &str) -> bool {
    last.is_some_and(|l| l.sig == sig && l.result_sig == result_sig)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(sig: &str) -> CallFacts {
        CallFacts {
            name: "web_search".into(),
            sig: sig.into(),
            available: true,
            repeatable: false,
            ran: false,
        }
    }

    fn run(calls: &[CallFacts]) -> Vec<Action> {
        let mut streak = Streak::default();
        calls
            .iter()
            .map(|c| {
                let v = check(&streak, c);
                streak = v.streak;
                v.action
            })
            .collect()
    }

    #[test]
    fn notes_the_third_identical_call_and_blocks_the_sixth() {
        let same = vec![call("a"); 7];
        assert_eq!(
            run(&same),
            vec![
                Action::Run,
                Action::Run,
                Action::Note,
                Action::Note,
                Action::Note,
                Action::Block,
                Action::Block
            ]
        );
        let v = check(
            &Streak {
                key: "a".into(),
                count: 2,
            },
            &call("a"),
        );
        assert!(v
            .message
            .is_some_and(|m| m.contains("call 3 in a row to web_search")));
    }

    #[test]
    fn a_different_call_resets_the_count() {
        let calls = [call("a"), call("a"), call("b"), call("a"), call("a")];
        assert!(run(&calls).iter().all(|a| *a == Action::Run));
    }

    #[test]
    fn a_missing_tool_counts_by_name_whatever_its_arguments() {
        let missing = |sig: &str| CallFacts {
            name: "send_fax".into(),
            sig: sig.into(),
            available: false,
            repeatable: false,
            ran: false,
        };
        let calls = [missing("1"), missing("2"), missing("3")];
        assert_eq!(run(&calls), vec![Action::Run, Action::Run, Action::Note]);
    }

    #[test]
    fn steps_that_repeat_on_purpose_are_left_alone() {
        let skip = CallFacts {
            repeatable: true,
            ..call("skip")
        };
        let calls = vec![skip; 10];
        assert!(run(&calls).iter().all(|a| *a == Action::Run));
        // And they don't break a streak either.
        let mixed = [
            call("a"),
            call("a"),
            CallFacts {
                repeatable: true,
                ..call("skip")
            },
            call("a"),
        ];
        assert_eq!(run(&mixed).last(), Some(&Action::Note));
    }

    #[test]
    fn a_read_that_already_ran_is_noted_not_refused() {
        let prev = Streak {
            key: "a".into(),
            count: 5,
        };
        let v = check(
            &prev,
            &CallFacts {
                ran: true,
                ..call("a")
            },
        );
        assert_eq!(v.action, Action::Note);
        assert_eq!(v.streak.count, 6);
    }

    #[test]
    fn stuck_means_same_call_and_same_result_back_to_back() {
        let last = CallRecord {
            sig: "a".into(),
            result_sig: "false:nope".into(),
        };
        assert!(stuck_on_repeat(Some(&last), "a", "false:nope"));
        assert!(!stuck_on_repeat(Some(&last), "a", "true:ok"));
        assert!(!stuck_on_repeat(None, "a", "false:nope"));
    }
}
