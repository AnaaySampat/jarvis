//! The `notice` domain (MASTERPLAN idea 8, "JARVIS that notices"): what JARVIS may say
//! before it is asked. Each notice is a fact the phone can check, with one button that
//! fixes it, and nothing changes without that button.
//!
//! `reasons.rs` says what is true now; `limits.rs` decides which of it rings, which only
//! waits on the home card, and when to look again. Kotlin (`Notices.kt`) asks `notice.look`
//! over JNI with JARVIS closed, posts what it is told to and keeps the history it is given.
//!
//! Moments are local minutes since 1970-01-01 00:00 on this phone's clock, so a day is
//! always 1440 of them and a time of day means what the clock on the wall shows. The
//! numbers marked GUESS were picked for a first version, not measured.

pub(crate) mod limits;
pub(crate) mod reasons;

use crate::bridge::{run, unknown, CoreError};
use crate::schedule::agenda::Agenda;
use crate::study::revise::{Answer, Block};
use crate::study::sheet::Day;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub(crate) const DAY: i64 = 24 * 60;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "look" => run(args, |(facts, history): (Facts, History)| {
            limits::look(&facts, history)
        }),
        "heard" => run(
            args,
            |(history, about, what, now): (History, About, String, i64)| {
                limits::heard(history, about, &what, now)
            },
        ),
        "counts" => run(args, |(history,): (History,)| limits::counts(&history)),
        "apply" => run(
            args,
            |(yes, agenda, calendar, now): (Vec<Yes>, Agenda, Vec<Event>, i64)| {
                limits::apply(&yes, agenda, &calendar, now)
            },
        ),
        _ => unknown(name),
    }
}

/// What a notice is about, most urgent first: the order they ring in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// The first class tomorrow is before the first alarm, or there is no alarm.
    Alarm,
    /// A test is near, a topic is weak and no revision is planned.
    Revise,
    /// Something of the user's own starts during a class.
    Overlap,
    /// The timetable ends and there is no next one.
    Timetable,
}

pub const KINDS: [Kind; 4] = [Kind::Alarm, Kind::Revise, Kind::Overlap, Kind::Timetable];

/// Something on the phone's own calendar.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    #[serde(default)]
    pub id: f64,
    #[serde(default)]
    pub title: String,
    pub start: i64,
    #[serde(default)]
    pub end: i64,
    #[serde(default)]
    pub all_day: bool,
    #[serde(default)]
    pub declined: bool,
}

/// What the phone knows when it looks.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub now: i64,
    /// Notifications are on and JARVIS isn't on screen.
    #[serde(default)]
    pub can_ring: bool,
    #[serde(default)]
    pub days: Vec<Day>,
    #[serde(default)]
    pub answers: Vec<Answer>,
    #[serde(default)]
    pub agenda: Agenda,
    /// Buttons pressed that the app hasn't put into the agenda yet.
    #[serde(default)]
    pub yes: Vec<Yes>,
    #[serde(default)]
    pub calendar: Vec<Event>,
    /// The phone's next alarm. Android tells no more than that one.
    #[serde(default)]
    pub alarm: Option<i64>,
    /// This look is because that alarm changed.
    #[serde(default)]
    pub alarm_changed: bool,
    /// JARVIS is on screen, which is why nothing may ring.
    #[serde(default)]
    pub in_front: bool,
    /// The phone was restarted or JARVIS updated: notifications that were up are gone.
    #[serde(default)]
    pub restarted: bool,
    /// When the evening question is asked, minutes since midnight; absent when it's off.
    #[serde(default)]
    pub ask_at: Option<i64>,
    /// When it last really went up: after a restart that can be later than `ask_at`.
    #[serde(default)]
    pub asked: Option<i64>,
    /// How long before the first class the alarm should ring.
    pub lead: i64,
    #[serde(default)]
    pub h24: bool,
    /// Kinds the user switched off.
    #[serde(default)]
    pub off: Vec<Kind>,
}

/// What the button does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "lowercase")]
pub enum Act {
    /// Clock gets one more alarm.
    Alarm { at: i64 },
    /// These go into the agenda.
    Revise { blocks: Vec<Block> },
    /// JARVIS opens on its days.
    Open,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Notice {
    pub key: String,
    pub kind: Kind,
    /// What it says, one by one: a notice rings only for a part that wasn't said before.
    pub parts: Vec<String>,
    pub title: String,
    pub text: String,
    pub button: String,
    /// The facts it stands on, for "Why am I seeing this?".
    pub why: Vec<String>,
    pub act: Act,
    /// Not worth showing from here on.
    pub until: i64,
    /// The hours of the day it may ring in.
    #[serde(skip)]
    pub(crate) from: i64,
    #[serde(skip)]
    pub(crate) to: i64,
}

/// A pressed button, kept by the phone until the app has it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Yes {
    pub key: String,
    #[serde(default)]
    pub title: String,
    pub act: Act,
}

/// Which notice something was heard about.
#[derive(Debug, Clone, Deserialize)]
pub struct About {
    pub key: String,
    pub kind: Kind,
    pub parts: Vec<String>,
}

/// One notice that was shown or answered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Told {
    pub key: String,
    pub kind: Kind,
    pub parts: Vec<String>,
    pub at: i64,
    #[serde(default)]
    pub until: i64,
    /// It was a notification, not only on the home card.
    #[serde(default)]
    pub rang: bool,
    /// How it ended: `yes`, `opened`, `no`, `swiped`, `expired`, `gone` (no longer true),
    /// `seen` (on the home card), `taken` (a yes whose hour was gone by the time JARVIS
    /// opened); empty while it is up.
    #[serde(default)]
    pub end: String,
    /// What it says and does, while it is up: when that changes, so does the notification.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub says: Option<Says>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Says {
    pub title: String,
    pub text: String,
    pub act: Act,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct History {
    #[serde(default)]
    pub told: Vec<Told>,
    /// When the user last switched a kind on: what they said no to before that is over.
    #[serde(default)]
    pub since: BTreeMap<String, i64>,
    /// The alarm the user set this evening. Its warning needn't wait for the evening look,
    /// also when something else has to be kept apart from it first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<i64>,
}

#[cfg(test)]
mod tests;
