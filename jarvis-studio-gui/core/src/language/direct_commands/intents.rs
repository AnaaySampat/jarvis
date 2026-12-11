//! What a request asks, read from its words ([`super::words`]) rather than matched against
//! whole sentences. Each kind of command has its own words (a switch: a subject and on or
//! off; a timer: "timer" and a length); a request is that command when every word is one
//! of its words, part of its value, or filler. So "please put the torch on now",
//! "flashlight on", "can you turn on my torch?" are all one command, and adding a way of
//! saying it is adding a word. Anything else in the request ("when I get home", "don't",
//! "in 5 minutes", a TV) is a word no command has, and the model answers it.
//!
//! Two kinds that both read a request must agree, or neither does.

use super::words::{has_digits, number, scan, Said};
use super::{DirectCommand, MAX_TIMER_SECONDS};

/// The command `said` is, or `None` for the model. `tv`: a TV is paired, so music and
/// volume steps are left to the model (they may mean the TV).
pub fn command(said: &Said, tv: bool) -> Option<DirectCommand> {
    let w = said.texts();
    let mut found = vec![time(&w), date(&w)];
    if !said.asks() {
        found.extend([
            switch_of(&w).map(|(subject, on)| switched(subject, on)),
            ringer(&w),
            lock(&w),
            set_volume(&w),
            timer(&w),
            alarm(&w),
            open_app(said),
        ]);
        if !tv {
            found.extend([media(&w), volume_step(&w)]);
        }
    }
    let mut found = found.into_iter().flatten();
    let first = found.next()?;
    found.all(|other| other == first).then_some(first)
}

/// `[(subject words, action when on, action when off)]`. A light, the screen, the phone
/// aren't subjects: "turn on the light" may mean a lamp.
pub const SWITCHES: [(&[&str], &str, &str); 5] = [
    (
        &[
            "torch",
            "flashlight",
            "flash light",
            "torchlight",
            "torch light",
        ],
        "flashlight_on",
        "flashlight_off",
    ),
    (&["dnd", "do not disturb"], "dnd_on", "dnd_off"),
    (
        &[
            "auto rotate",
            "autorotate",
            "auto rotation",
            "autorotation",
            "screen rotation",
            "rotation",
        ],
        "auto_rotate_on",
        "auto_rotate_off",
    ),
    (
        &["silent mode", "silent", "silence mode"],
        "ringer_silent",
        "ringer_normal",
    ),
    // "Vibration" alone may mean touch feedback.
    (
        &["vibrate mode", "vibration mode"],
        "ringer_vibrate",
        "ringer_normal",
    ),
];

#[derive(Debug, Clone, Copy, PartialEq)]
enum Sw {
    Subject(usize),
    On,
    Off,
    Glue,
}

const ON_WORDS: &[&str] = &["on", "enable", "activate", "start"];
const OFF_WORDS: &[&str] = &["off", "disable", "deactivate", "stop"];
const SWITCH_GLUE: &[&str] = &[
    "turn", "switch", "put", "set", "get", "keep", "mode", "phone", "screen", "back",
];

fn switch_lexicon(states: bool, extra_glue: &[&'static str]) -> Vec<(&'static str, Sw)> {
    let mut lex: Vec<(&str, Sw)> = SWITCHES
        .iter()
        .enumerate()
        .flat_map(|(i, (names, _, _))| names.iter().map(move |n| (*n, Sw::Subject(i))))
        .collect();
    if states {
        lex.extend(ON_WORDS.iter().map(|w| (*w, Sw::On)));
        lex.extend(OFF_WORDS.iter().map(|w| (*w, Sw::Off)));
    }
    lex.extend(extra_glue.iter().map(|w| (*w, Sw::Glue)));
    lex
}

/// The one thing set to one state, from what was found.
fn one<T: PartialEq + Copy>(items: impl Iterator<Item = T>) -> Option<T> {
    let mut items = items;
    let first = items.next()?;
    items.all(|i| i == first).then_some(first)
}

/// Which of [`SWITCHES`] the words turn on or off (`true` for on): one subject and one
/// state, in any order ("turn on the torch", "torch on", "enable dnd", "put dnd on").
pub fn switch_of(words: &[&str]) -> Option<(usize, bool)> {
    let found = scan(words, &[], &switch_lexicon(true, SWITCH_GLUE))?;
    let subject = one(found.iter().filter_map(|(_, _, t)| match t {
        Sw::Subject(i) => Some(*i),
        _ => None,
    }))?;
    let on = one(found.iter().filter_map(|(_, _, t)| match t {
        Sw::On => Some(true),
        Sw::Off => Some(false),
        _ => None,
    }))?;
    Some((subject, on))
}

/// A part of a chain that says half a switch, completed from the switch before it
/// (`previous`): a bare "on"/"off" ("… then off", "… then turn it back on") or a bare
/// subject ("… and do not disturb", "… and the torch too").
pub fn carried(words: &[&str], (subject, on): (usize, bool)) -> Option<(usize, bool)> {
    let bare_state = [
        ("on", Sw::On),
        ("off", Sw::Off),
        ("turn", Sw::Glue),
        ("switch", Sw::Glue),
        ("it", Sw::Glue),
        ("back", Sw::Glue),
    ];
    let state = scan(words, &[], &bare_state).and_then(|found| {
        one(found.into_iter().filter_map(|(_, _, t)| match t {
            Sw::On => Some(true),
            Sw::Off => Some(false),
            _ => None,
        }))
    });
    if let Some(state) = state {
        return Some((subject, state));
    }
    let found = scan(
        words,
        &[],
        &switch_lexicon(false, &["too", "as well", "bhi"]),
    )?;
    let other = one(found.iter().filter_map(|(_, _, t)| match t {
        Sw::Subject(i) => Some(*i),
        _ => None,
    }))?;
    Some((other, on))
}

/// The command that turns [`SWITCHES`]`[subject]` on or off.
pub fn switched(subject: usize, on: bool) -> DirectCommand {
    let action = SWITCHES.get(subject).map_or(
        "",
        |(_, on_action, off_action)| {
            if on {
                on_action
            } else {
                off_action
            }
        },
    );
    DirectCommand::DeviceControl { action }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Rg {
    Mode(&'static str),
    Verb,
    Object,
    Glue,
}

/// "Put my phone on vibrate", "switch the phone to silent", "set my phone back to normal".
fn ringer(words: &[&str]) -> Option<DirectCommand> {
    let lex = [
        ("silent", Rg::Mode("ringer_silent")),
        ("silent mode", Rg::Mode("ringer_silent")),
        ("vibrate", Rg::Mode("ringer_vibrate")),
        ("vibration", Rg::Mode("ringer_vibrate")),
        ("vibrate mode", Rg::Mode("ringer_vibrate")),
        ("vibration mode", Rg::Mode("ringer_vibrate")),
        ("normal", Rg::Mode("ringer_normal")),
        ("normal mode", Rg::Mode("ringer_normal")),
        ("ring", Rg::Mode("ringer_normal")),
        ("ring mode", Rg::Mode("ringer_normal")),
        ("put", Rg::Verb),
        ("set", Rg::Verb),
        ("switch", Rg::Verb),
        ("change", Rg::Verb),
        ("turn", Rg::Verb),
        ("make", Rg::Verb),
        ("phone", Rg::Object),
        ("mobile", Rg::Object),
        ("device", Rg::Object),
        ("ringer", Rg::Object),
        ("on", Rg::Glue),
        ("in", Rg::Glue),
        ("into", Rg::Glue),
        ("back", Rg::Glue),
    ];
    let found = scan(words, &[], &lex)?;
    let action = one(found.iter().filter_map(|(_, _, t)| match t {
        Rg::Mode(a) => Some(*a),
        _ => None,
    }))?;
    let has = |tag: Rg| found.iter().any(|(_, _, t)| *t == tag);
    (has(Rg::Verb) && has(Rg::Object)).then_some(DirectCommand::DeviceControl { action })
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Lk {
    Lock,
    Object,
}

/// "Lock my phone", "lock the screen": "lock" first ("screen lock" is a setting).
fn lock(words: &[&str]) -> Option<DirectCommand> {
    let lex = [
        ("lock", Lk::Lock),
        ("phone", Lk::Object),
        ("screen", Lk::Object),
        ("device", Lk::Object),
        ("mobile", Lk::Object),
    ];
    let found = scan(words, &[], &lex)?;
    let locks = found.iter().filter(|(_, _, t)| *t == Lk::Lock).count();
    (found.first().map(|f| f.2) == Some(Lk::Lock)
        && locks == 1
        && found.iter().any(|(_, _, t)| *t == Lk::Object))
    .then_some(DirectCommand::DeviceControl {
        action: "lock_screen",
    })
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Md {
    Action(&'static str),
    Object,
    Glue,
}

/// "Pause the music", "skip this song", "go back a track", "resume playback". A bare
/// "pause" or "next" may mean anything.
fn media(words: &[&str]) -> Option<DirectCommand> {
    let lex = [
        ("pause", Md::Action("media_pause")),
        ("stop", Md::Action("media_pause")),
        ("resume", Md::Action("media_play")),
        ("unpause", Md::Action("media_play")),
        ("continue", Md::Action("media_play")),
        ("next", Md::Action("media_next")),
        ("skip", Md::Action("media_next")),
        ("previous", Md::Action("media_previous")),
        ("go back", Md::Action("media_previous")),
        ("music", Md::Object),
        ("song", Md::Object),
        ("track", Md::Object),
        ("playback", Md::Object),
        ("audio", Md::Object),
        ("media", Md::Object),
        ("video", Md::Object),
        ("podcast", Md::Object),
        ("play", Md::Glue),
        ("playing", Md::Glue),
        ("go", Md::Glue),
        ("this", Md::Glue),
        ("current", Md::Glue),
    ];
    let found = scan(words, &[], &lex)?;
    let action = one(found.iter().filter_map(|(_, _, t)| match t {
        Md::Action(a) => Some(*a),
        _ => None,
    }))?;
    found
        .iter()
        .any(|(_, _, t)| *t == Md::Object)
        .then_some(DirectCommand::DeviceControl { action })
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Vs {
    Up,
    Down,
    Louder,
    Softer,
    Volume,
    It,
    Glue,
}

/// One volume step: "turn the volume up", "increase the volume", "a bit louder",
/// "make it quieter". "Turn it up" says nothing about what.
fn volume_step(words: &[&str]) -> Option<DirectCommand> {
    let lex = [
        ("up", Vs::Up),
        ("increase", Vs::Up),
        ("raise", Vs::Up),
        ("higher", Vs::Up),
        ("boost", Vs::Up),
        ("down", Vs::Down),
        ("decrease", Vs::Down),
        ("lower", Vs::Down),
        ("reduce", Vs::Down),
        ("louder", Vs::Louder),
        ("quieter", Vs::Softer),
        ("softer", Vs::Softer),
        ("volume", Vs::Volume),
        ("sound", Vs::Volume),
        ("media volume", Vs::Volume),
        ("it", Vs::It),
        ("turn", Vs::Glue),
        ("make", Vs::Glue),
        ("bit", Vs::Glue),
        ("little", Vs::Glue),
        ("notch", Vs::Glue),
        ("slightly", Vs::Glue),
    ];
    let found = scan(words, &[], &lex)?;
    let has = |tag: Vs| found.iter().any(|(_, _, t)| *t == tag);
    let up = one(found.iter().filter_map(|(_, _, t)| match t {
        Vs::Up | Vs::Louder => Some(true),
        Vs::Down | Vs::Softer => Some(false),
        _ => None,
    }))?;
    let comparative = has(Vs::Louder) || has(Vs::Softer);
    // "Louder" or "softer" is enough on its own; "up" or "down" needs "volume" and no "it".
    if !comparative && (has(Vs::It) || !has(Vs::Volume)) {
        return None;
    }
    Some(DirectCommand::DeviceControl {
        action: if up { "volume_up" } else { "volume_down" },
    })
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Lv {
    Volume,
    Glue,
}

/// "Set volume to 40", "volume 40 percent", "turn the volume down to 20", "max volume".
fn set_volume(words: &[&str]) -> Option<DirectCommand> {
    let (level, taken) = level(words)?;
    let lex = [
        ("volume", Lv::Volume),
        ("media volume", Lv::Volume),
        ("sound", Lv::Volume),
        ("set", Lv::Glue),
        ("change", Lv::Glue),
        ("put", Lv::Glue),
        ("turn", Lv::Glue),
        ("make", Lv::Glue),
        ("bring", Lv::Glue),
        ("down", Lv::Glue),
        ("at", Lv::Glue),
        ("percent", Lv::Glue),
        ("level", Lv::Glue),
    ];
    let found = scan(words, &taken, &lex)?;
    found
        .iter()
        .any(|(_, _, t)| *t == Lv::Volume)
        .then_some(DirectCommand::SetVolume { level })
}

/// The volume level the words give: one whole number up to 100, or "max"/"full".
/// With the words it took.
pub fn level(words: &[&str]) -> Option<(u32, Vec<bool>)> {
    let mut taken = vec![false; words.len()];
    let mut levels = Vec::new();
    for (i, w) in words.iter().enumerate() {
        let level = if matches!(*w, "max" | "maximum" | "full") {
            Some(100)
        } else if has_digits(w) {
            // "4.5", "7:30": not a level.
            Some(w.parse::<u32>().ok().filter(|n| *n <= 100)?)
        } else {
            None
        };
        if let Some(level) = level {
            levels.push(level);
            if let Some(t) = taken.get_mut(i) {
                *t = true;
            }
        }
    }
    match levels.as_slice() {
        [level] => Some((*level, taken)),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Tm {
    Timer,
    Glue,
}

/// "Set a timer for 5 minutes", "5 minute timer", "timer for an hour and a half",
/// "countdown 90 seconds".
fn timer(words: &[&str]) -> Option<DirectCommand> {
    let (seconds, taken) = duration(words)?;
    let lex = [
        ("timer", Tm::Timer),
        ("countdown", Tm::Timer),
        ("set", Tm::Glue),
        ("start", Tm::Glue),
        ("put", Tm::Glue),
        ("create", Tm::Glue),
        ("make", Tm::Glue),
        ("begin", Tm::Glue),
        ("run", Tm::Glue),
        ("new", Tm::Glue),
        ("of", Tm::Glue),
        ("on", Tm::Glue),
    ];
    let found = scan(words, &taken, &lex)?;
    found
        .iter()
        .any(|(_, _, t)| *t == Tm::Timer)
        .then_some(DirectCommand::SetTimer { seconds })
}

/// Seconds in one of a length's units (the one list of them: learned phrasings read it too).
pub(super) fn unit(w: &str) -> Option<f64> {
    match w {
        "second" | "seconds" | "sec" | "secs" => Some(1.0),
        "minute" | "minutes" | "min" | "mins" => Some(60.0),
        "hour" | "hours" | "hr" | "hrs" => Some(3600.0),
        _ => None,
    }
}

/// One part of a length starting at `i`: its seconds and how many words it took. "5
/// minutes", "an hour", "half an hour", "1 and a half hours", "a minute and a half".
fn length_part(words: &[&str], i: usize) -> Option<(f64, usize)> {
    let at = |j: usize| words.get(j).copied().unwrap_or_default();
    if at(i) == "half" {
        if matches!(at(i + 1), "a" | "an") {
            return unit(at(i + 2)).map(|u| (u / 2.0, 3));
        }
        return unit(at(i + 1)).map(|u| (u / 2.0, 2));
    }
    let count = if matches!(at(i), "a" | "an") {
        1.0
    } else {
        number(at(i))?
    };
    if [at(i + 1), at(i + 2), at(i + 3)] == ["and", "a", "half"] {
        return unit(at(i + 4)).map(|u| ((count + 0.5) * u, 5));
    }
    let u = unit(at(i + 1))?;
    if [at(i + 2), at(i + 3), at(i + 4)] == ["and", "a", "half"] {
        return Some(((count + 0.5) * u, 5));
    }
    Some((count * u, 2))
}

/// The one length the words give ("1 hour 20 minutes", "an hour and 20 minutes" are one),
/// in whole seconds, with the words it took. Two lengths, none, zero, a fraction of a
/// second or more than the Clock app takes: `None`.
pub fn duration(words: &[&str]) -> Option<(u64, Vec<bool>)> {
    let mut taken = vec![false; words.len()];
    let mut spans: Vec<f64> = Vec::new();
    let mut joined = false;
    let mut i = 0;
    while i < words.len() {
        if let Some((seconds, len)) = length_part(words, i) {
            match spans.last_mut() {
                Some(total) if joined => *total += seconds,
                _ => spans.push(seconds),
            }
            for t in taken.iter_mut().skip(i).take(len) {
                *t = true;
            }
            i += len;
            joined = true;
            continue;
        }
        if joined && words.get(i) == Some(&"and") && length_part(words, i + 1).is_some() {
            if let Some(t) = taken.get_mut(i) {
                *t = true;
            }
            i += 1;
            continue;
        }
        joined = false;
        i += 1;
    }
    let [total] = spans.as_slice() else {
        return None;
    };
    let whole = total.round();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)] // checked range
    let seconds = whole as u64;
    ((total - whole).abs() < 1e-6 && whole >= 1.0 && whole <= MAX_TIMER_SECONDS as f64)
        .then_some((seconds, taken))
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Al {
    Alarm,
    Glue,
}

/// "Set an alarm for 7:30 am", "wake me up at 6 in the morning", "alarm for 19:30".
fn alarm(words: &[&str]) -> Option<DirectCommand> {
    let ((hour, minute), taken) = clock(words)?;
    let lex = [
        ("alarm", Al::Alarm),
        ("wake", Al::Alarm),
        ("set", Al::Glue),
        ("create", Al::Glue),
        ("make", Al::Glue),
        ("put", Al::Glue),
        ("new", Al::Glue),
        ("at", Al::Glue),
    ];
    let found = scan(words, &taken, &lex)?;
    found
        .iter()
        .any(|(_, _, t)| *t == Al::Alarm)
        .then_some(DirectCommand::SetAlarm { hour, minute })
}

/// Words that say which half of the day.
const HALVES: [(&str, bool); 7] = [
    ("am", false),
    ("pm", true),
    ("in the morning", false),
    ("in the afternoon", true),
    ("in the evening", true),
    ("at night", true),
    ("tonight", true),
];

/// The one clock time the words give, 24-hour, with the words it took. A 12-hour time
/// needs am/pm ("in the morning", "tonight"): "7" alone may be either. A 24-hour one is
/// written so ("19:30", "07:00", "0:15"). Noon and midnight are themselves.
pub fn clock(words: &[&str]) -> Option<((u32, u32), Vec<bool>)> {
    let at = |j: usize| words.get(j).copied().unwrap_or_default();
    let mut taken = vec![false; words.len()];
    fn take(from: usize, len: usize, taken: &mut [bool]) {
        for t in taken.iter_mut().skip(from).take(len) {
            *t = true;
        }
    }
    let mut pm: Option<bool> = None;
    for (phrase, half) in HALVES {
        let p: Vec<&str> = phrase.split(' ').collect();
        for i in 0..words.len() {
            if words.get(i..i + p.len()) == Some(p.as_slice()) {
                if pm.is_some_and(|seen| seen != half) {
                    return None;
                }
                pm = Some(half);
                take(i, p.len(), &mut taken);
            }
        }
    }
    // (hour, minute, written as a 24-hour time, fixed: noon or midnight)
    let mut times: Vec<(u32, u32, bool, bool)> = Vec::new();
    let mut i = 0;
    while i < words.len() {
        if taken.get(i).copied().unwrap_or(false) {
            i += 1;
            continue;
        }
        let w = at(i);
        if let Some(fixed) = match w {
            "noon" => Some(12),
            "midnight" => Some(0),
            _ => None,
        } {
            times.push((fixed, 0, false, true));
            take(i, 1, &mut taken);
            i += 1;
            continue;
        }
        if let Some((h, m)) = w.split_once([':', '.']) {
            let (Ok(hour), Ok(minute)) = (h.parse::<u32>(), m.parse::<u32>()) else {
                return None;
            };
            if m.len() != 2 || h.is_empty() || h.len() > 2 || minute > 59 {
                return None;
            }
            let written_24 = hour == 0 || hour >= 13 || h.len() == 2 && h.starts_with('0');
            times.push((hour, minute, written_24, false));
            let oclock = usize::from(at(i + 1) == "oclock");
            take(i, 1 + oclock, &mut taken);
            i += 1 + oclock;
            continue;
        }
        if js_digits(w, 2) {
            let hour: u32 = w.parse().ok()?;
            // "12 noon", "12 midnight"
            if hour == 12 && matches!(at(i + 1), "noon" | "midnight") {
                i += 1;
                take(i - 1, 1, &mut taken);
                continue;
            }
            // "7 30 pm" ("seven thirty"), "6 oh 5" ("six oh five")
            let (minute, len) = if js_digits(at(i + 1), 2)
                && at(i + 1).len() == 2
                && !taken.get(i + 1).copied().unwrap_or(false)
            {
                (
                    at(i + 1)
                        .parse()
                        .ok()
                        .filter(|m: &u32| (10..60).contains(m))?,
                    2,
                )
            } else if at(i + 1) == "oh" && js_digits(at(i + 2), 1) {
                (at(i + 2).parse().ok()?, 3)
            } else {
                (0, 1)
            };
            let oclock = usize::from(at(i + len) == "oclock");
            times.push((hour, minute, false, false));
            take(i, len + oclock, &mut taken);
            i += len + oclock;
            continue;
        }
        i += 1;
    }
    let [(hour, minute, written_24, fixed)] = times.as_slice() else {
        return None;
    };
    let (hour, minute) = (*hour, *minute);
    let time = if *fixed {
        (pm.is_none() || (hour == 12) == pm.unwrap_or(false)).then_some((hour, 0))?
    } else if let Some(pm) = pm {
        if !(1..=12).contains(&hour) {
            return None;
        }
        (hour % 12 + if pm { 12 } else { 0 }, minute)
    } else if *written_24 && hour <= 23 {
        (hour, minute)
    } else {
        return None;
    };
    Some((time, taken))
}

/// `w` is 1 to `max` digits.
fn js_digits(w: &str, max: usize) -> bool {
    !w.is_empty() && w.len() <= max && w.chars().all(|c| c.is_ascii_digit())
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Ask {
    Topic,
    Glue,
}

const ASKING: [&str; 10] = [
    "what",
    "what's",
    "whats",
    "is",
    "it",
    "tell",
    "current",
    "do you know",
    "which",
    "today",
];

fn asked(words: &[&str], topics: &[&'static str], glue: &[&'static str]) -> bool {
    let lex: Vec<(&str, Ask)> = topics
        .iter()
        .map(|t| (*t, Ask::Topic))
        .chain(ASKING.iter().chain(glue).map(|g| (*g, Ask::Glue)))
        .collect();
    scan(words, &[], &lex).is_some_and(|found| found.iter().any(|(_, _, t)| *t == Ask::Topic))
}

/// "What time is it?", "tell me the time", "time please".
fn time(words: &[&str]) -> Option<DirectCommand> {
    asked(words, &["time", "the time"], &[]).then_some(DirectCommand::GetTime {})
}

/// "What's the date?", "what day is it today", "today's date".
fn date(words: &[&str]) -> Option<DirectCommand> {
    asked(
        words,
        &["date", "day", "today's date", "todays date"],
        &["today's", "todays", "of the week"],
    )
    .then_some(DirectCommand::GetDay {})
}

/// Apps on practically every phone. Anything else ("open my emails", "open youtube.com")
/// needs the model, or a learned phrasing.
const APPS: [&str; 26] = [
    "whatsapp",
    "youtube music",
    "youtube",
    "spotify",
    "instagram",
    "facebook",
    "snapchat",
    "telegram",
    "discord",
    "reddit",
    "netflix",
    "chrome",
    "gmail",
    "google maps",
    "maps",
    "photos",
    "gallery",
    "camera",
    "settings",
    "clock",
    "calendar",
    "calculator",
    "contacts",
    "phone",
    "messages",
    "play store",
];

#[derive(Debug, Clone, Copy, PartialEq)]
enum Op {
    Open,
    App,
    Glue,
}

/// "Open WhatsApp", "launch the YouTube Music app", "open up Spotify". The name as said.
fn open_app(said: &Said) -> Option<DirectCommand> {
    let words = said.texts();
    let lex: Vec<(&str, Op)> = [
        ("open", Op::Open),
        ("launch", Op::Open),
        ("start", Op::Open),
        ("app", Op::Glue),
        ("application", Op::Glue),
    ]
    .into_iter()
    .chain(APPS.iter().map(|a| (*a, Op::App)))
    .collect();
    let found = scan(&words, &[], &lex)?;
    if found.first().map(|f| f.2) != Some(Op::Open)
        || found.iter().filter(|f| f.2 == Op::Open).count() != 1
    {
        return None;
    }
    let mut apps = found.iter().filter(|f| f.2 == Op::App);
    let (at, len, _) = *apps.next()?;
    if apps.next().is_some() {
        return None;
    }
    let name: Vec<&str> = said
        .words
        .get(at..at + len)?
        .iter()
        .map(|w| w.said.as_str())
        .collect();
    Some(DirectCommand::OpenApplication {
        name: name.join(" "),
    })
}

#[cfg(test)]
mod tests {
    use super::super::words::said;
    use super::*;

    fn cmd(text: &str) -> Option<DirectCommand> {
        command(&said(text)?, false)
    }

    fn device(action: &'static str) -> Option<DirectCommand> {
        Some(DirectCommand::DeviceControl { action })
    }

    #[test]
    fn a_switch_is_a_subject_and_a_state_in_any_words() {
        for text in [
            "turn on the torch",
            "torch on",
            "flashlight on please",
            "please put the torch on now",
            "can you turn on my flashlight?",
            "switch the torch on for me",
            "enable the flashlight",
            "activate torch",
            "I want the torch on",
            "turn on the torch on my phone",
            "go ahead and turn on the torch",
            "turn on the torch, thanks",
            "Hey Jarvis, turn on the torch.",
            "turn the torch back on again",
        ] {
            assert_eq!(cmd(text), device("flashlight_on"), "{text}");
        }
        assert_eq!(cmd("deactivate do not disturb"), device("dnd_off"));
        assert_eq!(cmd("put dnd on"), device("dnd_on"));
        assert_eq!(cmd("turn off auto-rotate"), device("auto_rotate_off"));
        assert_eq!(cmd("turn on screen rotation"), device("auto_rotate_on"));
        assert_eq!(cmd("turn off silent"), device("ringer_normal"));
        assert_eq!(cmd("turn on vibrate mode"), device("ringer_vibrate"));
    }

    #[test]
    fn any_other_word_leaves_it_to_the_model() {
        for text in [
            "turn on the torch when I get home",
            "don't turn on the torch",
            "turn on the torch in 5 minutes",
            "turn on the torch for an hour",
            "is the torch on?",
            "the torch is on",
            "why is do not disturb on",
            "turn on the torch and off",
            "turn on the torch and dnd",
            "turn on the light",
            "turn on vibration",
            "turn on the torch?",
            "should I turn on the torch",
            "turn on the torch then turn off dnd",
            "turn off silent mode on the tv",
            "stop the alarm",
            "start a timer",
            "turn up the brightness",
            "turn off the screen",
            "torch",
        ] {
            assert_eq!(cmd(text), None, "{text}");
        }
    }

    #[test]
    fn ringer_modes_need_the_phone_named() {
        assert_eq!(cmd("put my phone on vibrate"), device("ringer_vibrate"));
        assert_eq!(cmd("switch the phone to silent"), device("ringer_silent"));
        assert_eq!(cmd("make my phone silent"), device("ringer_silent"));
        assert_eq!(cmd("set my phone back to normal"), device("ringer_normal"));
        assert_eq!(cmd("put it on vibrate"), None);
        assert_eq!(cmd("switch to normal"), None);
        assert_eq!(cmd("turn the phone sound up"), None);
    }

    #[test]
    fn lock_comes_first() {
        assert_eq!(cmd("lock my phone"), device("lock_screen"));
        assert_eq!(cmd("lock the screen please"), device("lock_screen"));
        assert_eq!(cmd("lock screen"), device("lock_screen"));
        assert_eq!(cmd("screen lock"), None);
        assert_eq!(cmd("lock it"), None);
        assert_eq!(cmd("turn off screen lock"), None);
    }

    #[test]
    fn media_needs_what_to_act_on() {
        assert_eq!(cmd("pause the music"), device("media_pause"));
        assert_eq!(cmd("stop playing the music"), device("media_pause"));
        assert_eq!(cmd("resume playback"), device("media_play"));
        assert_eq!(cmd("play the next song"), device("media_next"));
        assert_eq!(cmd("skip to the next track"), device("media_next"));
        assert_eq!(cmd("skip this song"), device("media_next"));
        assert_eq!(cmd("go back a song"), device("media_previous"));
        assert_eq!(cmd("previous track please"), device("media_previous"));
        for text in ["pause", "next", "play music", "skip", "play the song back"] {
            assert_eq!(cmd(text), None, "{text}");
        }
        assert_eq!(command(&said("pause the music").unwrap(), true), None);
    }

    #[test]
    fn volume_steps_and_levels() {
        for text in [
            "turn the volume up",
            "volume up",
            "increase the volume",
            "turn up the sound",
            "louder",
            "make it louder",
            "a bit louder please",
            "raise the volume a little",
        ] {
            assert_eq!(cmd(text), device("volume_up"), "{text}");
        }
        assert_eq!(cmd("lower the volume"), device("volume_down"));
        assert_eq!(cmd("make it quieter"), device("volume_down"));
        for text in [
            "turn it up",
            "volume",
            "turn the volume up and down",
            "lower the torch",
        ] {
            assert_eq!(cmd(text), None, "{text}");
        }
        for (text, level) in [
            ("set volume to 40", 40),
            ("volume 40 percent", 40),
            ("set the volume at forty", 40),
            ("turn the volume down to 20", 20),
            ("turn the volume up to 60%", 60),
            ("max volume", 100),
            ("Please change my media volume to 0 percent.", 0),
        ] {
            assert_eq!(
                cmd(text),
                Some(DirectCommand::SetVolume { level }),
                "{text}"
            );
        }
        for text in [
            "set volume to 101",
            "set volume to 4.5",
            "set volume to -5",
            "set volume to 40?",
            "set volume to 40 on the TV",
            "how do I set volume to 40",
            "set volume to 40 and 50",
        ] {
            assert_eq!(cmd(text), None, "{text}");
        }
    }

    #[test]
    fn a_timer_is_timer_and_one_length() {
        for (text, seconds) in [
            ("set a timer for 5 minutes", 300),
            ("set a 5 minute timer", 300),
            ("5 min timer", 300),
            ("timer for five minutes", 300),
            ("set a timer for twenty five minutes", 1500),
            ("timer 90 seconds", 90),
            ("set a timer for an hour", 3600),
            ("set a timer for half an hour", 1800),
            ("set a timer for an hour and a half", 5400),
            ("set a timer for 1 and a half hours", 5400),
            ("set a timer for 1.5 hours", 5400),
            ("set a timer for 1 hour 20 minutes", 4800),
            ("set a timer for 1 hour and 20 minutes", 4800),
            ("start a countdown for 10 secs", 10),
            ("put a timer on for 2 hrs please", 7200),
        ] {
            assert_eq!(
                cmd(text),
                Some(DirectCommand::SetTimer { seconds }),
                "{text}"
            );
        }
        for text in [
            "set a timer for 0 minutes",
            "set a timer for 9999999 hours",
            "set a timer for 5",
            "set a timer for 5 minutes tomorrow",
            "set a timer for 5 minutes and 3 minutes later",
            "cancel my timer",
            "set a timer",
            "remind me in 5 minutes",
            "set a timer for 0.5 seconds",
        ] {
            assert_eq!(cmd(text), None, "{text}");
        }
    }

    #[test]
    fn an_alarm_needs_a_time_that_is_one_time_of_day() {
        for (text, hour, minute) in [
            ("set an alarm for 7 am", 7, 0),
            ("Set an alarm for 7:30 a.m.", 7, 30),
            ("alarm 6.45 pm", 18, 45),
            ("wake me up at 6 in the morning", 6, 0),
            ("set an alarm for seven thirty pm", 19, 30),
            ("set an alarm for six oh five am", 6, 5),
            ("set an alarm for 7 o'clock in the evening", 19, 0),
            ("set an alarm for 11 tonight", 23, 0),
            ("set an alarm for 12 am", 0, 0),
            ("set an alarm for noon", 12, 0),
            ("alarm at midnight", 0, 0),
            ("set an alarm for 19:30", 19, 30),
            ("set an alarm for 07:00", 7, 0),
            ("wake me at 7am", 7, 0),
        ] {
            assert_eq!(
                cmd(text),
                Some(DirectCommand::SetAlarm { hour, minute }),
                "{text}"
            );
        }
        for text in [
            "set alarm for 7",
            "set an alarm for 7:30",
            "set an alarm for 13:30 pm",
            "set an alarm for 7:75 am",
            "set an alarm for 7 am tomorrow",
            "set an alarm for 7 am and 8 am",
            "set an alarm for 7 pm in the morning",
            "wake me up at 6",
            "what time is my alarm",
        ] {
            assert_eq!(cmd(text), None, "{text}");
        }
    }

    #[test]
    fn the_time_and_the_date_may_be_asked() {
        for text in [
            "what time is it?",
            "what's the time",
            "tell me the time",
            "time please",
            "could you tell me what time it is?",
            "what's the time right now",
        ] {
            assert_eq!(cmd(text), Some(DirectCommand::GetTime {}), "{text}");
        }
        for text in [
            "what's today's date",
            "what day is it today",
            "what's the date?",
            "what day of the week is it",
        ] {
            assert_eq!(cmd(text), Some(DirectCommand::GetDay {}), "{text}");
        }
        for text in [
            "what time is it in Tokyo",
            "what time is the match",
            "what day is it tomorrow",
            "what's today",
            "have a nice day",
        ] {
            assert_eq!(cmd(text), None, "{text}");
        }
    }

    #[test]
    fn opens_a_named_app_as_said() {
        for (text, name) in [
            ("Open WhatsApp.", "WhatsApp"),
            ("please launch the YouTube Music app", "YouTube Music"),
            ("open up Spotify", "Spotify"),
            ("start the camera", "camera"),
            ("open the play store", "play store"),
        ] {
            assert_eq!(
                cmd(text),
                Some(DirectCommand::OpenApplication { name: name.into() }),
                "{text}"
            );
        }
        for text in [
            "open it",
            "open the door",
            "open wifi settings",
            "open youtube.com",
            "open netflix on the TV",
            "phone settings",
            "open spotify and youtube",
            "start the timer",
        ] {
            assert_eq!(cmd(text), None, "{text}");
        }
    }

    #[test]
    fn a_half_switch_takes_the_rest_from_the_part_before() {
        let w = |t: &str| {
            said(t)
                .unwrap()
                .texts()
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let carry = |t: &str, prev| {
            let words = w(t);
            let refs: Vec<&str> = words.iter().map(String::as_str).collect();
            carried(&refs, prev)
        };
        assert_eq!(carry("off", (0, true)), Some((0, false)));
        assert_eq!(carry("turn it back on", (0, false)), Some((0, true)));
        assert_eq!(carry("do not disturb", (0, true)), Some((1, true)));
        assert_eq!(carry("the torch too", (1, false)), Some((0, false)));
        assert_eq!(carry("the light", (0, true)), None);
        assert_eq!(carry("it", (0, true)), None);
    }
}
