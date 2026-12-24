//! The on-device agenda: clock-time normalisation, which weekday a word means,
//! pruning of past items, and the `manage_schedule` actions. Port of the pure parts of
//! `src/brain/schedule/store.ts`.
//!
//! Storage, change listeners, `Date` arithmetic and the locale-aware sort of items by
//! time stay in TypeScript. (`localeCompare` orders punctuation and digits by ICU rules
//! that a byte comparison would not reproduce, so the facade sorts; see `store.ts`.)

use super::{cmp_utf16, day_name, lenient_number, lenient_string, lenient_text, DAY_NAMES};
use crate::bridge::{run, CoreError};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::cmp::Ordering;
use std::collections::BTreeMap;

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    let a = args.clone();
    Some(match name {
        "local_iso_date" => run(a, |(y, m, d): (i64, i64, i64)| local_iso_date(y, m, d)),
        "normalise_time" => run(a, |(raw,): (String,)| normalise_time(&raw)),
        "normalise_day" => run(a, |(day, today, tomorrow): (Option<String>, u8, u8)| {
            normalise_day(day.as_deref(), today, tomorrow)
        }),
        "agenda_time_parts" => run(a, |(time,): (String,)| agenda_time_parts(&time)),
        "agenda_day_delta" => run(
            a,
            |(day, today, tomorrow, now_day, passed): (String, u8, u8, u8, bool)| {
                agenda_day_delta(&day, today, tomorrow, now_day, passed)
            },
        ),
        "today_items" => run(a, |(items, today): (Vec<ScheduleItem>, String)| {
            today_items(items, &today)
        }),
        "mark_today" => run(a, |(items, now): (Vec<HudItem>, String)| {
            mark_today(items, &now)
        }),
        "prune_past" => run(a, |(data, today): (Agenda, String)| {
            prune_past(data, &today)
        }),
        "run_schedule" => run(a, |(data, args, ctx): (Agenda, ScheduleArgs, Context)| {
            run_schedule(data, &args, &ctx)
        }),
        "attach_receipt" => run(
            a,
            |(data, day, expected, id, today, tomorrow): (
                Agenda,
                String,
                Expected,
                Option<f64>,
                u8,
                u8,
            )| attach_receipt(data, &day, &expected, id, today, tomorrow),
        ),
        "has_receipt" => run(
            a,
            |(items, expected, id): (Vec<ScheduleItem>, Expected, f64)| {
                has_receipt(&items, &expected, id)
            },
        ),
        _ => return None,
    })
}

/// One agenda row. Fields the app doesn't know (`duration`, anything newer) ride along
/// in `extra`, so a round trip through here never drops them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleItem {
    /// Clock time, `HH:MM` once normalised; free text ("after lunch") is kept as typed.
    #[serde(default, deserialize_with = "lenient_text")]
    pub time: String,
    /// What it is.
    #[serde(default, deserialize_with = "lenient_text")]
    pub task: String,
    /// The calendar date (`YYYY-MM-DD`) this item is FOR, so it retires once passed.
    /// Absent on rows written before this existed; those are left alone.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_string"
    )]
    pub date: Option<String>,
    /// Id of the mirrored system-calendar event, so a later remove deletes the real one.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_number"
    )]
    pub calendar_event_id: Option<f64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl ScheduleItem {
    /// Whether it is for that day (a row from before there were dates is for any).
    pub(crate) fn is_for(&self, date: &str) -> bool {
        self.date
            .as_deref()
            .is_none_or(|d| d.is_empty() || d == date)
    }
}

/// The stored agenda: weekday name (or whatever key was typed) → items.
pub type Agenda = BTreeMap<String, Vec<ScheduleItem>>;

/// `YYYY-MM-DD` for a local calendar date (`month0` is `getMonth()`, 0-based).
/// Not `toISOString`, which is UTC and would roll over at the wrong moment.
pub fn local_iso_date(year: i64, month0: i64, day: i64) -> String {
    format!("{year}-{:02}-{day:02}", month0 + 1)
}

/// Zero-pad a clock time to `HH:MM` so it can be SORTED and COMPARED as a string.
///
/// Every ordering of the agenda is a string comparison on the stored text: "9:00" is
/// lexicographically GREATER than "13:00", so a 9am item sorted below every afternoon
/// entry and, because `"9:00" < "14:00"` is false, never got marked done: the HUD
/// showed it as the current activity all afternoon. New items arrive as `H:MM`/`HH:MM`
/// (the tools declare it, the panels' time inputs give it); "9am" / "7:30 PM" are still
/// read because rows saved before that hold them. Returns the input (trimmed) when it
/// isn't a clock time at all, so such an old row keeps its text.
pub fn normalise_time(raw: &str) -> String {
    let s = js::trim(raw);
    if s.is_empty() {
        return String::new();
    }
    let re = js::re(r"^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$", "i");
    let Some(m) = re.captures(s) else {
        return s.to_owned();
    };
    let number = |i: usize| -> u32 {
        m.get(i)
            .and_then(|g| g.as_str().parse().ok())
            .unwrap_or_default()
    };
    let mut hour = number(1);
    let minute = number(2);
    match m.get(3).map(|g| g.as_str().to_lowercase()).as_deref() {
        Some("pm") if hour < 12 => hour += 12,
        Some("am") if hour == 12 => hour = 0,
        _ => {}
    }
    if hour > 23 || minute > 59 {
        return s.to_owned();
    }
    format!("{hour:02}:{minute:02}")
}

/// Weekday name for a `getDay()` number (0 = Sunday).
fn iso_weekday(get_day: u8) -> &'static str {
    day_name(get_day)
}

/// The key a spoken or typed day files under. `today`/`tomorrow` (and a blank) become
/// real weekday names, from the `getDay()` of today and of tomorrow.
///
/// Blank counts as "today", not as a day named "": that is the "JARVIS said it added it
/// but the agenda is empty" bug. `manage_schedule` lowers to a spec with
/// `day: a.day ?? ""`, so a model that omits the optional `day` (the common case: "add
/// gym to my agenda") arrives with an EMPTY STRING, which `?? "today"` does not catch.
/// The item was filed under the key "" while the HUD reads today's weekday, so it was
/// written, never shown, and reported as a success because the write genuinely
/// succeeded. Guarding here fixes add/edit/remove/clear/get at once, since every action
/// routes through this one function.
pub fn normalise_day(day: Option<&str>, today_get_day: u8, tomorrow_get_day: u8) -> String {
    let raw = js::trim(day.unwrap_or("")).to_lowercase();
    match raw.as_str() {
        "" | "today" => iso_weekday(today_get_day).to_owned(),
        "tomorrow" => iso_weekday(tomorrow_get_day).to_owned(),
        _ => raw,
    }
}

/// Index of the item whose task contains `needle` (case-insensitive): one for `date`
/// first, since a weekday's list can hold two weeks, then any.
fn find_item(items: &[ScheduleItem], needle: &str, date: &str) -> Option<usize> {
    let needle = js::trim(needle).to_lowercase();
    if needle.is_empty() {
        return None;
    }
    let named = |it: &ScheduleItem| it.task.to_lowercase().contains(&needle);
    items
        .iter()
        .position(|it| it.is_for(date) && named(it))
        .or_else(|| items.iter().position(named))
}

/// `(hour, minute)` of a plain `H:MM` / `HH:MM` clock time, or `None` when the text is
/// anything else or out of range. The first step of working out an item's epoch.
pub fn agenda_time_parts(time: &str) -> Option<(u32, u32)> {
    let m = js::re(r"^(\d{1,2}):(\d{2})$", "").captures(js::trim(time))?;
    let part = |i: usize| m.get(i)?.as_str().parse::<u32>().ok();
    let (hour, minute) = (part(1)?, part(2)?);
    (hour <= 23 && minute <= 59).then_some((hour, minute))
}

/// Days from today until the next `day` (0..=6, or 7 when it is today but the time has
/// `passed`), or `None` for a day that isn't a weekday name.
///
/// "Put gym on Friday" means the NEXT Friday: today when it matches and the time hasn't
/// passed. `day` goes through [`normalise_day`] with the real "now" (`today_get_day`,
/// `tomorrow_get_day`), while the clock the item is measured against can be another
/// (`now_get_day`, the `now` the caller passed).
pub fn agenda_day_delta(
    day: &str,
    today_get_day: u8,
    tomorrow_get_day: u8,
    now_get_day: u8,
    time_passed: bool,
) -> Option<u8> {
    let wanted = day_index(&normalise_day(Some(day), today_get_day, tomorrow_get_day))?;
    let today = day_index(iso_weekday(now_get_day))?;
    let delta = (wanted + 7 - today) % 7;
    Some(if delta == 0 && time_passed { 7 } else { delta })
}

fn day_index(name: &str) -> Option<u8> {
    DAY_NAMES
        .iter()
        .position(|d| *d == name)
        .and_then(|i| u8::try_from(i).ok())
}

/// One row of the HUD Agenda panel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HudItem {
    pub time: String,
    pub task: String,
    pub duration: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<bool>,
}

/// Today's rows as the panel shows them, times normalised on READ too so rows written
/// before normalising existed still sort right. The caller sorts them by time. The list is
/// a weekday's, so it can also hold next week's rows: those aren't today's.
pub fn today_items(items: Vec<ScheduleItem>, today: &str) -> Vec<HudItem> {
    items
        .into_iter()
        .filter(|it| it.is_for(today))
        .map(|it| HudItem {
            time: normalise_time(&it.time),
            task: js::trim(&it.task).to_owned(),
            duration: it.extra.get("duration").cloned().unwrap_or(Value::Null),
            done: None,
            now: None,
        })
        .collect()
}

/// Mark the (time-sorted) rows: earlier than `now_hhmm` are done, the first untimed-free
/// row from then on is "now".
pub fn mark_today(mut items: Vec<HudItem>, now_hhmm: &str) -> Vec<HudItem> {
    let mut marked_now = false;
    for entry in &mut items {
        if entry.time.is_empty() {
            continue;
        }
        if cmp_utf16(&entry.time, now_hhmm) == Ordering::Less {
            entry.done = Some(true);
        } else if !marked_now {
            entry.now = Some(true);
            marked_now = true;
        }
    }
    items
}

/// Drop items whose date has passed. Pruning on READ covers every reader at once
/// (today's view, the get/list count, finding an item) instead of each having to
/// remember. Rows with no date are left alone rather than guessed at.
pub fn prune_past(mut data: Agenda, today: &str) -> Agenda {
    for items in data.values_mut() {
        items.retain(|it| {
            it.date
                .as_deref()
                .is_none_or(|d| d.is_empty() || cmp_utf16(d, today) != Ordering::Less)
        });
    }
    data
}

/// The `manage_schedule` payload, each field already `String(..)`ed by the facade
/// (absent or null stays absent so the `??` chains below fall through as in JS).
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct ScheduleArgs {
    #[serde(rename = "do")]
    pub do_: Option<String>,
    pub day: Option<String>,
    pub task: Option<String>,
    #[serde(rename = "match")]
    pub match_: Option<String>,
    pub time: Option<String>,
    pub new_task: Option<String>,
    pub new_time: Option<String>,
    /// `Number(payload.calendarEventId ?? 0)`; NaN arrives as `null`.
    #[serde(rename = "calendarEventId")]
    pub calendar_event_id: Option<f64>,
}

/// Facts the action needs from the local clock.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub today_get_day: u8,
    pub tomorrow_get_day: u8,
    /// `localISODate` of the day an added item is FOR (resolved by the facade, which
    /// owns `Date` arithmetic).
    pub add_date: String,
    /// The date the named day means on its own: today, or the next such weekday. What is
    /// listed, changed or cleared is that day's; "" takes the whole weekday's list.
    #[serde(default)]
    pub day_date: String,
}

/// What an action did, as the tool reports it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScheduleResult {
    pub ok: bool,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<ScheduleItem>,
}

/// The outcome of [`run_schedule`].
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    /// The agenda after the action.
    pub data: Agenda,
    pub result: ScheduleResult,
    /// Whether `data` must be persisted (and listeners told).
    pub write: bool,
    /// The day whose list the caller must sort by time before persisting.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort_day: Option<String>,
}

fn fail(data: Agenda, summary: impl Into<String>) -> Outcome {
    Outcome {
        data,
        result: ScheduleResult {
            ok: false,
            summary: summary.into(),
            item: None,
        },
        write: false,
        sort_day: None,
    }
}

fn ok(
    data: Agenda,
    summary: impl Into<String>,
    item: Option<ScheduleItem>,
    sort_day: Option<String>,
    write: bool,
) -> Outcome {
    Outcome {
        data,
        result: ScheduleResult {
            ok: true,
            summary: summary.into(),
            item,
        },
        write,
        sort_day,
    }
}

/// Run a schedule action from the HUD or the `manage_schedule` tool.
pub fn run_schedule(mut data: Agenda, args: &ScheduleArgs, ctx: &Context) -> Outcome {
    let action = args.do_.as_deref().unwrap_or("get");
    let day = normalise_day(
        Some(args.day.as_deref().unwrap_or("today")),
        ctx.today_get_day,
        ctx.tomorrow_get_day,
    );
    // The agenda is filed by weekday. Any other key would be written and never shown
    // (the panel reads today's), so it is refused instead of reported as saved.
    if day_index(&day).is_none() {
        return fail(
            data,
            "The schedule is kept by day: today, tomorrow or a weekday.",
        );
    }
    match action {
        "get" => {
            let n = data.get(&day).map_or(0, |items| {
                let on = |it: &&ScheduleItem| ctx.day_date.is_empty() || it.is_for(&ctx.day_date);
                match items.iter().filter(on).count() {
                    // "Friday", asked on a Friday with nothing left: the next one's.
                    0 if !is_today(args.day.as_deref()) => items.len(),
                    n => n,
                }
            });
            let summary = if n > 0 {
                format!("You have {n} item(s) on {day}.")
            } else {
                format!("Nothing on {day}'s schedule.")
            };
            ok(data, summary, None, None, false)
        }
        "add" => add(data, args, ctx, day),
        "edit" => edit(data, args, ctx, day),
        "remove" => {
            let items = data.entry(day.clone()).or_default();
            let Some(idx) = find_item(items, needle(args), &ctx.day_date) else {
                return fail(data, "I couldn't find that item to remove.");
            };
            let removed = items.remove(idx);
            let summary = format!("Removed '{}' from {day}.", removed.task);
            ok(data, summary, Some(removed), None, true)
        }
        "clear" => {
            let items = data.entry(day.clone()).or_default();
            if !ctx.day_date.is_empty() && items.iter().any(|it| it.is_for(&ctx.day_date)) {
                items.retain(|it| !it.is_for(&ctx.day_date));
            } else {
                items.clear();
            }
            ok(data, format!("Cleared {day}'s schedule."), None, None, true)
        }
        _ => fail(data, format!("Unknown schedule action '{action}'.")),
    }
}

fn is_today(day: Option<&str>) -> bool {
    let day = js::trim(day.unwrap_or("")).to_lowercase();
    day.is_empty() || day == "today"
}

/// What an item is matched on: `match`, else `task`.
fn needle(args: &ScheduleArgs) -> &str {
    args.match_
        .as_deref()
        .or(args.task.as_deref())
        .unwrap_or("")
}

fn add(mut data: Agenda, args: &ScheduleArgs, ctx: &Context, day: String) -> Outcome {
    let task = js::trim(args.task.as_deref().unwrap_or("")).to_owned();
    let when = normalise_time(args.time.as_deref().unwrap_or(""));
    if task.is_empty() {
        return fail(data, "What should I add to your schedule?");
    }
    // Stamp WHICH day this is for, so it retires instead of recurring weekly.
    let event_id = args
        .calendar_event_id
        .filter(|id| id.is_finite() && *id > 0.0);
    let item = ScheduleItem {
        time: when.clone(),
        task: task.clone(),
        date: Some(ctx.add_date.clone()),
        calendar_event_id: event_id,
        extra: Map::new(),
    };
    data.entry(day.clone()).or_default().push(item.clone());
    let at = if when.is_empty() {
        String::new()
    } else {
        format!(" at {when}")
    };
    let summary = format!("Added '{task}'{at} to your {day} schedule.");
    ok(data, summary, Some(item), Some(day), true)
}

fn edit(mut data: Agenda, args: &ScheduleArgs, ctx: &Context, day: String) -> Outcome {
    let items = data.entry(day.clone()).or_default();
    let Some(idx) = find_item(items, needle(args), &ctx.day_date) else {
        return fail(data, "I couldn't find that item on your schedule to edit.");
    };
    let new_task = js::trim(
        args.new_task
            .as_deref()
            .or(args.task.as_deref())
            .unwrap_or(""),
    )
    .to_owned();
    let new_time = normalise_time(
        args.new_time
            .as_deref()
            .or(args.time.as_deref())
            .unwrap_or(""),
    );
    if new_task.is_empty() && new_time.is_empty() {
        return fail(data, "Tell me the new time or task for that item.");
    }
    let Some(item) = items.get_mut(idx) else {
        return fail(data, "I couldn't find that item on your schedule to edit.");
    };
    let old_task = item.task.clone();
    if !new_task.is_empty() {
        item.task = new_task;
    }
    if !new_time.is_empty() {
        item.time.clone_from(&new_time);
        // When it ended belonged to the old time (a timetable's rows say until when).
        if item.extra.remove("end").is_some() {
            item.extra.remove("duration");
        }
    }
    let to = if new_time.is_empty() {
        String::new()
    } else {
        format!(" to {new_time}")
    };
    ok(
        data,
        format!("Updated '{old_task}'{to}."),
        None,
        Some(day),
        true,
    )
}

/// The row a late calendar receipt is meant for.
#[derive(Debug, Deserialize)]
pub struct Expected {
    pub time: String,
    pub task: String,
    #[serde(default)]
    pub date: Option<String>,
}

fn is_row(item: &ScheduleItem, want: &Expected) -> bool {
    item.time == want.time && item.task == want.task && item.date == want.date
}

/// How [`attach_receipt`] ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Receipt {
    /// Not a usable event id, or not exactly one matching row.
    Refused,
    /// The row already carries this id.
    Already,
    /// The row carries a different id.
    Conflict,
    /// The id was set on the returned data; the caller persists it.
    Attached,
}

/// Result of [`attach_receipt`].
#[derive(Debug, Serialize)]
pub struct Attached {
    pub status: Receipt,
    /// The key the row lives under (for the caller's read-back).
    pub key: String,
    pub data: Agenda,
}

/// Link a late calendar receipt to exactly one unchanged agenda row, without adding it
/// again.
pub fn attach_receipt(
    mut data: Agenda,
    day: &str,
    expected: &Expected,
    event_id: Option<f64>,
    today_get_day: u8,
    tomorrow_get_day: u8,
) -> Attached {
    let key = normalise_day(Some(day), today_get_day, tomorrow_get_day);
    let status = (|| {
        let id =
            event_id.filter(|id| id.fract() == 0.0 && *id > 0.0 && *id <= 9_007_199_254_740_991.0);
        let Some(id) = id else {
            return Receipt::Refused;
        };
        let mut rows = data
            .get_mut(&key)
            .into_iter()
            .flatten()
            .filter(|it| is_row(it, expected));
        let (Some(row), None) = (rows.next(), rows.next()) else {
            return Receipt::Refused;
        };
        match row.calendar_event_id {
            Some(have) if have == id => Receipt::Already,
            Some(have) if have != 0.0 => Receipt::Conflict,
            _ => {
                row.calendar_event_id = Some(id);
                Receipt::Attached
            }
        }
    })();
    Attached { status, key, data }
}

/// Whether some row matching `expected` carries `event_id` (the read-back after a write).
pub fn has_receipt(items: &[ScheduleItem], expected: &Expected, event_id: f64) -> bool {
    items
        .iter()
        .any(|it| is_row(it, expected) && it.calendar_event_id == Some(event_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ctx() -> Context {
        // A Wednesday (getDay 3); tomorrow is Thursday.
        Context {
            today_get_day: 3,
            tomorrow_get_day: 4,
            add_date: "2026-09-30".into(),
            day_date: String::new(),
        }
    }

    /// A weekday's list holding this week's and next week's rows.
    #[test]
    fn a_day_is_that_day_and_not_the_week_after() {
        let two: Agenda = serde_json::from_value(json!({"wednesday": [
            {"time": "07:30", "task": "Functions", "date": "2026-10-07"},
            {"time": "07:30", "task": "Functions", "date": "2026-09-30", "end": "10:30", "duration": "until 10:30"},
            {"time": "", "task": "Old row"},
        ]}))
        .unwrap();
        let ctx = Context {
            day_date: "2026-09-30".into(),
            ..ctx()
        };
        let items = two.get("wednesday").cloned().unwrap_or_default();
        let today: Vec<String> = today_items(items, "2026-09-30")
            .into_iter()
            .map(|i| i.task)
            .collect();
        assert_eq!(today, ["Functions", "Old row"]);
        let run = |v: Value| run_schedule(two.clone(), &args(v), &ctx);
        assert_eq!(
            run(json!({"do": "get"})).result.summary,
            "You have 2 item(s) on wednesday."
        );
        let gone = run(json!({"do": "remove", "match": "functions"}));
        assert_eq!(
            gone.result.item.and_then(|i| i.date).as_deref(),
            Some("2026-09-30")
        );
        let left = &run(json!({"do": "clear"})).data["wednesday"];
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].date.as_deref(), Some("2026-10-07"));
        // Moved: "until 10:30" was about the old time.
        let moved = &run(json!({"do": "edit", "match": "functions", "new_time": "9:00"})).data
            ["wednesday"][1];
        assert_eq!(moved.time, "09:00");
        assert!(moved.extra.is_empty());
    }

    fn args(v: Value) -> ScheduleArgs {
        serde_json::from_value(v).unwrap_or_default()
    }

    #[test]
    fn times_are_padded_and_free_text_is_kept() {
        assert_eq!(normalise_time("9:00"), "09:00");
        assert_eq!(normalise_time("9am"), "09:00");
        assert_eq!(normalise_time("12am"), "00:00");
        assert_eq!(normalise_time("7:30 PM"), "19:30");
        assert_eq!(normalise_time(" after lunch "), "after lunch");
        assert_eq!(normalise_time("25:00"), "25:00");
        assert_eq!(normalise_time(""), "");
    }

    #[test]
    fn blank_day_is_today() {
        assert_eq!(normalise_day(Some(""), 3, 4), "wednesday");
        assert_eq!(normalise_day(None, 0, 1), "sunday");
        assert_eq!(normalise_day(Some(" Tomorrow "), 3, 4), "thursday");
        assert_eq!(normalise_day(Some("Friday"), 3, 4), "friday");
    }

    #[test]
    fn next_weekday_delta() {
        assert_eq!(agenda_day_delta("friday", 3, 4, 3, false), Some(2));
        assert_eq!(agenda_day_delta("wednesday", 3, 4, 3, false), Some(0));
        assert_eq!(agenda_day_delta("wednesday", 3, 4, 3, true), Some(7));
        assert_eq!(agenda_day_delta("someday", 3, 4, 3, false), None);
        assert_eq!(agenda_time_parts("9:05"), Some((9, 5)));
        assert_eq!(agenda_time_parts("24:00"), None);
        assert_eq!(agenda_time_parts("9am"), None);
    }

    #[test]
    fn add_edit_remove_round_trip() {
        let added = run_schedule(
            Agenda::new(),
            &args(json!({"do": "add", "task": "gym", "time": "9am"})),
            &ctx(),
        );
        assert!(added.result.ok && added.write);
        assert_eq!(added.sort_day.as_deref(), Some("wednesday"));
        assert_eq!(
            added.result.summary,
            "Added 'gym' at 09:00 to your wednesday schedule."
        );
        let edited = run_schedule(
            added.data,
            &args(json!({"do": "edit", "match": "GYM", "new_time": "7pm"})),
            &ctx(),
        );
        assert_eq!(edited.result.summary, "Updated 'gym' to 19:00.");
        let removed = run_schedule(
            edited.data,
            &args(json!({"do": "remove", "task": "gym"})),
            &ctx(),
        );
        assert_eq!(removed.result.summary, "Removed 'gym' from wednesday.");
        assert!(removed.result.item.is_some());
        let gone = run_schedule(
            removed.data,
            &args(json!({"do": "remove", "task": "gym"})),
            &ctx(),
        );
        assert!(!gone.result.ok && !gone.write);
    }

    #[test]
    fn edit_without_changes_and_unknown_actions_refuse() {
        let first = run_schedule(
            Agenda::new(),
            &args(json!({"do": "add", "task": "a"})),
            &ctx(),
        );
        let edit = run_schedule(
            first.data,
            &args(json!({"do": "edit", "match": "a"})),
            &ctx(),
        );
        // `task` falls back to `match`'s sibling only when given; none here.
        assert_eq!(
            edit.result.summary,
            "Tell me the new time or task for that item."
        );
        let odd = run_schedule(edit.data, &args(json!({"do": "dance"})), &ctx());
        assert_eq!(odd.result.summary, "Unknown schedule action 'dance'.");
        // An alias is just another unknown action: the tool declares the set.
        let alias = run_schedule(
            odd.data,
            &args(json!({"do": "create", "task": "b"})),
            &ctx(),
        );
        assert!(!alias.result.ok && !alias.write);
    }

    #[test]
    fn a_day_that_is_no_weekday_is_refused_not_hidden() {
        // "someday" used to be filed under its own key, which no panel ever reads.
        let out = run_schedule(
            Agenda::new(),
            &args(json!({"do": "add", "day": "next week", "task": "gym"})),
            &ctx(),
        );
        assert!(!out.result.ok && !out.write);
        assert!(out.data.is_empty());
        assert_eq!(
            out.result.summary,
            "The schedule is kept by day: today, tomorrow or a weekday."
        );
    }

    #[test]
    fn past_dates_are_pruned_and_undated_rows_stay() {
        let data: Agenda = serde_json::from_value(json!({
            "monday": [
                {"time": "09:00", "task": "old", "date": "2026-01-01"},
                {"time": "09:00", "task": "undated"},
                {"time": "09:00", "task": "future", "date": "2026-12-01"},
            ]
        }))
        .unwrap_or_default();
        let kept = prune_past(data, "2026-09-30");
        let tasks: Vec<_> = kept["monday"].iter().map(|i| i.task.as_str()).collect();
        assert_eq!(tasks, ["undated", "future"]);
    }

    #[test]
    fn today_marks_done_and_now() {
        let items = vec![
            HudItem {
                time: "08:00".into(),
                task: "a".into(),
                duration: Value::Null,
                done: None,
                now: None,
            },
            HudItem {
                time: "12:00".into(),
                task: "b".into(),
                duration: Value::Null,
                done: None,
                now: None,
            },
            HudItem {
                time: "".into(),
                task: "c".into(),
                duration: Value::Null,
                done: None,
                now: None,
            },
            HudItem {
                time: "18:00".into(),
                task: "d".into(),
                duration: Value::Null,
                done: None,
                now: None,
            },
        ];
        let out = mark_today(items, "10:00");
        assert_eq!(
            out.iter().map(|i| (i.done, i.now)).collect::<Vec<_>>(),
            [
                (Some(true), None),
                (None, Some(true)),
                (None, None),
                (None, None)
            ]
        );
    }

    #[test]
    fn calendar_receipts_attach_once() {
        let data = run_schedule(
            Agenda::new(),
            &args(json!({"do": "add", "task": "gym", "time": "9:00"})),
            &ctx(),
        )
        .data;
        let want = Expected {
            time: "09:00".into(),
            task: "gym".into(),
            date: Some("2026-09-30".into()),
        };
        let done = attach_receipt(data, "today", &want, Some(5.0), 3, 4);
        assert_eq!(done.status, Receipt::Attached);
        let again = attach_receipt(done.data, "today", &want, Some(5.0), 3, 4);
        assert_eq!(again.status, Receipt::Already);
        let other = attach_receipt(again.data, "today", &want, Some(6.0), 3, 4);
        assert_eq!(other.status, Receipt::Conflict);
        assert_eq!(
            attach_receipt(other.data, "today", &want, Some(-1.0), 3, 4).status,
            Receipt::Refused
        );
    }
}
