//! The evening's question about each topic, and the revision that follows from the answers.
//! Kotlin (`StudyEvening.kt`) asks `study.evening` over JNI with JARVIS closed; everything
//! else is asked by the app.
//!
//! The numbers marked GUESS were picked for a first version, not measured.

use super::sheet::{hhmm, Day};
use super::week::{date_words, days_until, minutes, put, source, Now, FROM_SHEET};
use crate::bridge::{run, CoreError};
use crate::schedule::agenda::{Agenda, ScheduleItem};
use crate::schedule::mission::{date_of, day_number};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// What an agenda row made here says it is from.
const FROM_REVISION: &str = "revision";

/// GUESS: minutes for a topic that was lost, and for a shaky one.
const LOST_MIN: u32 = 60;
const SHAKY_MIN: u32 = 40;
/// GUESS: revision fits between these hours, and this long after the day's last class.
const DAY_FROM: u32 = 10 * 60;
const DAY_TO: u32 = 21 * 60;
const REST_MIN: u32 = 120;
/// GUESS: two a day is what gets done.
const PER_DAY: usize = 2;
const MAX_BLOCKS: usize = 6;
/// Suggestions reach this far, or to the next test when that is sooner.
const AHEAD_DAYS: i64 = 7;
/// An agenda row without an end is taken to last this long.
const ROW_MIN: u32 = 60;
/// A day is still asked about on the page for this long after it.
const CATCH_UP_DAYS: i64 = 7;
const MAX_ANSWERS: usize = 400;

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    let a = args.clone();
    Some(match name {
        "evening" => run(a, |(facts,): (Evening,)| evening(&facts)),
        "evening_days" => run(a, |(agenda, today): (Agenda, String)| {
            evening_days(&agenda, &today)
        }),
        "keep_answers" => run(a, |(old, new): (Vec<Answer>, Vec<Answer>)| {
            keep_answers(old, new)
        }),
        "unanswered" => run(a, |(days, answers, now): (Vec<Day>, Vec<Answer>, Now)| {
            unanswered(&days, &answers, &now)
        }),
        "weak" => run(a, |(answers,): (Vec<Answer>,)| weak(&answers)),
        "suggest" => run(
            a,
            |(days, answers, agenda, now): (Vec<Day>, Vec<Answer>, Agenda, Now)| {
                suggest(&days, &answers, &agenda, &now)
            },
        ),
        "agenda_with_blocks" => run(a, |(agenda, blocks): (Agenda, Vec<Block>)| {
            agenda_with_blocks(agenda, &blocks)
        }),
        _ => return None,
    })
}

/// The same topic, however the sheet spaced or capitalised it.
pub(crate) fn topic_key(topic: &str) -> String {
    topic
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

fn id_of(date: &str, topic: &str) -> String {
    format!("{date}|{}", topic_key(topic))
}

/// How a topic went on a day: `good`, `shaky`, `lost`, or `off` (it didn't happen).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Answer {
    pub id: String,
    pub topic: String,
    pub date: String,
    pub answer: String,
    /// Epoch ms.
    #[serde(default)]
    pub at: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Topic {
    pub id: String,
    pub topic: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AskDay {
    pub date: String,
    pub topics: Vec<Topic>,
}

/// What the phone may ask on the coming evenings: the lectures and revision still on the
/// agenda, so one the user took off isn't asked about.
pub fn evening_days(agenda: &Agenda, today: &str) -> Vec<AskDay> {
    let mut rows: Vec<(&str, &str, &str)> = agenda
        .values()
        .flatten()
        .filter_map(|it| {
            let date = it.date.as_deref().filter(|d| *d >= today)?;
            Some((date, it.time.as_str(), topic_of(it)?))
        })
        .collect();
    rows.sort_unstable();
    let mut out: Vec<AskDay> = Vec::new();
    for (date, _, topic) in rows {
        if out.last().is_none_or(|d| d.date != date) {
            out.push(AskDay {
                date: date.to_owned(),
                topics: Vec::new(),
            });
        }
        let id = id_of(date, topic);
        if let Some(day) = out.last_mut() {
            if !day.topics.iter().any(|t| t.id == id) {
                day.topics.push(Topic {
                    id,
                    topic: topic.to_owned(),
                });
            }
        }
    }
    out
}

/// The topic of a lecture or a revision row.
fn topic_of(it: &ScheduleItem) -> Option<&str> {
    let text = |key: &str| it.extra.get(key).and_then(Value::as_str);
    match source(it)? {
        FROM_SHEET if text("kind") == Some("lecture") && is_topic(&it.task) => Some(&it.task),
        FROM_REVISION => text("topic"),
        _ => None,
    }
}

/// Newest answer per question, oldest first.
pub fn keep_answers(old: Vec<Answer>, new: Vec<Answer>) -> Vec<Answer> {
    let mut out: Vec<Answer> = Vec::new();
    for a in old.into_iter().chain(new) {
        if !matches!(a.answer.as_str(), "good" | "shaky" | "lost" | "off") {
            continue;
        }
        match out.iter_mut().find(|o| o.id == a.id) {
            Some(o) if o.at <= a.at => *o = a,
            Some(_) => {}
            None => out.push(a),
        }
    }
    out.sort_by(|a, b| a.date.cmp(&b.date).then(a.at.total_cmp(&b.at)));
    let extra = out.len().saturating_sub(MAX_ANSWERS);
    out.split_off(extra)
}

/// Topics whose latest answer was shaky or lost: lost first, then the oldest.
pub fn weak(answers: &[Answer]) -> Vec<Answer> {
    let mut latest: Vec<&Answer> = Vec::new();
    for a in answers.iter().filter(|a| a.answer != "off") {
        let key = topic_key(&a.topic);
        match latest.iter_mut().find(|l| topic_key(&l.topic) == key) {
            Some(l) if (l.date.as_str(), l.at) <= (a.date.as_str(), a.at) => *l = a,
            Some(_) => {}
            None => latest.push(a),
        }
    }
    let mut out: Vec<Answer> = latest
        .into_iter()
        .filter(|a| a.answer != "good")
        .cloned()
        .collect();
    out.sort_by(|a, b| {
        (a.answer != "lost", &a.date, &a.topic).cmp(&(b.answer != "lost", &b.date, &b.topic))
    });
    out
}

/// Going through a test is not a topic to have understood.
fn is_topic(topic: &str) -> bool {
    !topic.to_lowercase().contains("discussion")
}

/// Topics taught in the last days that nothing was said about since, newest first. One taught
/// twice is asked about once, for its last lecture.
pub fn unanswered(days: &[Day], answers: &[Answer], now: &Now) -> Vec<Answer> {
    let mut out: Vec<Answer> = Vec::new();
    for d in days.iter().rev() {
        let ago = -days_until(&now.today, &d.date);
        if !(0..=CATCH_UP_DAYS).contains(&ago) {
            continue;
        }
        let lectures = d.classes.iter().filter(|c| c.kind == "lecture");
        for c in lectures.filter(|c| is_topic(&c.topic)) {
            let id = id_of(&d.date, &c.topic);
            let over = ago > 0 || minutes(&c.end).is_some_and(|m| m <= now.minutes);
            let key = topic_key(&c.topic);
            let known = |a: &Answer| a.date >= d.date && topic_key(&a.topic) == key;
            if over && !answers.iter().any(known) && !out.iter().any(known) {
                out.push(Answer {
                    id,
                    topic: c.topic.clone(),
                    date: d.date.clone(),
                    answer: String::new(),
                    at: 0.0,
                });
            }
        }
    }
    out
}

// ── The evening ─────────────────────────────────────────────────────────────

/// What the phone knows when its evening alarm rings, or when it looks for the next one.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evening {
    pub today: String,
    /// Minutes since midnight, now and when it is to ask.
    pub minutes: u32,
    pub ask_at: u32,
    #[serde(default)]
    pub days: Vec<AskDay>,
    /// Ids asked or answered already.
    #[serde(default)]
    pub done: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Question {
    pub id: String,
    pub date: String,
    pub topic: String,
    pub title: String,
    pub text: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct EveningPlan {
    /// To ask now, one notification each.
    pub ask: Vec<Question>,
    /// The next date with something to ask, at the same time of day.
    pub next: Option<String>,
}

/// Today's topics once it is time, and the next evening that has any. A phone that was off
/// asks later the same evening, never the next day (the page catches those up).
pub fn evening(f: &Evening) -> EveningPlan {
    let left = |d: &AskDay| -> Vec<Question> {
        d.topics
            .iter()
            .filter(|t| !f.done.contains(&t.id))
            .map(|t| Question {
                id: t.id.clone(),
                date: d.date.clone(),
                topic: t.topic.clone(),
                title: t.topic.clone(),
                text: "How did it go?".to_owned(),
            })
            .collect()
    };
    let due = f.minutes >= f.ask_at;
    EveningPlan {
        ask: f
            .days
            .iter()
            .filter(|d| due && d.date == f.today)
            .flat_map(left)
            .collect(),
        next: f
            .days
            .iter()
            .filter(|d| d.date > f.today || (!due && d.date == f.today))
            .filter(|d| !left(d).is_empty())
            .map(|d| d.date.clone())
            .min(),
    }
}

// ── Revision ────────────────────────────────────────────────────────────────

/// Time to revise a topic.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Block {
    pub date: String,
    pub start: String,
    pub end: String,
    pub topic: String,
    #[serde(default)]
    pub why: String,
}

/// Revision for what is weak, in free time from now to the next test or a week ahead. A
/// lost topic gets a second block before a test. A topic with revision still to come on
/// the agenda gets none.
pub fn suggest(days: &[Day], answers: &[Answer], agenda: &Agenda, now: &Now) -> Vec<Block> {
    let Some(today) = day_number(&now.today) else {
        return Vec::new();
    };
    let test = days
        .iter()
        .filter(|d| d.date > now.today && d.classes.iter().any(|c| c.kind == "test"))
        .map(|d| days_until(&now.today, &d.date))
        .find(|n| *n <= AHEAD_DAYS);
    // The day of a test is for the test.
    let last = test.map_or(AHEAD_DAYS, |n| n - 1);

    let rows: Vec<&ScheduleItem> = agenda.values().flatten().collect();
    let coming = |key: &str| {
        rows.iter().any(|it| {
            source(it) == Some(FROM_REVISION)
                && it.date.as_deref() >= Some(now.today.as_str())
                && topic_of(it).is_some_and(|t| topic_key(t) == key)
        })
    };
    let needs: Vec<Answer> = weak(answers)
        .into_iter()
        .filter(|a| !coming(&topic_key(&a.topic)))
        .collect();
    let again: Vec<&Answer> = needs
        .iter()
        .filter(|a| test.is_some() && a.answer == "lost")
        .collect();

    let mut out: Vec<Block> = Vec::new();
    for a in needs.iter().chain(again) {
        if out.len() >= MAX_BLOCKS {
            break;
        }
        let long = if a.answer == "lost" {
            LOST_MIN
        } else {
            SHAKY_MIN
        };
        let slot = (0..=last).find_map(|n| {
            let date = date_of(today + n);
            let mine: Vec<&Block> = out.iter().filter(|b| b.date == date).collect();
            let revised = rows
                .iter()
                .filter(|it| {
                    source(it) == Some(FROM_REVISION) && it.date.as_deref() == Some(date.as_str())
                })
                .count();
            // The second time on another day.
            if mine.len() + revised >= PER_DAY || mine.iter().any(|b| b.topic == a.topic) {
                return None;
            }
            let from = if n == 0 { now.minutes + 30 } else { 0 };
            free(days, &rows, &mine, &date, from, long).map(|start| (date, start))
        });
        if let Some((date, start)) = slot {
            let word = if a.answer == "lost" { "Lost" } else { "Shaky" };
            out.push(Block {
                date,
                start: hhmm(start),
                end: hhmm(start + long),
                topic: a.topic.clone(),
                why: format!("You said “{word}” on {}", date_words(&a.date)),
            });
        }
    }
    out.sort_by(|a, b| (&a.date, &a.start).cmp(&(&b.date, &b.start)));
    out
}

/// The first `long` free minutes of a day, on the quarter hour.
fn free(
    days: &[Day],
    rows: &[&ScheduleItem],
    mine: &[&Block],
    date: &str,
    from: u32,
    long: u32,
) -> Option<u32> {
    let class = days
        .iter()
        .filter(|d| d.date == date)
        .flat_map(|d| &d.classes);
    let after_class = class
        .filter_map(|c| minutes(&c.end))
        .max()
        .map_or(0, |end| end + REST_MIN);
    let mut busy: Vec<(u32, u32)> = rows
        .iter()
        .filter(|it| it.is_for(date))
        .filter_map(|it| {
            let start = minutes(&it.time)?;
            let end = it
                .extra
                .get("end")
                .and_then(Value::as_str)
                .and_then(minutes);
            Some((start, end.unwrap_or(start + ROW_MIN)))
        })
        .chain(
            mine.iter()
                .filter_map(|b| Some((minutes(&b.start)?, minutes(&b.end)? + 30))),
        )
        .collect();
    busy.sort_unstable();
    let quarter = |m: u32| m.div_ceil(15) * 15;
    let mut at = quarter(from.max(DAY_FROM).max(after_class));
    for (start, end) in busy {
        if at + long > start && end > at {
            at = quarter(end);
        }
    }
    (at + long <= DAY_TO).then_some(at)
}

/// The agenda with the blocks the user said yes to. One that is there already isn't added
/// twice.
pub fn agenda_with_blocks(mut agenda: Agenda, blocks: &[Block]) -> Agenda {
    for b in blocks {
        let there = agenda.values().flatten().any(|it| {
            source(it) == Some(FROM_REVISION)
                && it.date.as_deref() == Some(&b.date)
                && it.time == b.start
                && topic_of(it).is_some_and(|t| topic_key(t) == topic_key(&b.topic))
        });
        if there || minutes(&b.start).is_none() || minutes(&b.end).is_none() {
            continue;
        }
        let mut extra = Map::new();
        extra.insert(
            "duration".into(),
            format!("Revision, until {}", b.end).into(),
        );
        extra.insert("end".into(), b.end.clone().into());
        extra.insert("source".into(), FROM_REVISION.into());
        extra.insert("topic".into(), b.topic.clone().into());
        put(
            &mut agenda,
            &b.date,
            &b.start,
            format!("Revise {}", b.topic),
            extra,
        );
    }
    agenda
}
