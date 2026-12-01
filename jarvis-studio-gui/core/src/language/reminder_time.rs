//! The words of a reminder's "when". Port of `src/brain/schedule/reminderTime.ts`
//! (itself a port of the Python `reminders.py` `_parse_when`/`_relative_seconds`).
//!
//! Same three-tier strategy: an explicit "in N ..." relative time first (so a stray
//! clock token elsewhere can't hijack it), then an absolute clock time (12h or 24h),
//! then a bare relative duration anywhere in the string.
//!
//! Only the words are parsed here. Turning a clock time into a moment ("today, or
//! tomorrow once it has passed") depends on the local time zone and its DST rules,
//! which WebAssembly has no database for: the TypeScript facade does that with the
//! same `Date` setters it always used, so DST behaviour is unchanged.

use crate::js;
use serde::Serialize;

/// A parsed "when", by kind. The kind matters because the two map to different Clock
/// primitives: an absolute time is an alarm, a relative one a countdown (forcing it
/// through an alarm loses the seconds — at 21:30:10, "in 30 seconds" is 21:30:40,
/// whose HH:MM has already begun, so the Clock would schedule it for TOMORROW).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReminderWhen {
    /// "in 10 minutes", "5 min": this many seconds from now. A JS number, since the
    /// digits are unbounded.
    Relative { seconds: f64 },
    /// "at 3pm", "15:30": a local wall-clock time, 0–23 and 0–59.
    Clock { hour: u32, minute: u32 },
}

/// The sum of every "N hours/minutes/seconds" in `s`.
fn relative_seconds(s: &str) -> f64 {
    js::re(
        r"(\d+)\s*(hour|hours|hr|hrs|h|minute|minutes|min|mins|m|second|seconds|sec|secs|s)\b",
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
    .sum()
}

/// The first clock time in `s` (12-hour, then 24-hour, then "at N"), unchecked.
fn clock_time(s: &str) -> Option<(u32, u32)> {
    let number =
        |m: Option<regex::Match>| -> u32 { m.and_then(|d| d.as_str().parse().ok()).unwrap_or(0) };
    if let Some(m) = js::re(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", "").captures(s) {
        let mut h = number(m.get(1));
        let mi = number(m.get(2));
        match m.get(3).map(|ap| ap.as_str()) {
            Some("pm") if h < 12 => h += 12,
            Some("am") if h == 12 => h = 0,
            _ => {}
        }
        return Some((h, mi));
    }
    if let Some(m) = js::re(r"\b(?:at\s+)?(\d{1,2}):(\d{2})\b", "").captures(s) {
        return Some((number(m.get(1)), number(m.get(2))));
    }
    js::re(r"\bat\s+(\d{1,2})\b", "")
        .captures(s)
        .map(|m| (number(m.get(1)), 0))
}

/// What a natural-language "when" says, or `None` when it names no time.
pub fn reminder_when(when: &str) -> Option<ReminderWhen> {
    let s = js::trim(when).to_lowercase();
    if s.is_empty() {
        return None;
    }
    if js::test(r"\bin\s+\d", "", &s) {
        let seconds = relative_seconds(&s);
        if seconds > 0.0 {
            return Some(ReminderWhen::Relative { seconds });
        }
    }
    if let Some((hour, minute)) = clock_time(&s) {
        if hour <= 23 && minute <= 59 {
            return Some(ReminderWhen::Clock { hour, minute });
        }
    }
    let seconds = relative_seconds(&s);
    (seconds > 0.0).then_some(ReminderWhen::Relative { seconds })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn relative(seconds: f64) -> Option<ReminderWhen> {
        Some(ReminderWhen::Relative { seconds })
    }

    fn clock(hour: u32, minute: u32) -> Option<ReminderWhen> {
        Some(ReminderWhen::Clock { hour, minute })
    }

    #[test]
    fn parses_relative_times() {
        assert_eq!(reminder_when("in 10 minutes"), relative(600.0));
        assert_eq!(reminder_when("in 1 hour 30 minutes"), relative(5400.0));
        assert_eq!(reminder_when("5 min"), relative(300.0));
        assert_eq!(reminder_when("in 2 hrs 5 secs"), relative(7205.0));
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
