//! Named routines: day specs, which are due, the native alarm list, name matching,
//! and the merge of routine changes with the PC. Port of the pure parts of
//! `src/brain/schedule/routines.ts`.
//!
//! A routine is only saved text. Running it hands that text to an ordinary brain turn,
//! so every step still goes through the tool dispatcher (ARCHITECTURE §3) — nothing here
//! executes anything. Storage, the 30 s tick, the native alarm calls and the tombstone
//! store stay in TypeScript; the lists and maps they hold are passed in and the new
//! ones returned.

use super::plan;
use super::{
    clamp_trimmed, clock_time, day_name, js_number, js_number_of, js_string_of, lenient_number,
    lenient_string, lenient_text, truthy, DAY_NAMES, WEEKDAYS,
};
use crate::bridge::{run, CoreError};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Monday-first `getDay()` order, for listing days.
const MONDAY_FIRST: [u8; 7] = [1, 2, 3, 4, 5, 6, 0];
/// How long a tombstone is kept (ms).
const TOMBSTONE_TTL_MS: f64 = 90.0 * 86_400_000.0;

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    let a = args.clone();
    Some(match name {
        "parse_days" => run(a, |(spec,): (String,)| parse_days(&spec)),
        "days_spec" => run(a, |(codes,): (Vec<String>,)| days_spec(&codes)),
        "routine_alarms" => run(a, |(list,): (Vec<Routine>,)| routine_alarms(&list)),
        "home_routines" => run(a, |(list,): (Vec<Routine>,)| home_routines(&list)),
        "routine_when" => run(a, |(r,): (When,)| routine_when(&r)),
        "resolve_routine" => run(a, |(names, query): (Vec<String>, String)| {
            resolve(&names, &query)
        }),
        "add_routine" => run(a, |(list, input, now): (Vec<Routine>, AddInput, f64)| {
            add_routine(list, &input, now)
        }),
        "edit_slot" => run(
            a,
            |(names, name, was): (Vec<String>, String, Option<String>)| {
                edit_slot(&names, &name, was.as_deref())
            },
        ),
        "finish_edit" => run(a, |(list, at, routine): (Vec<Routine>, usize, Routine)| {
            finish_edit(list, at, routine)
        }),
        "describe_routines" => run(a, |(list,): (Vec<Routine>,)| describe_routines(&list)),
        "routines_prompt_hint" => run(a, |(names,): (Vec<String>,)| routines_prompt_hint(&names)),
        "routine_turn" => run(a, |(name, prompt): (String, String)| {
            routine_turn(&name, &prompt)
        }),
        "due_routines" => run(a, |(list, clock, catch_up): (Vec<Routine>, Clock, f64)| {
            due_routines(&list, &clock, catch_up)
        }),
        "routine_due_day" => run(a, |(r, clock, catch_up): (Routine, Clock, f64)| {
            due_day(&r, &clock, catch_up).map(str::to_owned)
        }),
        "routine_key" => run(a, |(name,): (String,)| routine_key(&name)),
        "routine_changes" => run(
            a,
            |(list, gone, since, starters): (Vec<Routine>, Tombstones, f64, Vec<Routine>)| {
                routine_changes(&list, &gone, since, &starters)
            },
        ),
        "apply_routine_changes" => run(
            a,
            |(list, gone, entries, starters): (
                Vec<Routine>,
                Tombstones,
                Vec<Value>,
                Vec<Routine>,
            )| { apply_routine_changes(list, gone, &entries, &starters) },
        ),
        "mark_gone" => run(
            a,
            |(gone, keys, at, now): (Tombstones, Vec<String>, f64, f64)| {
                mark_gone(gone, &keys, at, now)
            },
        ),
        "with_starters" => run(a, |(list, starters): (Vec<Routine>, Vec<Routine>)| {
            with_starters(list, &starters)
        }),
        "timed_note" => run(
            a,
            |(time, reply, catch_up): (Option<String>, Option<Reply>, f64)| {
                timed_note(time.as_deref(), reply.as_ref(), catch_up)
            },
        ),
        _ => return None,
    })
}

/// A saved routine. Extra stored fields ride along in `extra` so saving never drops
/// what a newer build wrote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub name: String,
    /// The steps, in plain English — becomes the user turn when the routine runs.
    #[serde(default, deserialize_with = "lenient_text")]
    pub prompt: String,
    /// `HH:MM`, or absent for a routine that only runs when asked.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_string"
    )]
    pub time: Option<String>,
    /// "daily" | "weekdays" | "weekends" | "mon,wed,fri".
    #[serde(default, deserialize_with = "lenient_text")]
    pub days: String,
    /// Local date (`YYYY-MM-DD`) it last ran, so it fires once a day.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_string"
    )]
    pub last_run: Option<String>,
    /// "home": runs when the phone gets home instead of at a time.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_string"
    )]
    pub trigger: Option<String>,
    /// When it was last saved (ms) — the newest edit wins a sync.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_number"
    )]
    pub updated_at: Option<f64>,
    /// The device whose clock fires it when timed ("phone" | "pc"); absent = this phone.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_string"
    )]
    pub origin: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The extra field a routine keeps its briefing switch in.
const BRIEF: &str = "brief";
/// The extra field a routine keeps its "run with JARVIS closed" switch in (F2).
const BACKGROUND: &str = "background";

impl Routine {
    fn is_pc(&self) -> bool {
        self.origin.as_deref() == Some("pc")
    }
    /// The time, when there is one (an empty string counts as none).
    fn timed(&self) -> Option<&str> {
        self.time.as_deref().filter(|t| !t.is_empty())
    }
    /// The user asked for a read-only briefing in its notification. Kept in the routine's
    /// extra fields (a `brief: true`), so a store or PC that doesn't know it passes it on.
    fn brief(&self) -> bool {
        self.extra
            .get(BRIEF)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }
    /// The user asked for it to run by itself at its time, with JARVIS closed
    /// (MASTERPLAN F2). Kept in the extra fields like [`Routine::brief`]. Only the
    /// routine form sets it.
    fn background(&self) -> bool {
        self.extra
            .get(BACKGROUND)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }
    /// The plan the phone's native runner takes for it: switched on, timed, this
    /// phone's, and its words compile ([`plan::compile_routine`]). `None` = tap-to-run.
    fn native_plan(&self) -> Option<Value> {
        if !self.background() || self.is_pc() || self.timed().is_none() {
            return None;
        }
        plan::compile_routine(&self.prompt)
    }
    /// The words the phone's background turn plans with the model, for a routine switched
    /// to run with JARVIS closed whose words don't compile to a plan. `None` otherwise.
    fn background_turn(&self) -> Option<String> {
        if !self.background() || self.is_pc() || self.timed().is_none() {
            return None;
        }
        let words = js::trim(&self.prompt);
        if words.is_empty() || self.native_plan().is_some() {
            return None;
        }
        Some(js::utf16_slice(words, 0, 1000))
    }
}

/// Tombstones as `[key, removed-at ms]` pairs, in the order the store holds them.
pub type Tombstones = Vec<(String, f64)>;

/// `getDay()` indexes (0 = Sunday, ascending) a day spec covers, or `None` when the
/// spec isn't understood. The form reads a saved spec back into its day picker with it.
pub fn parse_days(spec: &str) -> Option<Vec<u8>> {
    let s = js::trim(spec).to_lowercase();
    match s.as_str() {
        "" | "daily" | "everyday" | "every day" => return Some((0..7).collect()),
        "weekdays" => return Some(vec![1, 2, 3, 4, 5]),
        "weekends" => return Some(vec![0, 6]),
        _ => {}
    }
    let mut out: Vec<u8> = Vec::new();
    for part in s
        .split(|c: char| c == ',' || js::is_js_space(c))
        .filter(|p| !p.is_empty())
    {
        // DAY_NAMES is Monday first; a stored day is a `getDay()` number (0 = Sunday).
        let idx = DAY_NAMES
            .iter()
            .position(|d| js::utf16_len(part) >= 3 && d.starts_with(part))?;
        out.push(u8::try_from((idx + 1) % 7).ok()?);
    }
    out.sort_unstable();
    out.dedup();
    (!out.is_empty()).then_some(out)
}

fn covers(days: &str, day: u8) -> bool {
    parse_days(days).is_some_and(|set| set.contains(&day))
}

/// A timed routine in the shape `RoutineAlarms.kt` takes.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Alarm {
    pub name: String,
    pub hour: f64,
    pub minute: f64,
    pub days: Vec<u8>,
    pub last_run: String,
    /// A read-only briefing in its notification (`RoutineBrief.kt`, MASTERPLAN F1).
    pub brief: bool,
    /// The typed plan `PlanRunner.kt` runs at its time with JARVIS closed (F2), when the
    /// user switched that on and its words compile. Absent: the usual tap-to-run notice.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<Value>,
    /// The routine's words for a background turn (`BackgroundTurn.kt`, MASTERPLAN idea 1):
    /// switched to run with JARVIS closed, but its words need the model, so no typed plan
    /// compiled. The phone plans them with the core's strict planner at its time; what it
    /// can't do there goes back to the tap-to-run notice. Absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn: Option<String>,
}

/// The timed routines for the native alarm scheduler. The PC's are left out: its clock
/// fires them.
pub fn routine_alarms(list: &[Routine]) -> Vec<Alarm> {
    list.iter()
        .filter(|r| !r.is_pc())
        .filter_map(|r| {
            let time = r.timed()?;
            let days = parse_days(&r.days)?;
            Some(Alarm {
                name: r.name.clone(),
                hour: js_number(&js::utf16_slice(time, 0, 2)),
                minute: js_number(&js::utf16_slice(time, 3, usize::MAX)),
                days,
                last_run: r.last_run.clone().unwrap_or_default(),
                brief: r.brief(),
                plan: r.native_plan(),
                turn: r.background_turn(),
            })
        })
        .collect()
}

/// A "when I get home" routine as `ArrivalWatcher.kt` takes it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeRoutine {
    pub name: String,
    pub last_run: String,
}

/// The "when I get home" routines this phone watches for (not the PC's), with the day
/// each last ran, so a second arrival that day doesn't post a notification that does
/// nothing when tapped.
pub fn home_routines(list: &[Routine]) -> Vec<HomeRoutine> {
    list.iter()
        .filter(|r| r.trigger.as_deref() == Some("home") && !r.is_pc())
        .map(|r| HomeRoutine {
            name: r.name.clone(),
            last_run: r.last_run.clone().unwrap_or_default(),
        })
        .collect()
}

/// The fields [`routine_when`] reads.
#[derive(Debug, Deserialize)]
pub struct When {
    #[serde(default, deserialize_with = "lenient_string")]
    time: Option<String>,
    #[serde(default, deserialize_with = "lenient_text")]
    days: String,
    #[serde(default, deserialize_with = "lenient_string")]
    origin: Option<String>,
    #[serde(default, deserialize_with = "lenient_string")]
    trigger: Option<String>,
}

/// When a routine runs, in words for the screen: "When you ask", "Every day at 08:00",
/// "Mon, Wed, Fri at 18:30". Reads days with the same parser that schedules them.
pub fn routine_when(r: &When) -> String {
    if r.trigger.as_deref() == Some("home") {
        return "When you get home".to_owned();
    }
    let Some(time) = r.time.as_deref().filter(|t| !t.is_empty()) else {
        return "When you ask".to_owned();
    };
    let spec = if r.days.is_empty() { "daily" } else { &r.days };
    let s = js::trim(spec).to_lowercase();
    let set = parse_days(&s);
    let days = match set {
        None => "Every day".to_owned(),
        Some(ref set) if set.len() == 7 => "Every day".to_owned(),
        Some(_) if s == "weekdays" => "Weekdays".to_owned(),
        Some(_) if s == "weekends" => "Weekends".to_owned(),
        Some(set) => MONDAY_FIRST
            .iter()
            .filter(|i| set.contains(i))
            .map(|i| day_name(*i))
            .map(capitalised_short)
            .collect::<Vec<_>>()
            .join(", "),
    };
    let on_pc = if r.origin.as_deref() == Some("pc") {
        " (on your PC)"
    } else {
        ""
    };
    format!("{days} at {time}{on_pc}")
}

/// "monday" → "Mon".
fn capitalised_short(day: &str) -> String {
    let mut chars = day.chars();
    let first: String = chars
        .next()
        .map(|c| c.to_uppercase().to_string())
        .unwrap_or_default();
    format!("{first}{}", chars.take(2).collect::<String>())
}

/// A name lookup's answer: the index of the one routine it names, or why not.
#[derive(Debug, Serialize, PartialEq)]
pub struct Resolved {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Exact name wins; otherwise a substring is only accepted when it names one routine.
pub fn resolve(names: &[String], query: &str) -> Resolved {
    let err = |e: String| Resolved {
        hit: None,
        error: Some(e),
    };
    let q = js::trim(query).to_lowercase();
    if q.is_empty() {
        return err("Which routine, sir?".to_owned());
    }
    let lower: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
    let exact: Vec<usize> = (0..names.len())
        .filter(|i| lower.get(*i).is_some_and(|n| *n == q))
        .collect();
    let hits = if exact.is_empty() {
        (0..names.len())
            .filter(|i| lower.get(*i).is_some_and(|n| n.contains(&q)))
            .collect()
    } else {
        exact
    };
    match hits.as_slice() {
        [] => err(format!("I don't have a routine matching “{query}”.")),
        [one] => Resolved {
            hit: Some(*one),
            error: None,
        },
        many => {
            let quoted: Vec<String> = many
                .iter()
                .filter_map(|i| names.get(*i))
                .map(|n| format!("“{n}”"))
                .collect();
            err(format!(
                "“{query}” matches {} routines ({}). Tell me the exact name.",
                many.len(),
                quoted.join(", ")
            ))
        }
    }
}

/// What the user (or the model) asked to save: typed values, as the tool and the
/// routine form give them.
#[derive(Debug, Deserialize)]
pub struct AddInput {
    pub name: String,
    pub prompt: String,
    /// `HH:MM`, to run it at a time of day.
    #[serde(default)]
    pub time: Option<String>,
    /// Weekday codes ([`WEEKDAYS`]); none = every day.
    #[serde(default)]
    pub days: Vec<String>,
    /// Run it on getting home instead of at a time.
    #[serde(default)]
    pub at_home: bool,
    /// Fill its notification in with a read-only briefing (the routine form's switch).
    /// Absent: an edit keeps what the routine had (a spoken edit doesn't know it).
    #[serde(default)]
    pub brief: Option<bool>,
    /// Run it by itself at its time with JARVIS closed, when its words compile to a plan
    /// (the routine form's switch, F2). Absent keeps what it was, as for `brief`.
    #[serde(default)]
    pub background: Option<bool>,
}

/// A `days` list as the tools declare it (weekday codes, [`WEEKDAYS`]) → the stored
/// spec that [`parse_days`], the native alarm scheduler and the PC's sync read: "daily",
/// "weekdays", "weekends" or codes Monday first ("mon,wed,fri"). No days → "", which
/// each caller reads its own way (a routine runs every day, an alarm rings once).
pub fn days_spec(codes: &[String]) -> String {
    let picked: Vec<&str> = WEEKDAYS
        .iter()
        .copied()
        .filter(|d| codes.iter().any(|c| c == d))
        .collect();
    match picked.as_slice() {
        [] => String::new(),
        all if all.len() == WEEKDAYS.len() => "daily".to_owned(),
        ["mon", "tue", "wed", "thu", "fri"] => "weekdays".to_owned(),
        ["sat", "sun"] => "weekends".to_owned(),
        _ => picked.join(","),
    }
}

/// The result of [`add_routine`].
#[derive(Debug, Serialize)]
pub struct Added {
    pub ok: bool,
    pub summary: String,
    /// The routine as it should now be stored (only when `ok`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routine: Option<Routine>,
    /// The whole list with it saved, replacing any routine of the same name (only when `ok`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list: Option<Vec<Routine>>,
}

fn refused(summary: String) -> Added {
    Added {
        ok: false,
        summary,
        routine: None,
        list: None,
    }
}

/// Validate and build a routine, replacing a same-named one in `before`. Bad input is
/// refused with what to say; nothing is saved here.
pub fn add_routine(before: Vec<Routine>, input: &AddInput, now_ms: f64) -> Added {
    let name = clamp_trimmed(&input.name, 60);
    let prompt = clamp_trimmed(&input.prompt, 600);
    if name.is_empty() {
        return refused("What should I call this routine?".to_owned());
    }
    if prompt.is_empty() {
        return refused("What should the routine do?".to_owned());
    }
    let days = match days_spec(&input.days) {
        spec if spec.is_empty() => "daily".to_owned(),
        spec => spec,
    };
    let raw_time = js::trim(input.time.as_deref().unwrap_or(""));
    let home = input.at_home;
    let mut time: Option<String> = None;
    if !raw_time.is_empty() && !home {
        let Some((hour, minute)) = clock_time(raw_time) else {
            return refused(format!("“{raw_time}” isn't a 24-hour time (HH:MM)."));
        };
        time = Some(format!("{hour:02}:{minute:02}"));
    }
    let key = name.to_lowercase();
    let mut list = before;
    let prev = list
        .iter()
        .position(|r| r.name.to_lowercase() == key)
        .map(|i| list.remove(i));
    // Only a timed routine has a notice of its own to fill in at its time.
    let brief = time.is_some()
        && input
            .brief
            .unwrap_or_else(|| prev.as_ref().is_some_and(Routine::brief));
    let background = time.is_some()
        && input
            .background
            .unwrap_or_else(|| prev.as_ref().is_some_and(Routine::background));
    let origin = if home {
        "phone".to_owned()
    } else {
        // Only the phone knows it got home; otherwise an edit keeps the old owner.
        prev.and_then(|p| p.origin)
            .unwrap_or_else(|| "phone".to_owned())
    };
    let mut extra = Map::new();
    if brief {
        extra.insert(BRIEF.to_owned(), Value::Bool(true));
    }
    if background {
        extra.insert(BACKGROUND.to_owned(), Value::Bool(true));
    }
    let routine = Routine {
        name: name.clone(),
        prompt,
        time: time.clone(),
        days: days.clone(),
        last_run: None,
        trigger: home.then(|| "home".to_owned()),
        updated_at: Some(now_ms),
        origin: Some(origin),
        extra,
    };
    list.push(routine.clone());
    let summary = if home {
        format!("Saved “{name}” for when you get home: when the phone joins your home Wi-Fi I'll post a notification, and tapping it runs it. I learn which Wi-Fi is home when your TV or PC answers on it. Say “run {name}” to run it any time.")
    } else if let Some(t) = time {
        format!("Saved “{name}” for {t} ({days}). Say “run {name}” to run it any time.")
    } else {
        format!("Saved “{name}”. Say “run {name}” to run it.")
    };
    Added {
        ok: true,
        summary,
        routine: Some(routine),
        list: Some(list),
    }
}

/// Where an on-screen save lands.
#[derive(Debug, Serialize)]
pub struct Slot {
    /// Index of the routine being edited (`was`), if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<usize>,
    /// Another routine already has the typed name; the message to show.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate: Option<String>,
}

fn name_key(s: &str) -> String {
    clamp_trimmed(s, 60).to_lowercase()
}

/// The on-screen form's save, before saving. Unlike a spoken "make a routine…" it won't
/// overwrite a DIFFERENT routine that already has the typed name. `was` is the old name
/// of the routine being edited.
pub fn edit_slot(names: &[String], name: &str, was: Option<&str>) -> Slot {
    let at = was.and_then(|w| names.iter().position(|n| name_key(n) == name_key(w)));
    let wanted = name_key(name);
    let clash = names
        .iter()
        .enumerate()
        .any(|(i, n)| Some(i) != at && name_key(n) == wanted);
    Slot {
        at,
        duplicate: clash.then(|| {
            format!(
                "You already have a routine called “{}”. Edit that one, or pick another name.",
                js::trim(name)
            )
        }),
    }
}

/// The result of [`finish_edit`].
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Edited {
    pub routine: Routine,
    pub list: Vec<Routine>,
    /// The old name's key, when the edit renamed the routine and it must be tombstoned.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gone_key: Option<String>,
}

/// An edit keeps the routine's place in the list and today's run, so changing the steps
/// of a routine that already ran doesn't run it again, and one re-timed later today
/// waits for tomorrow. `list` is the list from BEFORE the add, so this also drops the
/// old name; `at` is the edited routine's index in it.
pub fn finish_edit(mut list: Vec<Routine>, at: usize, mut routine: Routine) -> Edited {
    let Some(old) = list.get(at) else {
        return Edited {
            routine,
            list,
            gone_key: None,
        };
    };
    if old.last_run.as_deref().is_some_and(|d| !d.is_empty()) {
        routine.last_run.clone_from(&old.last_run);
    }
    routine.origin = Some(old.origin.clone().unwrap_or_else(|| "phone".to_owned()));
    let gone_key = (name_key(&old.name) != name_key(&routine.name)).then(|| routine_key(&old.name));
    if let Some(slot) = list.get_mut(at) {
        *slot = routine.clone();
    }
    Edited {
        routine,
        list,
        gone_key,
    }
}

/// The spoken list of routines.
pub fn describe_routines(list: &[Routine]) -> String {
    if list.is_empty() {
        return "You haven't saved any routines yet.".to_owned();
    }
    let lines: Vec<String> = list
        .iter()
        .map(|r| match r.timed() {
            Some(t) => format!("{} ({t}, {})", r.name, r.days),
            None => r.name.clone(),
        })
        .collect();
    format!("Your routines: {}.", lines.join("; "))
}

/// Lets "movie night" on its own run the routine — without the names in the prompt the
/// model can't tell a routine from an ordinary request. Names are the user's own text.
pub fn routines_prompt_hint(names: &[String]) -> String {
    if names.is_empty() {
        return String::new();
    }
    let quoted: Vec<String> = names.iter().map(|n| format!("“{n}”")).collect();
    format!(
        "SAVED ROUTINES\nThe user's routines: {}. When the user says a routine's name on its own or asks to run one, call manage_routine with action 'run' and that name.",
        quoted.join(", ")
    )
}

/// The turn a run hands the brain.
pub fn routine_turn(name: &str, prompt: &str) -> String {
    format!("Run my routine “{name}”. Do these now with your tools, in order, and tell me what actually happened: {prompt}")
}

/// The phone's clock: local dates, minutes since local midnight, the local `getDay()` and
/// the time in ms.
#[derive(Debug, Clone, Deserialize)]
pub struct Clock {
    pub today: String,
    pub yesterday: String,
    pub minutes: f64,
    pub day: u8,
    pub now: f64,
}

/// The day whose run of `r` is due now: its time has come, within `catch_up_min` after it,
/// and that day's run hasn't happened. After midnight that can be yesterday's: 23:30 caught
/// up at 00:20 goes by yesterday's weekday and counts as yesterday's run, or tonight's
/// would be skipped. Not for a routine saved since: that one never missed it.
pub fn due_day<'a>(r: &Routine, clock: &'a Clock, catch_up_min: f64) -> Option<&'a str> {
    let time = r.timed()?;
    let due = js_number(&js::utf16_slice(time, 0, 2)) * 60.0
        + js_number(&js::utf16_slice(time, 3, usize::MAX));
    let open = |minutes: f64| minutes >= due && minutes < due + catch_up_min;
    let ran = r.last_run.as_deref().unwrap_or_default();
    if open(clock.minutes) && ran != clock.today && covers(&r.days, clock.day) {
        return Some(&clock.today);
    }
    let minutes = clock.minutes + 24.0 * 60.0; // since yesterday's midnight
    let was_due_at = clock.now - (minutes - due) * 60_000.0;
    (open(minutes)
        && ran < clock.yesterday.as_str()
        && covers(&r.days, (clock.day + 6) % 7)
        && r.updated_at.unwrap_or(0.0) <= was_due_at)
        .then_some(clock.yesterday.as_str())
}

/// Indexes of the timed routines that are due now ([`due_day`]) and that JARVIS runs itself.
pub fn due_routines(list: &[Routine], clock: &Clock, catch_up_min: f64) -> Vec<usize> {
    list.iter()
        .enumerate()
        .filter(|(_, r)| {
            if r.is_pc() {
                return false; // the PC's clock fires it
            }
            if r.native_plan().is_some() || r.background_turn().is_some() {
                // The phone fires it (F2's plan runner, or a background turn), never a
                // second time here; what the phone can't do comes back as the tap notice.
                return false;
            }
            due_day(r, clock, catch_up_min).is_some()
        })
        .map(|(i, _)| i)
        .collect()
}

// ── One memory with the PC ──────────────────────────────────────────────────

/// A routine's identity across devices: its name, lower-cased, whitespace collapsed.
pub fn routine_key(name: &str) -> String {
    let lowered = js::trim(name).to_lowercase();
    let collapsed = js::re(r"\s+", "").replace_all(&lowered, " ");
    js::utf16_slice(&collapsed, 0, 60)
}

/// Record (`at` ≠ 0) or forget (`at` = 0) removals, dropping tombstones older than 90
/// days. `now` is the clock in ms.
pub fn mark_gone(mut gone: Tombstones, keys: &[String], at: f64, now: f64) -> Tombstones {
    for key in keys.iter().filter(|k| !k.is_empty()) {
        let slot = gone.iter().position(|(k, _)| k == key);
        if at != 0.0 {
            match slot.and_then(|i| gone.get_mut(i)) {
                Some(entry) => entry.1 = entry.1.max(at),
                None => gone.push((key.clone(), at)),
            }
        } else if let Some(i) = slot {
            gone.remove(i);
        }
    }
    let cutoff = now - TOMBSTONE_TTL_MS;
    gone.retain(|(_, t)| *t >= cutoff);
    gone
}

/// One routine as both devices send it: days as "daily" or "mon,wed,fri".
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Synced {
    pub key: String,
    pub ts: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}

fn days_out(days: &str) -> String {
    match parse_days(days) {
        Some(set) if set.len() < 7 => MONDAY_FIRST
            .iter()
            .filter(|i| set.contains(i))
            .filter_map(|i| WEEKDAYS.get((usize::from(*i) + 6) % 7))
            .copied()
            .collect::<Vec<_>>()
            .join(","),
        _ => "daily".to_owned(),
    }
}

/// A routine's change time. One saved before syncing existed counts as very old, and a
/// starter nobody edited isn't sent at all (the PC has its own).
fn changed_at(r: &Routine, starters: &[Routine]) -> f64 {
    if let Some(at) = r.updated_at.filter(|t| *t != 0.0 && !t.is_nan()) {
        return at;
    }
    let untouched_starter = starters
        .iter()
        .find(|s| s.name == r.name)
        .is_some_and(|s| s.prompt == r.prompt);
    if untouched_starter {
        0.0
    } else {
        1.0
    }
}

/// Routines added, changed or removed here since `since` (ms; inclusive — a repeat is
/// harmless).
pub fn routine_changes(
    list: &[Routine],
    gone: &Tombstones,
    since: f64,
    starters: &[Routine],
) -> Vec<Synced> {
    let mut out = Vec::new();
    for r in list {
        let ts = changed_at(r, starters);
        if ts == 0.0 || ts < since {
            continue;
        }
        out.push(Synced {
            key: routine_key(&r.name),
            ts,
            deleted: None,
            name: Some(r.name.clone()),
            prompt: Some(r.prompt.clone()),
            time: Some(r.time.clone().unwrap_or_default()),
            days: Some(days_out(&r.days)),
            trigger: r.trigger.clone().filter(|t| !t.is_empty()),
            origin: Some(r.origin.clone().unwrap_or_else(|| "phone".to_owned())),
        });
    }
    for (key, ts) in gone {
        if *ts >= since {
            out.push(Synced {
                key: key.clone(),
                ts: *ts,
                deleted: Some(true),
                name: None,
                prompt: None,
                time: None,
                days: None,
                trigger: None,
                origin: None,
            });
        }
    }
    out
}

/// Seed the starter routines once: add the ones whose name isn't already taken.
pub fn with_starters(mut list: Vec<Routine>, starters: &[Routine]) -> Vec<Routine> {
    let have: Vec<String> = list.iter().map(|r| r.name.to_lowercase()).collect();
    list.extend(starters.iter().filter(|r| !have.contains(&r.name)).cloned());
    list
}

/// What [`apply_routine_changes`] leaves behind.
#[derive(Debug, Serialize)]
pub struct Applied {
    pub list: Vec<Routine>,
    pub gone: Tombstones,
    pub changed: bool,
}

/// Merge the PC's routine changes in, newest wins. `entries` come from the wire, so
/// every field is checked as the TypeScript did (at most 1000 are read).
pub fn apply_routine_changes(
    mut list: Vec<Routine>,
    mut gone: Tombstones,
    entries: &[Value],
    starters: &[Routine],
) -> Applied {
    let mut changed = false;
    for entry in entries.iter().take(1000) {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(Value::String(raw_key)) = obj.get("key") else {
            continue;
        };
        let ts = js_number_of(obj.get("ts"));
        if ts.is_nan() || ts <= 0.0 {
            continue;
        }
        let key = routine_key(raw_key);
        let at = list.iter().position(|r| routine_key(&r.name) == key);
        let local = at.and_then(|i| list.get(i));
        if local.is_some_and(|l| changed_at(l, starters) >= ts) {
            continue;
        }
        let known = gone.iter().position(|(k, _)| *k == key);
        if truthy(obj.get("deleted")) {
            if let Some(i) = at {
                list.remove(i);
                changed = true;
            }
            match known.and_then(|i| gone.get_mut(i)) {
                Some(g) => g.1 = g.1.max(ts),
                None => gone.push((key, ts)),
            }
            continue;
        }
        let tombstone = known.and_then(|i| gone.get(i)).map_or(0.0, |g| g.1);
        if local.is_none() && tombstone >= ts {
            continue;
        }
        let Some(next) = incoming(obj, ts, local) else {
            continue;
        };
        match at.and_then(|i| list.get_mut(i)) {
            Some(slot) => *slot = next,
            None => list.push(next),
        }
        gone.retain(|(k, _)| *k != key);
        changed = true;
    }
    Applied {
        list,
        gone,
        changed,
    }
}

/// The routine an incoming entry describes, or `None` when it's unusable.
fn incoming(obj: &Map<String, Value>, ts: f64, local: Option<&Routine>) -> Option<Routine> {
    let name = clamp_trimmed(&js_string_of(obj.get("name")), 60);
    let prompt = clamp_trimmed(&js_string_of(obj.get("prompt")), 2000);
    let days = match obj.get("days") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => return None,
    };
    if name.is_empty() || prompt.is_empty() {
        return None;
    }
    parse_days(if obj.get("days").is_none_or(Value::is_null) {
        "daily"
    } else {
        &days
    })?;
    let time = match obj.get("time") {
        Some(Value::String(t)) if js::test(r"^\d{2}:\d{2}$", "", t) => Some(t.clone()),
        _ => None,
    };
    let origin = match obj.get("origin") {
        Some(Value::String(o)) if o == "pc" => "pc",
        _ => "phone",
    };
    Some(Routine {
        name,
        prompt,
        days: if days.is_empty() {
            "daily".to_owned()
        } else {
            days
        },
        time,
        trigger: matches!(obj.get("trigger"), Some(Value::String(t)) if t == "home")
            .then(|| "home".to_owned()),
        updated_at: Some(ts),
        origin: Some(origin.to_owned()),
        last_run: local
            .and_then(|l| l.last_run.clone())
            .filter(|d| !d.is_empty()),
        extra: Map::new(),
    })
}

/// The native scheduler's reply to a save.
#[derive(Debug, Deserialize)]
pub struct Reply {
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    notifications: bool,
    #[serde(default)]
    exact: bool,
}

/// What a just-saved timed routine will really do, from the native scheduler's reply to
/// that save (`None` = no scheduler on this device), so it never promises a notification
/// the phone can't post.
pub fn timed_note(time: Option<&str>, reply: Option<&Reply>, catch_up_min: f64) -> String {
    let at = time.unwrap_or("undefined");
    if let Some(r) = reply.filter(|r| r.ok && r.notifications) {
        let held = if r.exact {
            ""
        } else {
            " (Android may hold it a few minutes)"
        };
        return format!("At {at} I'll post a notification{held}; tap it and I'll run the routine.");
    }
    let why = if reply.is_some_and(|r| r.ok) {
        "notifications are off for JARVIS"
    } else {
        "I can't schedule it on this device"
    };
    format!(
        "It runs while JARVIS is open, or when you open me within {} hours after — {why}.",
        catch_up_min / 60.0
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn routine(name: &str, time: Option<&str>, days: &str) -> Routine {
        Routine {
            name: name.into(),
            prompt: "do it".into(),
            time: time.map(Into::into),
            days: days.into(),
            last_run: None,
            trigger: None,
            updated_at: None,
            origin: None,
            extra: Map::new(),
        }
    }

    fn input(v: Value) -> AddInput {
        serde_json::from_value(v).unwrap_or_else(|_| AddInput {
            name: String::new(),
            prompt: String::new(),
            time: None,
            days: Vec::new(),
            at_home: false,
            brief: None,
            background: None,
        })
    }

    #[test]
    fn day_lists_become_the_stored_spec() {
        let spec =
            |codes: &[&str]| days_spec(&codes.iter().map(|c| (*c).to_owned()).collect::<Vec<_>>());
        assert_eq!(spec(&[]), "");
        assert_eq!(spec(&WEEKDAYS), "daily");
        assert_eq!(spec(&["fri", "mon", "tue", "wed", "thu"]), "weekdays");
        assert_eq!(spec(&["sun", "sat"]), "weekends");
        assert_eq!(spec(&["fri", "mon", "wed", "mon"]), "mon,wed,fri");
        // Only the declared codes count: anything else is no day.
        assert_eq!(spec(&["monday", "Mon"]), "");
        // What it writes, the stored-spec reader reads back.
        assert_eq!(
            parse_days(&spec(&["fri", "mon", "wed"])),
            Some(vec![1, 3, 5])
        );
    }

    #[test]
    fn day_specs_parse() {
        assert_eq!(parse_days("daily"), Some((0..7).collect()));
        assert_eq!(parse_days(" Weekdays "), Some(vec![1, 2, 3, 4, 5]));
        assert_eq!(parse_days("sun,sat"), Some(vec![0, 6]));
        assert_eq!(parse_days("mon wednesday"), Some(vec![1, 3]));
        assert_eq!(parse_days("someday"), None);
        assert_eq!(parse_days("mo"), None);
    }

    #[test]
    fn alarms_skip_untimed_and_pc_routines() {
        let mut pc = routine("p", Some("09:00"), "daily");
        pc.origin = Some("pc".into());
        let list = vec![
            routine("a", Some("18:05"), "sun,sat"),
            routine("b", None, "daily"),
            pc,
        ];
        let alarms = routine_alarms(&list);
        assert_eq!(alarms.len(), 1);
        assert_eq!(
            serde_json::to_value(&alarms).ok(),
            Some(
                json!([{"name":"a","hour":18.0,"minute":5.0,"days":[0,6],"lastRun":"","brief":false}])
            )
        );
    }

    #[test]
    fn briefing_switch_rides_in_extra_and_reaches_the_alarm() {
        let base = json!({"name": "Morning", "prompt": "weather and agenda", "time": "07:30"});
        let mut on = base.clone();
        on["brief"] = json!(true);
        let saved = add_routine(Vec::new(), &input(on), 1.0);
        let list = saved.list.unwrap_or_default();
        assert_eq!(list[0].extra.get("brief"), Some(&json!(true)));
        assert!(routine_alarms(&list)[0].brief);
        // A spoken edit doesn't know the switch: it keeps it.
        let kept = add_routine(list.clone(), &input(base.clone()), 2.0)
            .list
            .unwrap_or_default();
        assert!(routine_alarms(&kept)[0].brief);
        // The form turning it off clears it.
        let mut off = base;
        off["brief"] = json!(false);
        let cleared = add_routine(kept, &input(off), 3.0).list.unwrap_or_default();
        assert!(cleared[0].extra.get("brief").is_none());
        assert!(!routine_alarms(&cleared)[0].brief);
        // An untimed or at-home routine has no notice of its own to brief in.
        let home = json!({"name": "Home", "prompt": "lights", "time": "07:30", "at_home": true, "brief": true});
        let saved = add_routine(Vec::new(), &input(home), 4.0);
        assert!(saved
            .routine
            .is_some_and(|r| r.extra.get("brief").is_none()));
    }

    #[test]
    fn background_switch_gives_the_alarm_a_plan_only_when_the_words_compile() {
        let base = json!({"name": "Bedtime", "prompt": "turn on do not disturb and set volume to 10", "time": "22:30"});
        let mut on = base.clone();
        on["background"] = json!(true);
        let list = add_routine(Vec::new(), &input(on.clone()), 1.0)
            .list
            .unwrap_or_default();
        assert_eq!(list[0].extra.get("background"), Some(&json!(true)));
        let alarm = &routine_alarms(&list)[0];
        assert_eq!(
            alarm.plan.as_ref().map(|p| p["steps"][0]["action"].clone()),
            Some(json!("dnd_on"))
        );
        // Off (the default): no plan, the usual tap-to-run notice.
        let plain = add_routine(Vec::new(), &input(base.clone()), 1.0)
            .list
            .unwrap_or_default();
        assert!(routine_alarms(&plain)[0].plan.is_none());
        assert!(
            serde_json::to_value(routine_alarms(&plain)).is_ok_and(|v| v[0].get("plan").is_none())
        );
        // A spoken edit keeps the switch; words that need the model leave no plan.
        let mut model = base.clone();
        model["prompt"] = json!("read me the news and turn on dnd");
        let kept = add_routine(list.clone(), &input(model), 2.0)
            .list
            .unwrap_or_default();
        assert_eq!(kept[0].extra.get("background"), Some(&json!(true)));
        assert!(routine_alarms(&kept)[0].plan.is_none());
        // Those words go to the phone's background turn instead, and only then.
        assert_eq!(
            routine_alarms(&kept)[0].turn.as_deref(),
            Some("read me the news and turn on dnd")
        );
        assert!(routine_alarms(&list)[0].turn.is_none());
        assert!(routine_alarms(&plain)[0].turn.is_none());
        assert!(
            serde_json::to_value(routine_alarms(&plain)).is_ok_and(|v| v[0].get("turn").is_none())
        );
        // No time: nothing fires it by itself.
        let mut untimed = on;
        untimed["time"] = json!("");
        let saved = add_routine(Vec::new(), &input(untimed), 3.0);
        assert!(saved
            .routine
            .is_some_and(|r| r.extra.get("background").is_none()));
    }

    #[test]
    fn a_routine_the_phone_runs_by_itself_is_never_due_here_too() {
        let mut r = routine("Bedtime", Some("22:30"), "daily");
        r.prompt = "turn on do not disturb".into();
        r.extra.insert("background".into(), json!(true));
        let at = clock("2026-12-12", "2026-12-13", 0, 22.0, 31.0);
        assert!(due_routines(&[r.clone()], &at, 120.0).is_empty());
        // Words the plan can't take: the phone's background turn fires it, so not here.
        r.prompt = "turn on dnd and tell me a joke".into();
        assert!(due_routines(&[r.clone()], &at, 120.0).is_empty());
        // The PC's own: its clock fires it, never the phone.
        let mut pc = r.clone();
        pc.origin = Some("pc".into());
        assert!(routine_alarms(&[pc]).is_empty());
        // Switched off: due as before.
        r.prompt = "turn on do not disturb".into();
        r.extra.remove("background");
        assert_eq!(due_routines(&[r], &at, 120.0), vec![0]);
    }

    #[test]
    fn when_in_words() {
        let w = |v: Value| {
            serde_json::from_value::<When>(v)
                .map(|w| routine_when(&w))
                .unwrap_or_default()
        };
        assert_eq!(w(json!({"days": "daily"})), "When you ask");
        assert_eq!(
            w(json!({"time": "08:00", "days": "daily"})),
            "Every day at 08:00"
        );
        assert_eq!(
            w(json!({"time": "08:00", "days": "weekdays"})),
            "Weekdays at 08:00"
        );
        assert_eq!(
            w(json!({"time": "18:30", "days": "mon,wed,fri", "origin": "pc"})),
            "Mon, Wed, Fri at 18:30 (on your PC)"
        );
        assert_eq!(
            w(json!({"trigger": "home", "days": "daily"})),
            "When you get home"
        );
    }

    #[test]
    fn names_resolve_exactly_or_uniquely() {
        let names = vec![
            "Movie night".to_owned(),
            "Movie morning".to_owned(),
            "Gym".to_owned(),
        ];
        assert_eq!(resolve(&names, "gym").hit, Some(2));
        assert_eq!(resolve(&names, "night").hit, Some(0));
        let both = resolve(&names, "movie");
        assert_eq!(both.hit, None);
        assert!(both.error.is_some_and(|e| e.contains("matches 2 routines")));
        assert_eq!(
            resolve(&names, " ").error.as_deref(),
            Some("Which routine, sir?")
        );
    }

    #[test]
    fn adding_validates_and_replaces() {
        let ok = add_routine(
            Vec::new(),
            &input(json!({"name": "Morning", "prompt": "news", "time": "8:00"})),
            5.0,
        );
        assert!(ok.ok);
        let saved = ok.routine.as_ref();
        assert_eq!(saved.and_then(|r| r.time.as_deref()), Some("08:00"));
        assert_eq!(saved.map(|r| r.days.as_str()), Some("daily"));
        for bad in [
            json!({"name": "", "prompt": "x"}),
            json!({"name": "a", "prompt": ""}),
            json!({"name": "a", "prompt": "x", "time": "after lunch"}),
            json!({"name": "a", "prompt": "x", "time": "8am"}),
        ] {
            assert!(!add_routine(Vec::new(), &input(bad), 5.0).ok);
        }
        let again = add_routine(
            ok.list.unwrap_or_default(),
            &input(json!({"name": "morning", "prompt": "two"})),
            6.0,
        );
        assert_eq!(again.list.map(|l| l.len()), Some(1));
        let home = add_routine(
            Vec::new(),
            &input(json!({"name": "h", "prompt": "x", "time": "18:00", "at_home": true})),
            1.0,
        );
        let home = home.routine;
        assert_eq!(
            home.as_ref().and_then(|r| r.trigger.clone()),
            Some("home".into())
        );
        assert_eq!(home.and_then(|r| r.time), None);
        // The word "home" in a time is no longer read as the trigger: it isn't a time.
        let said = json!({"name": "h", "prompt": "x", "time": "when I get home"});
        assert!(!add_routine(Vec::new(), &input(said), 1.0).ok);
        let weekdays = json!({"name": "w", "prompt": "x", "time": "07:30",
            "days": ["mon", "tue", "wed", "thu", "fri"]});
        let saved = add_routine(Vec::new(), &input(weekdays), 1.0).routine;
        assert_eq!(saved.map(|r| r.days), Some("weekdays".into()));
    }

    /// `hour:minute` on `today`, a `day` of the week. `now` counts from yesterday's midnight.
    fn clock(yesterday: &str, today: &str, day: u8, hour: f64, minute: f64) -> Clock {
        let minutes = hour * 60.0 + minute;
        Clock {
            today: today.into(),
            yesterday: yesterday.into(),
            minutes,
            day,
            now: (24.0 * 60.0 + minutes) * 60_000.0,
        }
    }

    #[test]
    fn a_late_run_is_caught_up_after_midnight_as_the_day_it_was_due() {
        let at = |hour, minute| clock("2026-09-30", "2026-10-01", 4, hour, minute);
        let mut late = routine("late", Some("23:30"), "daily");
        assert_eq!(
            due_day(&late, &at(0.0, 20.0), 120.0),
            Some("2026-09-30"),
            "yesterday's run"
        );
        assert_eq!(due_day(&late, &at(1.0, 29.0), 120.0), Some("2026-09-30"));
        assert_eq!(due_day(&late, &at(1.0, 30.0), 120.0), None);
        assert_eq!(due_day(&late, &at(23.0, 30.0), 120.0), Some("2026-10-01"));
        // Run, or counted as run, on that day or since: not again. Tonight's still comes.
        for ran in ["2026-09-30", "2026-10-01"] {
            late.last_run = Some(ran.into());
            assert_eq!(due_day(&late, &at(0.0, 20.0), 120.0), None, "{ran}");
        }
        late.last_run = Some("2026-09-30".into());
        assert_eq!(due_day(&late, &at(23.0, 30.0), 120.0), Some("2026-10-01"));
        late.last_run = Some("2026-09-29".into());
        assert_eq!(due_day(&late, &at(0.0, 20.0), 120.0), Some("2026-09-30"));
        // Yesterday's weekday decides (a Wednesday), and Sunday wraps round to Saturday.
        let wed = routine("wed", Some("23:30"), "wed");
        let thu = routine("thu", Some("23:30"), "thu");
        assert_eq!(
            due_routines(&[wed, thu], &at(0.0, 20.0), 120.0),
            vec![0],
            "Wednesday's"
        );
        let sat = routine("sat", Some("23:30"), "sat");
        let sunday = clock("2026-10-03", "2026-10-04", 0, 0.0, 20.0);
        assert_eq!(due_day(&sat, &sunday, 120.0), Some("2026-10-03"));
        // Saved at 23:29 it was there to be missed; saved at 00:10 it wasn't.
        let mut new = routine("new", Some("23:30"), "daily");
        new.updated_at = Some((23.0 * 60.0 + 29.0) * 60_000.0);
        assert!(due_day(&new, &at(0.0, 20.0), 120.0).is_some());
        new.updated_at = Some((24.0 * 60.0 + 10.0) * 60_000.0);
        assert_eq!(due_day(&new, &at(0.0, 20.0), 120.0), None);
        assert!(due_day(&new, &at(23.0, 30.0), 120.0).is_some());
        // Nothing else about the small hours changes: the morning's run is still to come.
        let morning = routine("am", Some("08:00"), "daily");
        assert_eq!(due_day(&morning, &at(0.0, 20.0), 120.0), None);
        assert_eq!(
            due_day(&routine("ask", None, "daily"), &at(0.0, 20.0), 120.0),
            None
        );
    }

    #[test]
    fn due_once_a_day_within_the_window() {
        let mut ran = routine("ran", Some("08:00"), "daily");
        ran.last_run = Some("2026-09-30".into());
        let list = vec![
            routine("a", Some("08:00"), "daily"),
            ran,
            routine("wk", Some("08:00"), "sat"),
        ];
        let due = |hour, minute| {
            let at = clock("2026-09-29", "2026-09-30", 3, hour, minute);
            due_routines(&list, &at, 120.0)
        };
        assert_eq!(due(8.0, 30.0), vec![0]);
        assert!(due(10.0, 1.0).is_empty());
        assert!(due(7.0, 0.0).is_empty());
    }

    #[test]
    fn keys_collapse_whitespace() {
        assert_eq!(routine_key("  Movie   Night "), "movie night");
    }

    #[test]
    fn newest_change_wins_and_tombstones_stick() {
        let mut local = routine("Gym", Some("07:00"), "daily");
        local.updated_at = Some(100.0);
        local.last_run = Some("2026-09-30".into());
        let entries = vec![
            json!({"key": "gym", "ts": 50, "name": "Gym", "prompt": "old", "days": "daily"}),
            json!({"key": "gym", "ts": 200, "name": "Gym", "prompt": "new", "time": "08:00", "days": "mon,fri", "origin": "pc"}),
            json!({"key": "bad", "ts": 300, "name": "", "prompt": "x"}),
            json!({"key": "tea", "ts": 10, "deleted": true}),
        ];
        let out = apply_routine_changes(vec![local], Vec::new(), &entries, &[]);
        assert!(out.changed);
        let gym = out.list.first();
        assert_eq!(gym.map(|r| r.prompt.as_str()), Some("new"));
        assert_eq!(gym.and_then(|r| r.last_run.as_deref()), Some("2026-09-30"));
        assert_eq!(out.gone, vec![("tea".to_owned(), 10.0)]);
        // A tombstone newer than an incoming add refuses it.
        let blocked = apply_routine_changes(
            Vec::new(),
            vec![("tea".into(), 20.0)],
            &[json!({"key": "tea", "ts": 15, "name": "Tea", "prompt": "x", "days": "daily"})],
            &[],
        );
        assert!(!blocked.changed && blocked.list.is_empty());
    }

    #[test]
    fn changes_out_skip_untouched_starters() {
        let starter = routine("movie night", None, "daily");
        let custom = routine("old one", None, "mon,fri");
        let out = routine_changes(
            &[starter.clone(), custom],
            &vec![("gone".into(), 9.0)],
            0.0,
            &[starter],
        );
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].days.as_deref(), Some("mon,fri"));
        assert_eq!(out[0].ts, 1.0);
        assert_eq!(out[1].deleted, Some(true));
    }

    #[test]
    fn tombstones_expire_and_clear() {
        let now = 100.0 * 86_400_000.0;
        let gone = vec![("old".into(), 1.0), ("new".into(), now - 1000.0)];
        let kept = mark_gone(gone, &["x".into()], now, now);
        assert_eq!(
            kept.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(),
            ["new", "x"]
        );
        let cleared = mark_gone(kept, &["x".into()], 0.0, now);
        assert_eq!(cleared.len(), 1);
    }

    #[test]
    fn note_only_promises_what_the_phone_can_do() {
        let r = |ok, notifications, exact| Reply {
            ok,
            notifications,
            exact,
        };
        assert!(timed_note(Some("19:21"), None, 120.0).contains("can't schedule it on this device"));
        assert!(
            timed_note(Some("19:21"), Some(&r(true, false, true)), 120.0)
                .contains("notifications are off")
        );
        assert!(
            timed_note(Some("19:21"), Some(&r(true, true, false)), 120.0).contains("may hold it")
        );
        assert!(timed_note(Some("19:21"), Some(&r(true, true, true)), 120.0)
            .starts_with("At 19:21 I'll post"));
    }
}
