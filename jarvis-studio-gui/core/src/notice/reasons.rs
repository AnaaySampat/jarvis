//! What is true now. Each function answers for one kind, from the facts alone; whether the
//! user hears of it is `limits.rs`.

use super::{Act, Event, Facts, Kind, Notice, DAY};
use crate::schedule::agenda::{Agenda, ScheduleItem};
use crate::schedule::mission::{date_of, day_number};
use crate::schedule::DAY_NAMES;
use crate::study::revise::{suggest, topic_key, weak, Block};
use crate::study::sheet::weekday_of;
use crate::study::week::{minutes, source, Now, FROM_SHEET};
use serde_json::{Map, Value};

/// Before 04:00 "the next morning" is today's, and something that early is a late night,
/// not a morning (GUESS).
pub(super) const MORNING: i64 = 4 * 60;
/// GUESS: an alarm that leaves less than this before a class is too late for it. One that
/// leaves more was the user's choice, even when it is under the lead time.
pub(super) const TOO_CLOSE: i64 = 30;
/// Suggested alarms are rounded down to this many minutes (6:15, not 6:17).
const ROUND: i64 = 5;
/// GUESS: a class from here on doesn't need an alarm.
pub(super) const EARLY_BEFORE: i64 = 10 * 60;
/// GUESS: the look at tomorrow's first alarm. When the alarm is changed, from [`EVENING`].
pub(super) const ALARM_LOOK: i64 = 21 * 60;
pub(super) const EVENING: i64 = 18 * 60;
/// GUESS: with no alarm set. Later than the look above, for someone who sets one each night.
pub(super) const NO_ALARM_LOOK: i64 = 22 * 60 + 30;
/// The user's choice (2026-12-26): alarm warnings until 23:00, the rest from 7:00 to 22:00.
const ALARM_TO: i64 = 23 * 60;
pub(super) const RING_FROM: i64 = 7 * 60;
const RING_TO: i64 = 22 * 60;
/// Tests this many days off count as near.
const TEST_DAYS: i64 = 3;
/// More than this many at once is a list, not a notice.
const MAX_BLOCKS: usize = 3;
/// How far ahead two things at once are looked for.
const OVERLAP_DAYS: i64 = 7;
/// GUESS: when the timetable's last day is over in practice.
pub(super) const LAST_DAY_LOOK: i64 = 19 * 60;
/// "I have no timetable" is said for this many days, then it's a holiday.
const NO_TIMETABLE_DAYS: i64 = 3;

/// A lecture or test on the agenda: one the user took off isn't there.
pub(super) struct Class {
    pub start: i64,
    pub end: i64,
    pub topic: String,
}

pub(super) fn day_of(at: i64) -> i64 {
    at.div_euclid(DAY)
}

pub(super) fn time_of(at: i64) -> i64 {
    at.rem_euclid(DAY)
}

/// The `study` domain's now.
fn study_now(now: i64) -> Now {
    Now {
        today: date_of(day_of(now)),
        minutes: u32::try_from(time_of(now)).unwrap_or(0),
    }
}

fn at(date: &str, time: &str) -> Option<i64> {
    Some(day_number(date)? * DAY + i64::from(minutes(time)?))
}

/// When a row with a date and a clock time starts, and when it ends if it says so.
fn span(it: &ScheduleItem) -> Option<(i64, Option<i64>)> {
    let date = it.date.as_deref()?;
    let start = at(date, &it.time)?;
    let end = it.extra.get("end").and_then(Value::as_str);
    let end = end.and_then(|e| at(date, e)).filter(|e| *e > start);
    Some((start, end))
}

pub(super) fn classes(f: &Facts) -> Vec<Class> {
    let mut out: Vec<Class> = f
        .agenda
        .values()
        .flatten()
        .filter(|it| source(it) == Some(FROM_SHEET))
        .filter_map(|it| {
            let (start, end) = span(it)?;
            Some(Class {
                start,
                end: end?,
                topic: it.task.clone(),
            })
        })
        .collect();
    out.sort_by_key(|c| (c.start, c.end));
    out
}

// ── Words ───────────────────────────────────────────────────────────────────

fn clock(at: i64, h24: bool) -> String {
    let (h, m) = (time_of(at) / 60, time_of(at) % 60);
    if h24 {
        return format!("{h}:{m:02}");
    }
    let half = if h < 12 { "AM" } else { "PM" };
    format!("{}:{m:02} {half}", (h + 11) % 12 + 1)
}

/// "today", "tomorrow", or the weekday.
fn day_word(at: i64, now: i64) -> String {
    match day_of(at) - day_of(now) {
        0 => "today".to_owned(),
        1 => "tomorrow".to_owned(),
        _ => {
            let name = DAY_NAMES.get(weekday_of(day_of(at))).copied().unwrap_or("");
            let mut c = name.chars();
            c.next()
                .map(|first| first.to_ascii_uppercase())
                .into_iter()
                .chain(c)
                .collect()
        }
    }
}

/// "on Friday", but "today" and "tomorrow" as they are.
fn on_day(at: i64, now: i64) -> String {
    let word = day_word(at, now);
    if day_of(at) - day_of(now) > 1 {
        format!("on {word}")
    } else {
        word
    }
}

fn list(words: &[String]) -> String {
    match words {
        [] => String::new(),
        [one] => one.clone(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    }
}

// ── The reasons ─────────────────────────────────────────────────────────────

/// Everything true at `now`, most urgent first. `f.agenda` already holds what the user said
/// yes to.
pub(super) fn all(f: &Facts, now: i64) -> Vec<Notice> {
    let classes = classes(f);
    let calendar = own_calendar(f);
    let mut out = Vec::new();
    out.extend(alarm(f, &classes, now));
    out.extend(revise(f, now));
    out.extend(overlaps(f, &classes, &calendar, now));
    out.extend(timetable(f, now));
    out.retain(|n| n.until > now && !f.off.contains(&n.kind));
    out
}

/// The agenda with the hours the calendar takes, for finding free ones. Never written back.
pub(super) fn with_calendar(agenda: &Agenda, calendar: &[Event]) -> Agenda {
    let rows = calendar.iter().filter(|e| timed(e)).flat_map(|e| {
        let end = e.end.max(e.start + 1);
        // A row is within one day.
        (day_of(e.start)..=day_of(end - 1)).map(move |day| {
            let from = e.start.max(day * DAY);
            let to = end.min(day * DAY + DAY - 1);
            let hhmm = |m: i64| format!("{:02}:{:02}", time_of(m) / 60, time_of(m) % 60);
            ScheduleItem {
                time: hhmm(from),
                task: String::new(),
                date: Some(date_of(day)),
                calendar_event_id: None,
                extra: Map::from_iter([("end".to_owned(), Value::from(hhmm(to)))]),
            }
        })
    });
    let mut out = agenda.clone();
    out.entry("calendar".to_owned()).or_default().extend(rows);
    out
}

fn timed(e: &Event) -> bool {
    !e.all_day && !e.declined
}

/// The calendar without what the agenda put there itself.
fn own_calendar(f: &Facts) -> Vec<&Event> {
    let mirrored = |id: f64| {
        f.agenda
            .values()
            .flatten()
            .any(|it| it.calendar_event_id == Some(id))
    };
    f.calendar
        .iter()
        .filter(|e| timed(e) && !mirrored(e.id))
        .collect()
}

/// Midnight at the start of the next morning's day.
pub(super) fn next_morning(now: i64) -> i64 {
    let today = day_of(now) * DAY;
    if time_of(now) < MORNING {
        today
    } else {
        today + DAY
    }
}

/// The first class of the next morning when it is an early one.
pub(super) fn early_class(classes: &[Class], now: i64) -> Option<&Class> {
    let day = next_morning(now);
    classes
        .iter()
        .find(|c| c.start >= day + MORNING && c.start < day + DAY)
        .filter(|c| c.start < day + EARLY_BEFORE)
}

fn alarm(f: &Facts, classes: &[Class], now: i64) -> Option<Notice> {
    let day = next_morning(now);
    let suggest = |start: i64| (start - f.lead).div_euclid(ROUND) * ROUND;
    let set = f.alarm.filter(|a| *a > 0);
    // Only the next alarm is known. One that rings before that morning hides the rest.
    if set.is_some_and(|a| a < day) {
        return None;
    }
    let on_day = set.filter(|a| *a < day + DAY);
    let (start, what, from) = match on_day {
        Some(alarm) => {
            let evening = time_of(now) >= EVENING || time_of(now) < MORNING;
            if !evening {
                return None;
            }
            let late = classes
                .iter()
                .map(|c| (c.start, c.topic.as_str(), c.start - TOO_CLOSE))
                .chain(
                    f.calendar
                        .iter()
                        .filter(|e| timed(e))
                        .map(|e| (e.start, e.title.trim(), e.start - 1)),
                )
                .filter(|(start, _, _)| *start >= day + MORNING && *start < day + DAY)
                .filter(|(_, _, latest)| alarm > *latest)
                .min_by_key(|(start, _, _)| *start)?;
            let from = if f.alarm_changed { EVENING } else { ALARM_LOOK };
            (late.0, late.1, from)
        }
        None => {
            if time_of(now) < NO_ALARM_LOOK && time_of(now) >= MORNING {
                return None;
            }
            let first = early_class(classes, now)?;
            (first.start, first.topic.as_str(), NO_ALARM_LOOK)
        }
    };
    let at = suggest(start);
    let what = if what.is_empty() {
        "Something on your calendar"
    } else {
        what
    };
    let when = clock(start, f.h24);
    let word = day_word(start, now);
    let key = format!("alarm|{start}|{}", on_day.unwrap_or(0));
    let (title, text, alarm_fact) = match on_day {
        Some(a) => (
            format!("Earlier start {word}"),
            format!(
                "{what} starts at {when} {word}, but your first alarm is {}.",
                clock(a, f.h24)
            ),
            format!("Your phone’s next alarm: {}", clock(a, f.h24)),
        ),
        None => (
            format!("No alarm for {word}"),
            format!("{what} starts at {when} {word}, and you have no alarm."),
            "Your phone has no alarm set before it".to_owned(),
        ),
    };
    Some(Notice {
        parts: vec![key.clone()],
        key,
        kind: Kind::Alarm,
        title,
        text,
        button: format!("Add {} alarm", clock(at, f.h24)),
        why: vec![format!("{what}: {when} {word}"), alarm_fact],
        act: Act::Alarm { at },
        until: at,
        from,
        to: ALARM_TO,
    })
}

/// What is said about one topic before one test.
pub(super) fn revise_part(date: &str, topic: &str) -> String {
    format!("revise|{date}|{}", topic_key(topic))
}

fn revise(f: &Facts, now: i64) -> Option<Notice> {
    let today = study_now(now);
    let (date, test) = f
        .days
        .iter()
        .filter(|d| d.date > today.today)
        .find_map(|d| Some((&d.date, d.classes.iter().find(|c| c.kind == "test")?)))?;
    let test_day = day_number(date)? * DAY;
    if day_of(test_day) - day_of(now) > TEST_DAYS {
        return None;
    }
    let blocks: Vec<Block> = suggest(
        &f.days,
        &f.answers,
        &with_calendar(&f.agenda, &f.calendar),
        &today,
    )
    .into_iter()
    .filter(|b| at(&b.date, &b.start).is_some_and(|s| s > now && s < test_day))
    .take(MAX_BLOCKS)
    .collect();
    let until = blocks.iter().filter_map(|b| at(&b.date, &b.start)).min()?;

    let mut topics: Vec<&str> = Vec::new();
    for b in &blocks {
        if !topics.iter().any(|t| topic_key(t) == topic_key(&b.topic)) {
            topics.push(&b.topic);
        }
    }
    let answers = weak(&f.answers);
    let said = |topic: &str| {
        answers
            .iter()
            .find(|a| topic_key(&a.topic) == topic_key(topic))
            .map_or("shaky", |a| a.answer.as_str())
            .to_owned()
    };
    let called: Vec<String> = topics.iter().map(|t| format!("{t} {}", said(t))).collect();
    let times: Vec<String> = blocks
        .iter()
        .filter_map(|b| {
            let (from, to) = (at(&b.date, &b.start)?, at(&b.date, &b.end)?);
            let time = format!(
                "{} {} to {}",
                day_word(from, now),
                clock(from, f.h24),
                clock(to, f.h24)
            );
            Some(if topics.len() > 1 {
                format!("{} {time}", b.topic)
            } else {
                time
            })
        })
        .collect();
    let test_word = on_day(test_day, now);
    Some(Notice {
        key: format!("revise|{date}"),
        kind: Kind::Revise,
        parts: topics.iter().map(|t| revise_part(date, t)).collect(),
        title: format!("Test {test_word}"),
        text: format!(
            "You called {}. You’re free {}.",
            list(&called),
            list(&times)
        ),
        button: if blocks.len() > 1 {
            format!("Put {} in my days", blocks.len())
        } else {
            "Put it in my days".to_owned()
        },
        why: std::iter::once(format!("On your timetable: {} {test_word}", test.topic))
            .chain(blocks.iter().map(|b| format!("{}: {}", b.topic, b.why)))
            .chain(["No revision of it is in your days yet".to_owned()])
            .collect(),
        act: Act::Revise { blocks },
        until,
        from: RING_FROM,
        to: RING_TO,
    })
}

fn overlaps(f: &Facts, classes: &[Class], calendar: &[&Event], now: i64) -> Vec<Notice> {
    let own = f
        .agenda
        .values()
        .flatten()
        .filter(|it| source(it) != Some(FROM_SHEET))
        .filter_map(|it| span(it).map(|(start, end)| (start, end, it.task.trim(), "your days")))
        .chain(calendar.iter().map(|e| {
            let end = Some(e.end).filter(|end| *end > e.start);
            (e.start, end, e.title.trim(), "your calendar")
        }));
    let last = (day_of(now) + OVERLAP_DAYS + 1) * DAY;
    let mut out: Vec<Notice> = own
        .filter(|(start, _, what, _)| *start > now && *start < last && !what.is_empty())
        .filter_map(|(start, end, what, place)| {
            let class = classes.iter().find(|c| match end {
                // Without an end only its start is known to be inside.
                None => start >= c.start && start < c.end,
                // One that covers the whole class is more likely the class itself, or the
                // hours at the centre, than something else.
                Some(end) => start < c.end && end > c.start && !(start <= c.start && end >= c.end),
            })?;
            let (day, time) = (on_day(start, now), clock(start, f.h24));
            let key = format!("overlap|{start}|{}|{}", topic_key(what), class.start);
            Some(Notice {
                parts: vec![key.clone()],
                key,
                kind: Kind::Overlap,
                title: format!("Two things at once {day}"),
                text: if start < class.start {
                    let at = clock(class.start, f.h24);
                    format!("{what} at {time} runs into {} at {at}.", class.topic)
                } else {
                    format!("{what} at {time} is during {}.", class.topic)
                },
                button: "Open JARVIS".to_owned(),
                why: vec![
                    format!("In {place}: {what}, {time} {day}"),
                    format!(
                        "On your timetable: {}, {} to {}",
                        class.topic,
                        clock(class.start, f.h24),
                        clock(class.end, f.h24)
                    ),
                ],
                act: Act::Open,
                until: start,
                from: RING_FROM,
                to: RING_TO,
            })
        })
        .collect();
    out.sort_by(|a, b| (a.until, &a.key).cmp(&(b.until, &b.key)));
    out.dedup_by(|a, b| a.key == b.key);
    out
}

fn timetable(f: &Facts, now: i64) -> Option<Notice> {
    let last = f.days.iter().filter_map(|d| day_number(&d.date)).max()?;
    let gone = day_of(now) - last;
    if !(0..NO_TIMETABLE_DAYS).contains(&gone) || (gone == 0 && time_of(now) < LAST_DAY_LOOK) {
        return None;
    }
    let key = format!("timetable|{last}");
    Some(Notice {
        parts: vec![key.clone()],
        key,
        kind: Kind::Timetable,
        title: if gone == 0 {
            "No timetable after today".to_owned()
        } else {
            "Your timetable is over".to_owned()
        },
        text: "Share the next one to JARVIS when your class sends it.".to_owned(),
        button: "Open JARVIS".to_owned(),
        why: vec![format!(
            "The last day on your timetable: {}",
            crate::study::week::date_words(&date_of(last))
        )],
        act: Act::Open,
        until: (last + NO_TIMETABLE_DAYS) * DAY,
        from: RING_FROM,
        to: RING_TO,
    })
}
