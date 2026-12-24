//! The weeks JARVIS has been given: kept day by day, put into the agenda, and asked about.

use super::revise::{topic_key, Answer};
use super::sheet::{Class, Day, Week};
use crate::bridge::{run, CoreError};
use crate::schedule::agenda::{agenda_time_parts, Agenda, ScheduleItem};
use crate::schedule::mission::day_number;
use crate::schedule::{cmp_utf16, DAY_NAMES};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Days kept after they are over: enough for "since the last test".
const KEEP_DAYS: i64 = 120;
/// What an agenda row from here says it is from.
pub(crate) const FROM_SHEET: &str = "timetable";

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    let a = args.clone();
    Some(match name {
        "keep_week" => run(a, |(days, week, today): (Vec<Day>, Week, String)| {
            keep_week(days, week, &today)
        }),
        "agenda_with" => run(a, |(agenda, week, today): (Agenda, Week, String)| {
            agenda_with(agenda, &week, &today)
        }),
        "agenda_without" => run(a, |(agenda, today): (Agenda, String)| {
            agenda_without(agenda, &today, "9999-12-31")
        }),
        "tell" => run(
            a,
            |(days, answers, ask, now): (Vec<Day>, Vec<Answer>, Ask, Now)| {
                tell(&days, &answers, &ask, &now)
            },
        ),
        "next_test" => run(a, |(days, now): (Vec<Day>, Now)| {
            next_test(&days, &now).map(|(date, class)| Upcoming {
                date: date.to_owned(),
                days: days_until(&now.today, date),
                class: class.clone(),
            })
        }),
        _ => return None,
    })
}

/// The local date and minutes since midnight.
#[derive(Debug, Clone, Deserialize)]
pub struct Now {
    pub today: String,
    pub minutes: u32,
}

#[derive(Debug, Serialize)]
struct Upcoming {
    date: String,
    days: i64,
    class: Class,
}

/// The kept days with this week's in place of what was kept for the same dates: a
/// corrected timetable replaces the first one.
pub fn keep_week(days: Vec<Day>, week: Week, today: &str) -> Vec<Day> {
    let oldest = day_number(today).unwrap_or(0) - KEEP_DAYS;
    let mut out: Vec<Day> = days
        .into_iter()
        .filter(|d| d.date < week.from || d.date > week.to)
        .chain(week.days)
        .filter(|d| day_number(&d.date).is_some_and(|n| n >= oldest))
        .collect();
    out.sort_by(|a, b| a.date.cmp(&b.date));
    out.dedup_by(|a, b| a.date == b.date);
    out
}

#[derive(Debug, Serialize)]
pub struct Filled {
    pub data: Agenda,
    pub added: usize,
    pub replaced: usize,
}

/// The agenda with the week's lectures and tests in it, from today on. Rows an earlier
/// sheet put on those dates go; the user's own stay.
pub fn agenda_with(agenda: Agenda, week: &Week, today: &str) -> Filled {
    let from = if today > week.from.as_str() {
        today
    } else {
        &week.from
    };
    let before = count(&agenda);
    let mut data = agenda_without(agenda, from, &week.to);
    let replaced = before - count(&data);
    let mut added = 0;
    for day in week.days.iter().filter(|d| d.date.as_str() >= today) {
        for c in &day.classes {
            let what = if c.kind == "test" { "Test" } else { "Lecture" };
            let mut extra = Map::new();
            extra.insert("duration".into(), format!("{what}, until {}", c.end).into());
            extra.insert("end".into(), c.end.clone().into());
            extra.insert("source".into(), FROM_SHEET.into());
            extra.insert("kind".into(), c.kind.clone().into());
            put(&mut data, &day.date, &c.start, c.topic.clone(), extra);
            added += 1;
        }
    }
    Filled {
        data,
        added,
        replaced,
    }
}

fn count(agenda: &Agenda) -> usize {
    agenda.values().map(Vec::len).sum()
}

/// File a row under its date's weekday, in the order of the day.
pub(crate) fn put(
    agenda: &mut Agenda,
    date: &str,
    time: &str,
    task: String,
    extra: Map<String, Value>,
) {
    let Some(day) = day_number(date).and_then(|n| DAY_NAMES.get(super::sheet::weekday_of(n)))
    else {
        return;
    };
    let items = agenda.entry((*day).to_owned()).or_default();
    items.push(ScheduleItem {
        time: time.to_owned(),
        task,
        date: Some(date.to_owned()),
        calendar_event_id: None,
        extra,
    });
    items.sort_by(|a, b| cmp_utf16(&a.time, &b.time));
}

/// The agenda without the rows a sheet put there for `from` to `to`.
pub fn agenda_without(mut agenda: Agenda, from: &str, to: &str) -> Agenda {
    for items in agenda.values_mut() {
        items.retain(|it| {
            source(it) != Some(FROM_SHEET)
                || !it.date.as_deref().is_some_and(|d| d >= from && d <= to)
        });
    }
    agenda
}

pub(crate) fn source(it: &ScheduleItem) -> Option<&str> {
    it.extra.get("source").and_then(Value::as_str)
}

/// Minutes since midnight of a kept `HH:MM`.
pub(crate) fn minutes(time: &str) -> Option<u32> {
    agenda_time_parts(time).map(|(h, m)| h * 60 + m)
}

pub(crate) fn days_until(today: &str, date: &str) -> i64 {
    match (day_number(today), day_number(date)) {
        (Some(a), Some(b)) => b - a,
        _ => 0,
    }
}

// ── Questions ───────────────────────────────────────────────────────────────

/// What to tell: `day` (with `date`), `next_test`, `topics` (since the last test),
/// `doubts` (with `date`, and `who` to pick some) or `weak`.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Ask {
    pub about: String,
    pub date: String,
    pub who: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Told {
    pub ok: bool,
    pub summary: String,
}

fn told(summary: impl Into<String>) -> Told {
    Told {
        ok: true,
        summary: summary.into(),
    }
}

const NONE_KEPT: &str =
    "I don't have a timetable yet. Share the PDF to JARVIS, or add it in Today ▸ Timetable.";

/// The first test that hasn't started.
fn next_test<'a>(days: &'a [Day], now: &Now) -> Option<(&'a str, &'a Class)> {
    tests(days).find(|(date, c)| {
        *date > now.today.as_str()
            || (*date == now.today && minutes(&c.start).is_some_and(|m| m > now.minutes))
    })
}

fn tests(days: &[Day]) -> impl DoubleEndedIterator<Item = (&str, &Class)> {
    days.iter().flat_map(|d| {
        d.classes
            .iter()
            .filter(|c| c.kind == "test")
            .map(|c| (d.date.as_str(), c))
    })
}

/// Lecture topics after the last test that has started, up to and including today's that
/// are over; each once, in the order they were taught.
pub(crate) fn since_last_test<'a>(days: &'a [Day], now: &Now) -> Vec<(&'a str, &'a str)> {
    let begun = |date: &str, time: &str| {
        date < now.today.as_str()
            || (date == now.today && minutes(time).is_some_and(|m| m <= now.minutes))
    };
    let last = tests(days)
        .filter(|(date, c)| begun(date, &c.start))
        .map(|(date, _)| date)
        .next_back()
        .unwrap_or("");
    let mut out: Vec<(&str, &str)> = Vec::new();
    for d in days.iter().filter(|d| d.date.as_str() > last) {
        for c in d.classes.iter().filter(|c| c.kind == "lecture") {
            let known = |t: &(&str, &str)| topic_key(t.1) == topic_key(&c.topic);
            if begun(&d.date, &c.end) && !out.iter().any(known) {
                out.push((&d.date, &c.topic));
            }
        }
    }
    out
}

pub(crate) fn date_words(date: &str) -> String {
    let Some(n) = day_number(date) else {
        return date.to_owned();
    };
    let name = DAY_NAMES
        .get(super::sheet::weekday_of(n))
        .copied()
        .unwrap_or("");
    let (_, m, d) = crate::schedule::mission::civil_from_days(n);
    let month = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ]
    .get(usize::try_from(m).unwrap_or(1).saturating_sub(1))
    .copied()
    .unwrap_or("");
    let mut chars = name.chars();
    let name: String = chars
        .next()
        .map(|c| c.to_ascii_uppercase())
        .into_iter()
        .chain(chars)
        .collect();
    format!("{name} {d} {month}")
}

fn in_days(n: i64) -> String {
    match n {
        0 => "today".to_owned(),
        1 => "tomorrow".to_owned(),
        n => format!("in {n} days"),
    }
}

fn class_words(c: &Class) -> String {
    let note = if c.note.is_empty() {
        String::new()
    } else {
        format!(" ({})", c.note)
    };
    let test = if c.kind == "test" && !c.topic.to_lowercase().contains("test") {
        "test: "
    } else {
        ""
    };
    format!("{test}{}{note}, {} to {}", c.topic, c.start, c.end)
}

pub fn tell(days: &[Day], answers: &[Answer], ask: &Ask, now: &Now) -> Told {
    let (Some(first), Some(last)) = (days.first(), days.last()) else {
        return Told {
            ok: false,
            summary: NONE_KEPT.to_owned(),
        };
    };
    let day = days.iter().find(|d| d.date == ask.date);
    let unknown = || {
        told(format!(
            "I have no timetable for {}: mine go from {} to {}.",
            date_words(&ask.date),
            date_words(&first.date),
            date_words(&last.date)
        ))
    };
    match ask.about.as_str() {
        "next_test" => {
            let Some((date, c)) = next_test(days, now) else {
                return told(format!(
                    "There's no test left on the timetables I have, which end on {}.",
                    date_words(&last.date)
                ));
            };
            let same_day: Vec<String> = tests(days)
                .filter(|(d, x)| *d == date && x.start >= c.start)
                .map(|(_, x)| class_words(x))
                .collect();
            told(format!(
                "{}, {}: {}.",
                date_words(date),
                in_days(days_until(&now.today, date)),
                same_day.join("; ")
            ))
        }
        "topics" => {
            let topics = since_last_test(days, now);
            if topics.is_empty() {
                return told("No lectures since the last test, on the timetables I have.");
            }
            let names: Vec<&str> = topics.iter().map(|t| t.1).collect();
            told(format!(
                "Taught since the last test, going by the timetables I have: {}. The timetable doesn't say what a test covers.",
                names.join(", ")
            ))
        }
        "weak" => {
            let weak = super::revise::weak(answers);
            if weak.is_empty() {
                return told(if answers.is_empty() {
                    "You haven't told me how any topic went yet."
                } else {
                    "Nothing: you said you got every topic I asked about."
                });
            }
            let words: Vec<String> = weak
                .iter()
                .map(|a| {
                    format!(
                        "{} ({} on {})",
                        a.topic,
                        if a.answer == "lost" { "lost" } else { "shaky" },
                        date_words(&a.date)
                    )
                })
                .collect();
            told(format!("By your own answers: {}.", words.join(", ")))
        }
        "doubts" => {
            let Some(day) = day else {
                return unknown();
            };
            let who = ask.who.trim().to_lowercase();
            let slots: Vec<String> = day
                .doubts
                .iter()
                .filter(|d| d.who.to_lowercase().contains(&who))
                .map(|d| format!("{} {} to {}", d.who, d.start, d.end))
                .collect();
            told(if slots.is_empty() {
                format!(
                    "Nothing for {} under doubts on {}.",
                    if who.is_empty() {
                        "anyone"
                    } else {
                        ask.who.trim()
                    },
                    date_words(&day.date)
                )
            } else {
                format!("Doubts on {}: {}.", date_words(&day.date), slots.join("; "))
            })
        }
        _ => {
            let Some(day) = day else {
                return unknown();
            };
            let classes: Vec<String> = day.classes.iter().map(class_words).collect();
            let off = if day.off.is_empty() {
                "nothing on the timetable"
            } else {
                &day.off
            };
            told(if classes.is_empty() {
                format!("{}: no classes ({off}).", date_words(&day.date))
            } else {
                format!("{}: {}.", date_words(&day.date), classes.join("; "))
            })
        }
    }
}
