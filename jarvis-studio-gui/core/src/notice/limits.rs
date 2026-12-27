//! How often, when, and when to stop. A true notice that may not ring waits on the home
//! card, so nothing is lost by being quiet.

use super::reasons::{
    all, classes, day_of, early_class, revise_part, time_of, with_calendar, Class, ALARM_LOOK,
    EVENING, LAST_DAY_LOOK, MORNING, NO_ALARM_LOOK, RING_FROM, TOO_CLOSE,
};
use super::{About, Act, Event, Facts, History, Kind, Notice, Says, Told, Yes, DAY, KINDS};
use crate::schedule::agenda::Agenda;
use crate::schedule::mission::{date_of, day_number};
use crate::study::revise::{agenda_with_blocks, evening_days, topic_key, Block};
use crate::study::week::{minutes, source};
use serde::Serialize;
use serde_json::Value;

/// The user's choice (2026-12-26).
const PER_DAY: usize = 2;
/// Between two notifications, and around the evening question.
const APART: i64 = 30;
/// JARVIS was on screen when something could have rung: looked at again this soon.
const AFTER_FRONT: i64 = 5;
/// "Not needed" this many times in a row: the home card only. Twice that: off.
const NOS: usize = 2;
/// History is kept this long, for the counts.
const KEEP: i64 = 60 * DAY;
/// While an alarm warning is up it is checked again this often, until then in the evening: a
/// calendar changes without telling.
const CHECK_TO: i64 = 23 * 60 + 30;
/// An agenda row without an end is taken to last this long.
const ROW_MIN: i64 = 60;

#[derive(Debug, PartialEq, Serialize)]
pub struct Look {
    /// To post now.
    pub ring: Option<Notice>,
    /// What the home shows.
    pub card: Vec<Notice>,
    /// Kinds that just went off because the user kept saying no: said once.
    pub quieted: Vec<Kind>,
    /// Notifications that are up and say something else now. No sound.
    pub update: Vec<Notice>,
    /// Keys of notifications to take down.
    pub down: Vec<String>,
    /// When to look again.
    pub next: i64,
    pub history: History,
}

fn name(kind: Kind) -> &'static str {
    match kind {
        Kind::Alarm => "alarm",
        Kind::Revise => "revise",
        Kind::Overlap => "overlap",
        Kind::Timetable => "timetable",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Rings,
    Card,
    Off,
}

/// How much of a kind the user still wants, from what they last said to it.
fn level(h: &History, kind: Kind) -> Level {
    let since = h.since.get(name(kind)).copied().unwrap_or(i64::MIN);
    let nos = h
        .told
        .iter()
        .rev()
        .filter(|t| t.kind == kind && t.at > since)
        .filter(|t| matches!(t.end.as_str(), "yes" | "opened" | "no"))
        .take_while(|t| t.end == "no")
        .count();
    if nos >= 2 * NOS {
        Level::Off
    } else if nos >= NOS {
        Level::Card
    } else {
        Level::Rings
    }
}

/// Said before: it rang, or it was seen or answered on the card.
fn told(h: &History, part: &str) -> bool {
    h.told.iter().any(|t| t.parts.iter().any(|p| p == part))
}

fn answered(h: &History, part: &str) -> bool {
    h.told
        .iter()
        .any(|t| matches!(t.end.as_str(), "yes" | "no") && t.parts.iter().any(|p| p == part))
}

/// The facts without the topics the user already answered a notice about before that test:
/// a new weak topic doesn't bring one they said no to back.
fn heeding(f: &Facts, h: &History) -> Facts {
    let mut f = f.clone();
    let today = date_of(day_of(f.now));
    let Some(test) = f
        .days
        .iter()
        .find(|d| d.date > today && d.classes.iter().any(|c| c.kind == "test"))
        .map(|d| d.date.clone())
    else {
        return f;
    };
    f.answers
        .retain(|a| !answered(h, &revise_part(&test, &a.topic)));
    f
}

/// What is true at `now`, in the words it is said in.
fn truth(f: &Facts, h: &History, now: i64) -> Vec<Notice> {
    all(f, now)
        .into_iter()
        .map(|mut n| {
            if h.told.iter().any(|t| t.key == n.key && t.end == "taken") {
                n.text = format!("A time you said yes to was taken. {}", n.text);
            }
            n
        })
        .collect()
}

/// What is true and still wanted at `now`.
fn wanted(f: &Facts, h: &History, now: i64) -> Vec<Notice> {
    truth(f, h, now)
        .into_iter()
        .filter(|n| level(h, n.kind) != Level::Off)
        .filter(|n| n.parts.iter().any(|p| !answered(h, p)))
        .collect()
}

/// Which of them may ring at `now`, whoever is looking at the screen.
fn may_ring<'a>(
    f: &Facts,
    h: &History,
    classes: &[Class],
    wanted: &'a [Notice],
    now: i64,
) -> Option<&'a Notice> {
    if classes.iter().any(|c| c.start <= now && now < c.end) {
        return None;
    }
    let rang = || h.told.iter().filter(|t| t.rang);
    let asked = f.asked.is_some_and(|t| (now - t).abs() < APART);
    if asked || rang().any(|t| (now - t.at).abs() < APART) || near_evening_question(f, now) {
        return None;
    }
    let today: Vec<&Told> = rang().filter(|t| day_of(t.at) == day_of(now)).collect();
    // One of the day's two is held for tomorrow's alarm until it is settled. A warning about
    // an alarm that is gone or changed since doesn't settle it.
    let warned = wanted
        .iter()
        .any(|n| n.kind == Kind::Alarm && n.parts.iter().all(|p| told(h, p)));
    let fine = early_class(classes, now).is_none_or(|c| {
        f.alarm
            .is_some_and(|a| day_of(a) == day_of(c.start) && a <= c.start - TOO_CLOSE)
            && !wanted.iter().any(|n| n.kind == Kind::Alarm)
    });
    let rings = !f.off.contains(&Kind::Alarm) && level(h, Kind::Alarm) == Level::Rings;
    let held = usize::from(rings && !warned && !fine);
    wanted.iter().find(|n| {
        let left = PER_DAY - if n.kind == Kind::Alarm { 0 } else { held };
        today.len() < left
            && level(h, n.kind) == Level::Rings
            && (n.from..n.to).contains(&time_of(now))
            && n.parts.iter().any(|p| !told(h, p))
    })
}

/// Close to the evening question, on a day that has one.
fn near_evening_question(f: &Facts, now: i64) -> bool {
    f.ask_at.is_some_and(|ask| {
        (time_of(now) - ask).abs() < APART && {
            let today = date_of(day_of(now));
            evening_days(&f.agenda, &today)
                .first()
                .is_some_and(|d| d.date == today)
        }
    })
}

pub fn look(facts: &Facts, history: History) -> Look {
    let now = facts.now;
    let mut f = facts.clone();
    for y in &facts.yes {
        if let Act::Revise { blocks } = &y.act {
            f.agenda = agenda_with_blocks(f.agenda, blocks);
        }
    }
    let mut h = history;
    h.told.retain(|t| t.at >= now - KEEP);
    if f.alarm_changed && (time_of(now) >= EVENING || time_of(now) < MORNING) {
        h.changed = f.alarm;
    }
    f.alarm_changed = f.alarm.is_some() && h.changed == f.alarm;
    let f = heeding(&f, &h);
    let (mut down, mut update) = (Vec::new(), Vec::new());
    let truth = truth(&f, &h, now);
    let late = truth.iter().any(|n| n.kind == Kind::Alarm);
    for t in h.told.iter_mut().filter(|t| t.rang && t.end.is_empty()) {
        let still = truth
            .iter()
            .find(|n| n.key == t.key && n.parts.iter().any(|p| t.parts.contains(p)));
        if t.until <= now {
            t.end = "expired".to_owned();
        } else if let Some(n) = still {
            let says = Some(says(n));
            // A restart takes notifications away without a word.
            if t.says != says || f.restarted {
                t.says = says;
                t.until = n.until;
                update.push(n.clone());
            }
            continue;
        } else {
            t.end = if set(&f, late, t) { "yes" } else { "gone" }.to_owned();
        }
        down.push(t.key.clone());
    }

    // Swiped away, and the alarm set by hand after it: that wasn't ignored.
    for t in h.told.iter_mut().filter(|t| t.end == "swiped") {
        if starts(&t.key).is_some_and(|start| start > now) && set(&f, late, t) {
            t.end = "yes".to_owned();
        }
    }

    let classes = classes(&f);
    let card = wanted(&f, &h, now);
    let ring = may_ring(&f, &h, &classes, &card, now)
        .filter(|_| f.can_ring)
        .cloned();
    if let Some(n) = &ring {
        // An older one under the same key is replaced on screen.
        for t in h.told.iter_mut() {
            if t.key == n.key && t.end.is_empty() {
                t.end = "gone".to_owned();
            }
        }
        h.told.push(Told {
            key: n.key.clone(),
            kind: n.kind,
            parts: n.parts.clone(),
            at: now,
            until: n.until,
            rang: true,
            end: String::new(),
            says: Some(says(n)),
        });
        update.retain(|u| u.key != n.key);
    }
    let next = next_look(&f, &h, &classes, now);
    Look {
        ring,
        card,
        quieted: KINDS
            .into_iter()
            .filter(|k| level(&h, *k) == Level::Off && !f.off.contains(k))
            .collect(),
        update,
        down,
        next,
        history: h,
    }
}

/// An alarm that is early enough now is what the warning was for.
fn set(f: &Facts, late: bool, t: &Told) -> bool {
    t.kind == Kind::Alarm
        && !late
        && !f.off.contains(&t.kind)
        && starts(&t.key).is_some_and(|start| {
            f.alarm
                .is_some_and(|a| a < start && day_of(a) == day_of(start))
        })
}

fn says(n: &Notice) -> Says {
    Says {
        title: n.title.clone(),
        text: n.text.clone(),
        act: n.act.clone(),
    }
}

/// When the class or event an alarm warning is about starts: its key says so.
fn starts(key: &str) -> Option<i64> {
    key.split('|').nth(1)?.parse().ok()
}

/// The first moment something would ring as things stand, or the next evening look: the
/// calendar can change without JARVIS being told.
fn next_look(f: &Facts, h: &History, classes: &[Class], now: i64) -> i64 {
    let today = day_of(now) * DAY;
    let evening = if time_of(now) < ALARM_LOOK {
        today + ALARM_LOOK
    } else {
        today + DAY + ALARM_LOOK
    };
    let hours = [RING_FROM, EVENING, LAST_DAY_LOOK, NO_ALARM_LOOK];
    let mut at: Vec<i64> = [today, today + DAY]
        .into_iter()
        .flat_map(|d| {
            hours
                .into_iter()
                .chain(f.ask_at.map(|ask| ask + APART))
                .map(move |m| d + m)
        })
        .chain(classes.iter().map(|c| c.end))
        .chain(h.told.iter().filter(|t| t.rang).map(|t| t.at + APART))
        .chain(f.asked.map(|t| t + APART))
        .chain([now + if f.in_front { AFTER_FRONT } else { APART }])
        .filter(|t| *t > now && *t < evening)
        .collect();
    at.sort_unstable();
    at.dedup();
    let next = at
        .into_iter()
        .find(|t| may_ring(f, h, classes, &wanted(f, h, *t), *t).is_some())
        .unwrap_or(evening);
    let up = |kind: Option<Kind>| {
        h.told
            .iter()
            .any(|t| t.rang && t.end.is_empty() && kind.is_none_or(|k| k == t.kind))
    };
    // One that is up says "tomorrow", which midnight changes.
    let midnight = Some(today + DAY).filter(|_| up(None));
    let check = Some(now + APART)
        .filter(|_| up(Some(Kind::Alarm)) && (RING_FROM..CHECK_TO).contains(&time_of(now)));
    [Some(next), midnight, check]
        .into_iter()
        .flatten()
        .min()
        .unwrap_or(next)
}

#[cfg(test)]
pub(super) fn would_ring(f: &Facts, h: &History, now: i64) -> Option<Notice> {
    may_ring(f, h, &classes(f), &wanted(f, h, now), now).cloned()
}

/// What became of a notice: `yes`, `opened`, `no`, `swiped`, `seen`, `taken`, or `failed`
/// when Android didn't take it, which is as if it was never said.
pub fn heard(mut h: History, about: About, what: &str, now: i64) -> History {
    let up = h
        .told
        .iter()
        .rposition(|t| t.key == about.key && t.end.is_empty());
    match (what, up) {
        ("failed", Some(i)) => {
            h.told.remove(i);
        }
        ("yes" | "opened" | "no" | "swiped", Some(i)) => {
            // Behind the ones answered before it: "in a row" is the order of the answers.
            let mut t = h.told.remove(i);
            what.clone_into(&mut t.end);
            h.told.push(t);
        }
        // Its hour was gone by the time JARVIS opened: not done after all, so it's offered again.
        ("taken", _) => {
            let said = |t: &&mut Told| {
                t.key == about.key
                    && t.end == "yes"
                    && t.parts.iter().any(|p| about.parts.contains(p))
            };
            if let Some(t) = h.told.iter_mut().rev().find(said) {
                what.clone_into(&mut t.end);
            }
        }
        ("yes" | "opened" | "no", None) => h.told.push(card_row(about, what, now)),
        // The alarm is worth its notification even after a look at the card.
        ("seen", None) if about.kind != Kind::Alarm && about.parts.iter().any(|p| !told(&h, p)) => {
            h.told.push(card_row(about, what, now));
        }
        _ => {}
    }
    h
}

fn card_row(about: About, what: &str, now: i64) -> Told {
    Told {
        key: about.key,
        kind: about.kind,
        parts: about.parts,
        at: now,
        until: 0,
        rang: false,
        end: what.to_owned(),
        says: None,
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Count {
    pub kind: Kind,
    pub level: Level,
    /// Notifications of the last 60 days, and what became of them.
    pub shown: usize,
    pub acted: usize,
    pub no: usize,
    pub ignored: usize,
}

pub fn counts(h: &History) -> Vec<Count> {
    KINDS
        .into_iter()
        .map(|kind| {
            let ended = |ends: &[&str]| {
                h.told
                    .iter()
                    .filter(|t| t.kind == kind && t.rang && ends.contains(&t.end.as_str()))
                    .count()
            };
            Count {
                kind,
                level: level(h, kind),
                shown: h.told.iter().filter(|t| t.kind == kind && t.rang).count(),
                acted: ended(&["yes", "opened"]),
                no: ended(&["no"]),
                ignored: ended(&["swiped", "expired"]),
            }
        })
        .collect()
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Applied {
    pub agenda: Agenda,
    /// Blocks that are in the agenda now.
    pub done: Vec<Block>,
    /// Blocks whose hour was gone by the time JARVIS opened.
    pub gone: Vec<Block>,
}

/// The agenda with what the user said yes to, checked again: the phone kept the yes while
/// JARVIS was closed, and the agenda and the calendar may have changed since.
pub fn apply(yes: &[Yes], mut agenda: Agenda, calendar: &[Event], now: i64) -> Applied {
    let (mut done, mut gone) = (Vec::new(), Vec::new());
    for y in yes {
        let Act::Revise { blocks } = &y.act else {
            continue;
        };
        for b in blocks {
            if fits(&with_calendar(&agenda, calendar), b, now) {
                agenda = agenda_with_blocks(agenda, std::slice::from_ref(b));
                done.push(b.clone());
            } else {
                gone.push(b.clone());
            }
        }
    }
    Applied { agenda, done, gone }
}

fn fits(agenda: &Agenda, b: &Block, now: i64) -> bool {
    let (Some(day), Some(from), Some(to)) =
        (day_number(&b.date), minutes(&b.start), minutes(&b.end))
    else {
        return false;
    };
    let (from, to) = (i64::from(from), i64::from(to));
    if day * DAY + from <= now {
        return false;
    }
    let text = |v: Option<&Value>| v.and_then(Value::as_str).map(str::to_owned);
    !agenda
        .values()
        .flatten()
        .filter(|it| it.date.as_deref() == Some(b.date.as_str()))
        .any(|it| {
            // The same block again is the same yes.
            let same = source(it) == Some("revision")
                && it.time == b.start
                && text(it.extra.get("topic"))
                    .is_some_and(|t| topic_key(&t) == topic_key(&b.topic));
            let Some(start) = minutes(&it.time).map(i64::from) else {
                return false;
            };
            let end = text(it.extra.get("end"))
                .and_then(|e| minutes(&e))
                .map_or(start + ROW_MIN, i64::from);
            !same && from < end && to > start
        })
}
