//! The words of a reminder's "when". Port of `src/brain/schedule/reminderTime.ts`
//! (itself a port of the Python `reminders.py` `_parse_when`/`_relative_seconds`).
//!
//! Same three-tier strategy: an explicit "in N ..." relative time first (so a stray
//! clock token elsewhere can't hijack it), then an absolute clock time (12h or 24h),
//! then a bare relative duration anywhere in the string.
//!
//! A clock time can carry the day it is for ("tomorrow", "on Friday", "25 December",
//! an ISO date). A day the words name but this can't place ("next week", "15/01") makes
//! the whole "when" unreadable rather than quietly meaning the next occurrence of that
//! time: "remind me tomorrow at 9" said at 8 used to ring an hour later, today.
//!
//! Only the words are parsed here. Turning a clock time into a moment ("today, or
//! tomorrow once it has passed", "the next Friday") depends on the local time zone and
//! its DST rules, which WebAssembly has no database for: the TypeScript facade does
//! that with the same `Date` setters it always used, so DST behaviour is unchanged.

use crate::js;
use serde::Serialize;

/// A parsed "when", by kind. The kind matters because the two map to different Clock
/// primitives: an absolute time is an alarm, a relative one a countdown (forcing it
/// through an alarm loses the seconds — at 21:30:10, "in 30 seconds" is 21:30:40,
/// whose HH:MM has already begun, so the Clock would schedule it for TOMORROW).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReminderWhen {
    /// "in 10 minutes", "5 min": this many whole seconds from now. A JS number, since
    /// the digits are unbounded.
    Relative { seconds: f64 },
    /// "at 3pm", "15:30": a local wall-clock time, 0–23 and 0–59, on `day` when the
    /// words named one (otherwise today, or tomorrow once it has passed).
    Clock {
        hour: u32,
        minute: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        day: Option<ReminderDay>,
    },
}

/// The day a clock time is for, when the words name one.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReminderDay {
    /// "tomorrow" (1), "the day after tomorrow" (2), "in 3 days", "in a week" (7).
    Ahead { days: u32 },
    /// "on Friday": JavaScript's `getDay()` numbering, 0 = Sunday … 6 = Saturday. The
    /// next one, today included while the time is still ahead.
    Weekday { weekday: u32 },
    /// "25 December", "Dec 25th", "2026-12-25": month 1–12, day 1–31 (checked against
    /// the month by the caller, which knows the year).
    Date {
        month: u32,
        day: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        year: Option<u32>,
    },
}

/// What the words say about the day.
enum DayWords {
    /// Nothing: today, or tomorrow once the time has passed.
    Unsaid,
    Day(ReminderDay),
    /// A day this can't place ("next week", "15/01"): better unread than wrong.
    Unclear,
}

const MONTH: &str = r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const WEEKDAYS: [&str; 7] = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
];

/// Spoken numbers in front of a unit ("ten minutes"), as digits.
const NUMBER_WORDS: [(&str, &str); 21] = [
    ("one", "1"),
    ("two", "2"),
    ("three", "3"),
    ("four", "4"),
    ("five", "5"),
    ("six", "6"),
    ("seven", "7"),
    ("eight", "8"),
    ("nine", "9"),
    ("ten", "10"),
    ("eleven", "11"),
    ("twelve", "12"),
    ("fifteen", "15"),
    ("twenty", "20"),
    ("thirty", "30"),
    ("forty-five", "45"),
    ("forty five", "45"),
    ("forty", "40"),
    ("fifty", "50"),
    ("sixty", "60"),
    ("ninety", "90"),
];

/// The phrasings people say and models pass, in the shapes the tiers below read:
/// "p.m." → "pm", "half an hour" → "30 minutes", "an hour" → "1 hour", "ten minutes"
/// → "10 minutes", "2 and a half hours" → "2.5 hours", ISO "…T09:00" → "… 09:00".
fn normalise(s: &str) -> String {
    let steps: [(&str, &str); 8] = [
        (r"\b([ap])\.\s?m\b\.?", "${1}m"),
        (r"(\d{4}-\d{1,2}-\d{1,2})t(\d)", "${1} ${2}"),
        (
            r"\b(?:an|one|1) hour and a half\b|\b(?:one|1) and a half hours?\b",
            "90 minutes",
        ),
        (r"\b(\d+) and a half (hours?|minutes?)\b", "${1}.5 ${2}"),
        (r"\b(?:a )?half (?:an )?hour\b", "30 minutes"),
        (r"\b(?:a )?quarter (?:of an )?hour\b", "15 minutes"),
        (
            r"\b(?:an|a) (hours?|minutes?|seconds?|days?|weeks?)\b",
            "1 ${1}",
        ),
        (r"\s+", " "),
    ];
    let mut out = s.to_owned();
    for (pattern, with) in steps {
        out = js::re(pattern, "g").replace_all(&out, with).into_owned();
    }
    let words = NUMBER_WORDS
        .iter()
        .map(|(w, _)| *w)
        .collect::<Vec<_>>()
        .join("|");
    js::re(
        &format!(r"\b({words}) (hours?|hrs?|minutes?|mins?|seconds?|secs?|days?|weeks?)\b"),
        "g",
    )
    .replace_all(&out, |m: &regex::Captures| {
        let said = m.get(1).map_or("", |w| w.as_str());
        let digits = NUMBER_WORDS
            .iter()
            .find(|(w, _)| *w == said)
            .map_or(said, |(_, d)| *d);
        format!("{digits} {}", m.get(2).map_or("", |u| u.as_str()))
    })
    .into_owned()
}

/// The sum of every "N hours/minutes/seconds" in `s` (N may be a decimal: "1.5
/// hours"), in whole seconds.
fn relative_seconds(s: &str) -> f64 {
    js::re(
        r"(\d+(?:\.\d+)?)\s*(hour|hours|hr|hrs|h|minute|minutes|min|mins|m|second|seconds|sec|secs|s)\b",
        "g",
    )
    .captures_iter(s)
    .filter_map(|m| {
        let n: f64 = m.get(1)?.as_str().parse().ok()?;
        let unit = m.get(2)?.as_str();
        Some(if js::test("^(hour|hr|h)", "", unit) {
            n * 3600.0
        } else if js::test("^(min|m)", "", unit) {
            n * 60.0
        } else {
            n
        })
    })
    .sum::<f64>()
    .round()
}

/// The first clock time in `s` (12-hour, then 24-hour, then "at N", "N o'clock", noon
/// and midnight), unchecked, and whether it said am/pm (or noon/midnight) itself.
fn clock_time(s: &str) -> Option<(u32, u32, bool)> {
    let number =
        |m: Option<regex::Match>| -> u32 { m.and_then(|d| d.as_str().parse().ok()).unwrap_or(0) };
    if let Some(m) = js::re(r"\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b", "").captures(s) {
        let mut h = number(m.get(1));
        let mi = number(m.get(2));
        match m.get(3).map(|ap| ap.as_str()) {
            Some("pm") if h < 12 => h += 12,
            Some("am") if h == 12 => h = 0,
            _ => {}
        }
        return Some((h, mi, true));
    }
    // "7.30" is a time only after "at": bare, "1.25" may be a number of hours.
    if let Some(m) = js::re(
        r"\b(?:at\s+)?(\d{1,2}):(\d{2})\b|\bat\s+(\d{1,2})\.(\d{2})\b",
        "",
    )
    .captures(s)
    {
        let (h, mi) = match m.get(1) {
            Some(h) => (Some(h), m.get(2)),
            None => (m.get(3), m.get(4)),
        };
        return Some((number(h), number(mi), false));
    }
    if let Some(m) = js::re(r"\bat\s+(\d{1,2})\b|\b(\d{1,2})\s*o['’ ]?clock\b", "").captures(s) {
        return Some((number(m.get(1).or(m.get(2))), 0, false));
    }
    if js::test(r"\b(?:noon|midday)\b", "", s) {
        return Some((12, 0, true));
    }
    js::test(r"\bmidnight\b", "", s).then_some((0, 0, true))
}

/// "at 8" said with "tonight", "this evening", "in the afternoon" or "at night" is
/// 20:00, not 08:00.
fn later_in_the_day(s: &str) -> bool {
    js::test(r"\b(?:tonight|evening|afternoon|night)\b", "", s)
}

/// Which day the words put the time on.
fn day_of(s: &str) -> DayWords {
    let number = |m: Option<regex::Match>| -> Option<u32> { m?.as_str().parse().ok() };
    if let Some(m) = js::re(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b", "").captures(s) {
        return match (number(m.get(1)), number(m.get(2)), number(m.get(3))) {
            (Some(year), Some(month), Some(day)) if (1..=12).contains(&month) && day >= 1 => {
                DayWords::Day(ReminderDay::Date {
                    month,
                    day,
                    year: Some(year),
                })
            }
            _ => DayWords::Unclear,
        };
    }
    if js::test(r"\bday after tomorrow\b", "", s) {
        return DayWords::Day(ReminderDay::Ahead { days: 2 });
    }
    if js::test(
        r"\b(?:tomorrow|tmrw|tmr|tomorow|tommorow|tommorrow)\b",
        "",
        s,
    ) {
        return DayWords::Day(ReminderDay::Ahead { days: 1 });
    }
    if let Some(m) = js::re(r"\bin (\d{1,3}) (days?|weeks?)\b", "").captures(s) {
        let n = number(m.get(1)).unwrap_or(0);
        let per = if m.get(2).is_some_and(|u| u.as_str().starts_with('w')) {
            7
        } else {
            1
        };
        return if n == 0 {
            DayWords::Unclear
        } else {
            DayWords::Day(ReminderDay::Ahead { days: n * per })
        };
    }
    if let Some(weekday) = WEEKDAYS
        .iter()
        .position(|d| js::test(&format!(r"\b{d}\b"), "", s))
    {
        return DayWords::Day(ReminderDay::Weekday {
            weekday: u32::try_from(weekday).unwrap_or(0),
        });
    }
    let ordinal = r"(\d{1,2})(?:st|nd|rd|th)?";
    let dated = js::re(&format!(r"\b{ordinal} (?:of )?{MONTH}\b"), "")
        .captures(s)
        .map(|m| (m.get(1), m.get(2)))
        .or_else(|| {
            js::re(&format!(r"\b{MONTH} (?:the )?{ordinal}\b"), "")
                .captures(s)
                .map(|m| (m.get(2), m.get(1)))
        });
    if let Some((day, month)) = dated {
        let month = month.and_then(|m| {
            let name = m.as_str();
            const STARTS: [&str; 12] = [
                "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
            ];
            STARTS.iter().position(|p| name.starts_with(p))
        });
        return match (number(day), month) {
            (Some(day), Some(month)) if (1..=31).contains(&day) => {
                DayWords::Day(ReminderDay::Date {
                    month: u32::try_from(month).unwrap_or(0) + 1,
                    day,
                    year: None,
                })
            }
            _ => DayWords::Unclear,
        };
    }
    if js::test(
        r"\bnext (?:week|month|year)\b|\bweekend\b|\bin (?:\d+ )?(?:months?|years?)\b|\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{1,2}(?:st|nd|rd|th)\b",
        "",
        s,
    ) {
        return DayWords::Unclear;
    }
    DayWords::Unsaid
}

/// What a natural-language "when" says, or `None` when it names no time.
pub fn reminder_when(when: &str) -> Option<ReminderWhen> {
    let s = normalise(&js::trim(when).to_lowercase());
    let s = js::trim(&s);
    if s.is_empty() {
        return None;
    }
    if js::test(r"\bin\s+\d", "", s) {
        let seconds = relative_seconds(s);
        if seconds > 0.0 {
            return Some(ReminderWhen::Relative { seconds });
        }
    }
    let day = match day_of(s) {
        DayWords::Unclear => return None,
        DayWords::Unsaid => None,
        DayWords::Day(day) => Some(day),
    };
    if let Some((hour, minute, said_meridiem)) = clock_time(s) {
        if hour <= 23 && minute <= 59 {
            let hour = if !said_meridiem && (1..=11).contains(&hour) && later_in_the_day(s) {
                hour + 12
            } else {
                hour
            };
            return Some(ReminderWhen::Clock { hour, minute, day });
        }
    }
    // A day with no time of day on it says nothing about when to ring.
    if day.is_some() {
        return None;
    }
    let seconds = relative_seconds(s);
    (seconds > 0.0).then_some(ReminderWhen::Relative { seconds })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn relative(seconds: f64) -> Option<ReminderWhen> {
        Some(ReminderWhen::Relative { seconds })
    }

    fn clock(hour: u32, minute: u32) -> Option<ReminderWhen> {
        Some(ReminderWhen::Clock {
            hour,
            minute,
            day: None,
        })
    }

    fn on(hour: u32, minute: u32, day: ReminderDay) -> Option<ReminderWhen> {
        Some(ReminderWhen::Clock {
            hour,
            minute,
            day: Some(day),
        })
    }

    fn ahead(days: u32) -> ReminderDay {
        ReminderDay::Ahead { days }
    }

    fn date(month: u32, day: u32, year: Option<u32>) -> ReminderDay {
        ReminderDay::Date { month, day, year }
    }

    #[test]
    fn parses_relative_times() {
        assert_eq!(reminder_when("in 10 minutes"), relative(600.0));
        assert_eq!(reminder_when("in 1 hour 30 minutes"), relative(5400.0));
        assert_eq!(reminder_when("5 min"), relative(300.0));
        assert_eq!(reminder_when("in 2 hrs 5 secs"), relative(7205.0));
    }

    #[test]
    fn parses_spoken_and_fractional_durations() {
        assert_eq!(reminder_when("in 1.5 hours"), relative(5400.0));
        assert_eq!(reminder_when("in half an hour"), relative(1800.0));
        assert_eq!(reminder_when("in an hour"), relative(3600.0));
        assert_eq!(reminder_when("in a minute"), relative(60.0));
        assert_eq!(reminder_when("in an hour and a half"), relative(5400.0));
        assert_eq!(reminder_when("in 2 and a half hours"), relative(9000.0));
        assert_eq!(reminder_when("in a quarter of an hour"), relative(900.0));
        assert_eq!(reminder_when("in ten minutes"), relative(600.0));
        assert_eq!(reminder_when("in forty five minutes"), relative(2700.0));
        assert_eq!(reminder_when("in 0.1 hours"), relative(360.0));
    }

    #[test]
    fn parses_clock_times() {
        assert_eq!(reminder_when("at 3pm"), clock(15, 0));
        assert_eq!(reminder_when("at 9am"), clock(9, 0));
        assert_eq!(reminder_when("12:15 am"), clock(0, 15));
        assert_eq!(reminder_when("15:30"), clock(15, 30));
        assert_eq!(reminder_when("at 8"), clock(8, 0));
    }

    #[test]
    fn parses_other_ways_of_saying_a_time() {
        assert_eq!(reminder_when("at 7.30pm"), clock(19, 30));
        assert_eq!(reminder_when("at 7 p.m."), clock(19, 0));
        assert_eq!(reminder_when("6.45 a.m."), clock(6, 45));
        assert_eq!(reminder_when("at 7.30"), clock(7, 30));
        assert_eq!(reminder_when("8 o'clock"), clock(8, 0));
        assert_eq!(reminder_when("at noon"), clock(12, 0));
        assert_eq!(reminder_when("12 noon"), clock(12, 0));
        assert_eq!(reminder_when("at midnight"), clock(0, 0));
    }

    #[test]
    fn an_hour_said_for_the_evening_is_in_the_evening() {
        assert_eq!(reminder_when("tonight at 8"), clock(20, 0));
        assert_eq!(reminder_when("at 6 this evening"), clock(18, 0));
        assert_eq!(reminder_when("at 3 in the afternoon"), clock(15, 0));
        assert_eq!(reminder_when("at 10 at night"), clock(22, 0));
        // An explicit am/pm or a 24-hour time is never moved.
        assert_eq!(reminder_when("tonight at 11:30pm"), clock(23, 30));
        assert_eq!(reminder_when("tonight at 21:00"), clock(21, 0));
        assert_eq!(reminder_when("at 8 in the morning"), clock(8, 0));
    }

    #[test]
    fn keeps_the_day_a_time_is_for() {
        assert_eq!(reminder_when("tomorrow at 9am"), on(9, 0, ahead(1)));
        assert_eq!(reminder_when("at 7:30 tomorrow"), on(7, 30, ahead(1)));
        assert_eq!(reminder_when("tomorrow evening at 7"), on(19, 0, ahead(1)));
        assert_eq!(
            reminder_when("the day after tomorrow at 10am"),
            on(10, 0, ahead(2))
        );
        assert_eq!(reminder_when("in 3 days at 9am"), on(9, 0, ahead(3)));
        assert_eq!(reminder_when("in a week at 9am"), on(9, 0, ahead(7)));
        assert_eq!(
            reminder_when("on Friday at 5pm"),
            on(17, 0, ReminderDay::Weekday { weekday: 5 })
        );
        assert_eq!(
            reminder_when("next sunday 10:00"),
            on(10, 0, ReminderDay::Weekday { weekday: 0 })
        );
        assert_eq!(
            reminder_when("25 December at 9am"),
            on(9, 0, date(12, 25, None))
        );
        assert_eq!(
            reminder_when("on the 3rd of march at 8:15"),
            on(8, 15, date(3, 3, None))
        );
        assert_eq!(reminder_when("dec 25th, 9am"), on(9, 0, date(12, 25, None)));
        assert_eq!(
            reminder_when("2026-12-04T09:00:00"),
            on(9, 0, date(12, 4, Some(2026)))
        );
        assert_eq!(
            reminder_when("2026-12-04 18:30"),
            on(18, 30, date(12, 4, Some(2026)))
        );
    }

    #[test]
    fn a_day_it_cannot_place_or_with_no_time_reads_as_nothing() {
        // Better "I couldn't work out when" than an alarm on the wrong day.
        assert_eq!(reminder_when("next week at 9am"), None);
        assert_eq!(reminder_when("this weekend at 10am"), None);
        assert_eq!(reminder_when("15/01 at 9am"), None);
        assert_eq!(reminder_when("on the 5th at 9am"), None);
        assert_eq!(reminder_when("in 2 months at 9am"), None);
        assert_eq!(reminder_when("tomorrow"), None);
        assert_eq!(reminder_when("on friday"), None);
        assert_eq!(reminder_when("in 2 days"), None);
    }

    #[test]
    fn prefers_an_explicit_in_over_a_stray_clock_token() {
        assert_eq!(
            reminder_when("remind me in 5 minutes about the 6pm meeting"),
            relative(300.0)
        );
    }

    #[test]
    fn falls_back_past_an_impossible_clock_time() {
        assert_eq!(reminder_when("at 25:00"), None);
        assert_eq!(reminder_when("at 25:00 or 5 min"), relative(300.0));
    }

    #[test]
    fn nothing_for_empty_or_unparseable_input() {
        assert_eq!(reminder_when(""), None);
        assert_eq!(reminder_when("   "), None);
        assert_eq!(reminder_when("whenever"), None);
    }
}
