//! The chief of staff's first rule (MASTERPLAN idea 8, first step): something on
//! tomorrow's calendar starts before tomorrow's first alarm, so offer to move the alarm.
//!
//! No model and no I/O. The Kotlin side (`AlarmClash.kt`) reads the phone's next Clock
//! alarm (`AlarmManager.getNextAlarmClock`) and tomorrow's calendar instances, works out
//! tomorrow's local midnights, and asks `schedule.alarm_clash`. It keeps its own copy of
//! this rule for when the core library isn't loadable (`RustCore.kt`), and the two are
//! held to the same cases by `alarm_clash` tests here and `AlarmClashTest.kt`.
//!
//! The numbers marked GUESS were picked for a first version, not measured.

use crate::bridge::{run, CoreError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MINUTE: f64 = 60_000.0;

/// GUESS: how long before the event the suggested alarm rings. The masterplan's example
/// ("mock test at 7:00, alarm at 7:15, move it to 6:15?") is 45 minutes.
pub const LEAD_MIN: f64 = 45.0;

/// GUESS: an event that starts before 04:00 is a late night, not a morning, and an alarm
/// is not what gets you to it.
pub const EARLIEST_MIN: f64 = 4.0 * 60.0;

/// Suggestions are rounded down to this many minutes (6:15, not 6:17).
pub const ROUND_MIN: f64 = 5.0;

#[derive(Deserialize, Clone, Debug)]
pub struct Event {
    #[serde(default)]
    pub title: String,
    /// Epoch ms.
    pub begin: f64,
    #[serde(default, rename = "allDay")]
    pub all_day: bool,
    /// The user declined it (`SELF_ATTENDEE_STATUS`).
    #[serde(default)]
    pub declined: bool,
}

#[derive(Deserialize, Debug)]
pub struct Facts {
    /// Epoch ms.
    pub now: f64,
    /// The phone's next alarm clock, epoch ms; absent, zero or negative for none.
    #[serde(default, rename = "alarmAt")]
    pub alarm_at: f64,
    /// Tomorrow's local midnight and the one after it, epoch ms.
    #[serde(rename = "dayStart")]
    pub day_start: f64,
    #[serde(rename = "dayEnd")]
    pub day_end: f64,
    #[serde(default)]
    pub events: Vec<Event>,
}

#[derive(Serialize, PartialEq, Debug)]
pub struct Clash {
    pub title: String,
    #[serde(rename = "eventAt")]
    pub event_at: f64,
    #[serde(rename = "alarmAt")]
    pub alarm_at: f64,
    #[serde(rename = "suggestAt")]
    pub suggest_at: f64,
    /// Same event, same alarm: the same offer. The caller posts each key once.
    pub key: String,
}

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    match name {
        "alarm_clash" => Some(run(args.clone(), |(facts,): (Facts,)| clash(&facts))),
        _ => None,
    }
}

/// The earliest timed, not-declined event tomorrow (from 04:00) that starts at or before
/// tomorrow's first alarm, and when the alarm should ring instead. `None` when there is no
/// alarm tomorrow (it isn't ours to invent one), nothing clashes, or the better time has
/// already passed.
pub fn clash(f: &Facts) -> Option<Clash> {
    let finite = [f.now, f.alarm_at, f.day_start, f.day_end]
        .iter()
        .all(|n| n.is_finite());
    if !finite || f.alarm_at <= 0.0 || f.day_end <= f.day_start {
        return None;
    }
    if f.alarm_at < f.day_start || f.alarm_at >= f.day_end {
        return None;
    }
    let from = f.day_start + EARLIEST_MIN * MINUTE;
    let first = f
        .events
        .iter()
        .filter(|e| !e.all_day && !e.declined && e.begin.is_finite())
        .filter(|e| e.begin >= from && e.begin < f.day_end && e.begin <= f.alarm_at)
        .min_by(|a, b| a.begin.total_cmp(&b.begin))?;
    let step = ROUND_MIN * MINUTE;
    let suggest_at = ((first.begin - LEAD_MIN * MINUTE) / step).floor() * step;
    if suggest_at <= f.now {
        return None;
    }
    Some(Clash {
        title: first.title.trim().to_owned(),
        event_at: first.begin,
        alarm_at: f.alarm_at,
        suggest_at,
        key: format!("{}|{}", first.begin as i64, f.alarm_at as i64),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // 2026-12-17 00:00 UTC; the tests use UTC as "local".
    const DAY: f64 = 1_797_465_600_000.0;
    const H: f64 = 3_600_000.0;
    const M: f64 = 60_000.0;

    fn ev(title: &str, begin: f64) -> Event {
        Event {
            title: title.into(),
            begin,
            all_day: false,
            declined: false,
        }
    }

    fn facts(alarm_at: f64, events: Vec<Event>) -> Facts {
        Facts {
            now: DAY - 3.0 * H,
            alarm_at,
            day_start: DAY,
            day_end: DAY + 24.0 * H,
            events,
        }
    }

    #[test]
    fn the_masterplan_example() {
        // Mock test at 7:00, alarm at 7:15 → 6:15.
        let c = clash(&facts(
            DAY + 7.25 * H,
            vec![ev(" Mock test ", DAY + 7.0 * H)],
        ))
        .unwrap();
        assert_eq!(c.title, "Mock test");
        assert_eq!(c.event_at, DAY + 7.0 * H);
        assert_eq!(c.suggest_at, DAY + 6.25 * H);
        assert_eq!(
            c.key,
            format!("{}|{}", (DAY + 7.0 * H) as i64, (DAY + 7.25 * H) as i64)
        );
    }

    #[test]
    fn rounds_down_to_five_minutes() {
        let c = clash(&facts(
            DAY + 8.0 * H,
            vec![ev("x", DAY + 7.0 * H + 7.0 * M)],
        ))
        .unwrap();
        assert_eq!(c.suggest_at, DAY + 6.0 * H + 20.0 * M);
    }

    #[test]
    fn earliest_clash_wins_and_ties_at_the_alarm_count() {
        let c = clash(&facts(
            DAY + 7.0 * H,
            vec![ev("b", DAY + 7.0 * H), ev("a", DAY + 6.5 * H)],
        ))
        .unwrap();
        assert_eq!(c.title, "a");
        let tie = clash(&facts(DAY + 7.0 * H, vec![ev("b", DAY + 7.0 * H)])).unwrap();
        assert_eq!(tie.title, "b");
    }

    #[test]
    fn nothing_to_say() {
        let at = DAY + 7.0 * H;
        // After the alarm.
        assert!(clash(&facts(at, vec![ev("x", at + M)])).is_none());
        // All day, declined, late night, the day after.
        let mut all_day = ev("x", DAY + 6.0 * H);
        all_day.all_day = true;
        let mut declined = ev("x", DAY + 6.0 * H);
        declined.declined = true;
        for e in [
            all_day,
            declined,
            ev("x", DAY + 1.0 * H),
            ev("x", DAY - H),
            ev("x", DAY + 30.0 * H),
        ] {
            assert!(clash(&facts(at, vec![e.clone()])).is_none(), "{e:?}");
        }
        // No alarm, or the next alarm isn't tomorrow.
        assert!(clash(&facts(0.0, vec![ev("x", DAY + 6.0 * H)])).is_none());
        assert!(clash(&facts(-1.0, vec![ev("x", DAY + 6.0 * H)])).is_none());
        assert!(clash(&facts(DAY + 31.0 * H, vec![ev("x", DAY + 6.0 * H)])).is_none());
        assert!(clash(&facts(DAY - 2.0 * H, vec![ev("x", DAY + 6.0 * H)])).is_none());
        // The better time already passed.
        let mut late = facts(at, vec![ev("x", DAY + 6.0 * H)]);
        late.now = DAY + 5.5 * H;
        assert!(clash(&late).is_none());
    }

    #[test]
    fn over_the_bridge() {
        let reply = crate::bridge::call_json(
            json!({"op": "schedule.alarm_clash", "args": [{
                "now": DAY - 3.0 * H, "alarmAt": DAY + 7.25 * H,
                "dayStart": DAY, "dayEnd": DAY + 24.0 * H,
                "events": [{"title": "Mock test", "begin": DAY + 7.0 * H}],
            }]})
            .to_string()
            .as_bytes(),
        );
        let v: Value = serde_json::from_slice(&reply).unwrap();
        assert_eq!(v["ok"]["title"], "Mock test");
        assert_eq!(v["ok"]["suggestAt"], DAY + 6.25 * H);
        let none = crate::bridge::call_json(
            json!({"op": "schedule.alarm_clash", "args": [{
                "now": 0, "dayStart": DAY, "dayEnd": DAY + 24.0 * H,
            }]})
            .to_string()
            .as_bytes(),
        );
        let v: Value = serde_json::from_slice(&none).unwrap();
        assert_eq!(v, json!({"ok": null}));
    }
}
