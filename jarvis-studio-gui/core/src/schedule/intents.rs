//! Standing intents: "next time I get home, remind me about the prescription", "when Mum
//! messages, tell me to ask about Sunday", "when I mention the car, remind me the service is
//! due". Prospective memory, after OpenClaw's: an intent waits for an event, not a clock
//! time (a clock time is `set_reminder`'s), and is matched by rule, never by a model call.
//!
//! Each intent fires at most `max_fires` times (3, or 1 for "next time"), at most once per
//! cooldown (24 h), and expires after 90 days. Cancelling is always explicit: nothing in an
//! ordinary conversation ends one.
//!
//! Who sees which event:
//! - What the user says to JARVIS (`mention`), and a routine running (`routine`): matched
//!   here, on the turn's own words ([`match_chat`]); a hit is a note in that turn's request.
//! - Getting home (`home`) and a message from someone (`message`): the phone sees these
//!   while JARVIS is closed (ArrivalWatcher.kt, the notification listener), so the native
//!   side gets the armed ones ([`watch`]), posts the reminder itself and logs each fire;
//!   the facade folds that log back in ([`record_fires`]).
//!
//! Everything here is a decision over the list and `now` passed in; storage, the clock,
//! ids and the native watcher stay in TypeScript (`schedule/intents.ts`).

use crate::bridge::{run, CoreError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const HOUR_MS: f64 = 3_600_000.0;
const DAY_MS: f64 = 24.0 * HOUR_MS;
/// At most once a day.
pub const COOLDOWN_MS: f64 = DAY_MS;
/// Three times, unless the user said "next time" (once).
pub const MAX_FIRES: u32 = 3;
const MOST_FIRES: u32 = 10;
/// Ninety days, then it lapses.
pub const EXPIRY_MS: f64 = 90.0 * DAY_MS;
/// Armed intents at once: each is checked on every turn.
const MAX_ARMED: usize = 30;
/// An ended intent is kept this long (the list shows it), then dropped.
const KEEP_ENDED_MS: f64 = 30.0 * DAY_MS;
/// Intents one event can fire: a noisy set can't swamp a reply.
const MAX_PER_EVENT: usize = 3;
const TEXT_MAX: usize = 280;
const NAME_MAX: usize = 60;

/// Words that don't make a subject ("the pharmacy" is about "pharmacy").
const STOP_WORDS: [&str; 24] = [
    "a", "an", "the", "my", "our", "your", "to", "of", "at", "in", "on", "for", "with", "about",
    "i", "me", "we", "it", "is", "am", "are", "when", "next", "time",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum On {
    /// The user mentions a subject to JARVIS.
    Mention,
    /// The phone gets home (the home Wi-Fi, ArrivalWatcher.kt).
    Home,
    /// A message from a person arrives (a notification from a messaging app).
    Message,
    /// A saved routine runs.
    Routine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Armed,
    /// Its fires are used up.
    Done,
    Cancelled,
    Expired,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Intent {
    pub id: String,
    /// What to remind the user of, in their words.
    pub text: String,
    pub on: On,
    /// `mention`: alternatives, each a set of words that must all appear.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub terms: Vec<Vec<String>>,
    /// `message`: the person, as the user named them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// `routine`: the routine's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routine: Option<String>,
    pub created: f64,
    pub expires: f64,
    pub cooldown_ms: f64,
    pub max_fires: u32,
    #[serde(default)]
    pub fires: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_fired: Option<f64>,
    pub state: State,
    /// When it stopped being armed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<f64>,
}

/// The model's (or the form's) request, all strings as the tool passes them.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct AddInput {
    pub remind: String,
    /// "home", "message", "mention", "routine", or words that say which.
    pub when: String,
    pub from: String,
    pub about: String,
    pub routine: String,
    /// How many times: "1" for "next time"; empty for the default.
    pub times: String,
}

/// What the phone can do, for an honest answer about whether it will fire.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Facts {
    /// The Android app (a browser preview has no native watcher).
    pub native: bool,
    /// A home Wi-Fi is known (ArrivalWatcher.homeCount).
    pub home_known: bool,
    /// Notification access is on (the listener sees messages).
    pub notification_access: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Outcome {
    pub ok: bool,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intent: Option<Intent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list: Option<Vec<Intent>>,
}

fn refuse(summary: impl Into<String>) -> Outcome {
    Outcome {
        ok: false,
        summary: summary.into(),
        intent: None,
        list: None,
    }
}

/// A fire the native side posted (`poll_intent_fires`).
#[derive(Debug, Clone, Deserialize)]
pub struct NativeFire {
    pub id: String,
    pub at: f64,
}

/// One armed intent in the shape the native watcher takes (StandingIntents.kt).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Watch {
    pub id: String,
    pub on: On,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    pub text: String,
    /// Not before this (the cooldown after its last fire), ms.
    pub not_before: f64,
    pub expires: f64,
    pub cooldown_ms: f64,
    /// Fires left.
    pub left: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Matched {
    /// The intents this event fired, oldest first.
    pub fired: Vec<Intent>,
    pub list: Vec<Intent>,
}

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    let a = args.clone();
    Some(match name {
        "intent_clean" => run(a, |(raw,): (Vec<Value>,)| clean(raw)),
        "intent_add" => run(
            a,
            |(list, input, facts, now, id): (Vec<Intent>, AddInput, Facts, f64, String)| {
                add(list, &input, &facts, now, id)
            },
        ),
        "intent_cancel" => run(a, |(list, query, now): (Vec<Intent>, String, f64)| {
            cancel(list, &query, now)
        }),
        "intent_tidy" => run(a, |(list, now): (Vec<Intent>, f64)| tidy(list, now)),
        "intent_match_chat" => run(a, |(list, text, now): (Vec<Intent>, String, f64)| {
            match_chat(list, &text, now)
        }),
        "intent_record_fires" => run(a, |(list, fires): (Vec<Intent>, Vec<NativeFire>)| {
            record_fires(list, &fires)
        }),
        "intent_watch" => run(a, |(list, now): (Vec<Intent>, f64)| watch(&list, now)),
        "intent_describe" => run(a, |(list, now): (Vec<Intent>, f64)| describe(&list, now)),
        "intent_trigger" => run(a, |(intent,): (Intent,)| trigger_phrase(&intent)),
        "intent_note" => run(a, |(fired,): (Vec<NoteItem>,)| note(&fired)),
        _ => return None,
    })
}

// ── Reading the store ───────────────────────────────────────────────────────

/// The stored rows that still read as intents (a hand-edited or newer row is dropped,
/// never a reason to lose the rest).
pub fn clean(raw: Vec<Value>) -> Vec<Intent> {
    raw.into_iter()
        .filter_map(|v| serde_json::from_value::<Intent>(v).ok())
        .filter(|i| !i.id.is_empty() && !i.text.is_empty())
        .collect()
}

// ── Words ───────────────────────────────────────────────────────────────────

fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x3040..=0x30FF   // Hiragana, Katakana
        | 0x3400..=0x4DBF // Han extension A
        | 0x4E00..=0x9FFF // Han
        | 0x1100..=0x11FF // Hangul Jamo
        | 0xAC00..=0xD7AF // Hangul syllables
    )
}

/// Lower-cased words: runs of letters and digits. An unspaced CJK run is one word, so
/// CJK terms are matched as substrings instead ([`term_in`]).
fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_owned)
        .collect()
}

/// A term is in the text when it is one of its words, give or take a plural ("pharmacy",
/// "pharmacies" aside); a CJK term when it occurs anywhere in it.
fn term_in(term: &str, words: &[String], lower: &str) -> bool {
    if term.chars().any(is_cjk) {
        return lower.contains(term);
    }
    words.iter().any(|w| {
        w == term
            || w.strip_suffix('s').is_some_and(|s| s == term)
            || w.strip_suffix("es").is_some_and(|s| s == term)
            || term.strip_suffix('s').is_some_and(|t| t == w)
    })
}

/// "pharmacy, chemist" → [["pharmacy"], ["chemist"]]; "the launch checklist" →
/// [["launch", "checklist"]]. Alternatives are split on commas, semicolons, slashes and
/// " or ".
fn parse_terms(about: &str) -> Vec<Vec<String>> {
    let lower = about.to_lowercase().replace(" or ", ",");
    let mut out: Vec<Vec<String>> = Vec::new();
    for part in lower.split([',', ';', '/', '|']) {
        let entry: Vec<String> = words(part)
            .into_iter()
            .filter(|w| !STOP_WORDS.contains(&w.as_str()))
            .take(4)
            .collect();
        if !entry.is_empty() && !out.contains(&entry) {
            out.push(entry);
        }
    }
    out.truncate(6);
    out
}

fn squash(s: &str, max: usize) -> String {
    let joined = s.split_whitespace().collect::<Vec<_>>().join(" ");
    joined
        .chars()
        .take(max)
        .collect::<String>()
        .trim()
        .to_owned()
}

fn same_name(a: &str, b: &str) -> bool {
    squash(a, NAME_MAX).to_lowercase() == squash(b, NAME_MAX).to_lowercase()
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

fn eligible(i: &Intent, now: f64) -> bool {
    i.state == State::Armed
        && now < i.expires
        && i.fires < i.max_fires
        && i.last_fired.is_none_or(|t| now - t >= i.cooldown_ms)
}

fn fire(i: &mut Intent, at: f64) {
    i.fires = i.fires.saturating_add(1);
    i.last_fired = Some(at);
    if i.fires >= i.max_fires {
        i.state = State::Done;
        i.ended = Some(at);
    }
}

/// Lapse the expired, and drop what ended long ago.
pub fn tidy(list: Vec<Intent>, now: f64) -> Vec<Intent> {
    list.into_iter()
        .map(|mut i| {
            if i.state == State::Armed && now >= i.expires {
                i.state = State::Expired;
                i.ended = Some(i.expires);
            }
            i
        })
        .filter(|i| i.state == State::Armed || i.ended.is_none_or(|t| now - t < KEEP_ENDED_MS))
        .collect()
}

// ── Adding ──────────────────────────────────────────────────────────────────

fn kind_of(input: &AddInput) -> Option<On> {
    let when = input.when.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| when.contains(w));
    if has(&["home", "arriv"]) {
        Some(On::Home)
    } else if has(&["message", "text", "whatsapp", "writes", "messag"]) {
        Some(On::Message)
    } else if has(&["routine"]) {
        Some(On::Routine)
    } else if has(&["mention", "talk", "say", "bring", "ask", "about", "chat"]) {
        Some(On::Mention)
    } else if !input.from.trim().is_empty() {
        Some(On::Message)
    } else if !input.routine.trim().is_empty() {
        Some(On::Routine)
    } else if !input.about.trim().is_empty() {
        Some(On::Mention)
    } else {
        None
    }
}

fn times_of(s: &str) -> u32 {
    let t = s.trim().to_lowercase();
    if t == "once" || t == "next time" {
        return 1;
    }
    match t.parse::<f64>() {
        Ok(n) if n.is_finite() && n >= 1.0 => (n.floor() as u32).min(MOST_FIRES),
        _ => MAX_FIRES,
    }
}

/// The event, in words: "when you get home", "when Mum messages you".
pub fn trigger_phrase(i: &Intent) -> String {
    match i.on {
        On::Home => "when you get home".to_owned(),
        On::Message => format!(
            "when {} messages you",
            i.from.as_deref().unwrap_or("someone")
        ),
        On::Routine => format!(
            "when the “{}” routine runs",
            i.routine.as_deref().unwrap_or("")
        ),
        On::Mention => {
            let alts: Vec<String> = i
                .terms
                .iter()
                .map(|e| format!("“{}”", e.join(" ")))
                .collect();
            format!("when you mention {}", alts.join(" or "))
        }
    }
}

fn how_often(i: &Intent) -> String {
    let days = (i.expires - i.created) / DAY_MS;
    if i.max_fires <= 1 {
        format!("once, within {} days", days.round())
    } else {
        format!(
            "up to {} times, at most once a day, for {} days",
            i.max_fires,
            days.round()
        )
    }
}

/// What stands between this intent and its event on this phone, said plainly.
fn caveat(on: On, facts: &Facts) -> Option<&'static str> {
    match on {
        On::Home if !facts.home_known => Some(
            "It can't fire yet: I don't know your home Wi-Fi. Mark it at home in Settings ▸ \
             Routines (“This Wi-Fi is home”).",
        ),
        On::Message if !facts.notification_access => Some(
            "It can't fire yet: notification access is off, so I can't see messages. Turn it \
             on in Settings ▸ PC & WhatsApp.",
        ),
        _ => None,
    }
}

/// Save a new intent. The id and `now` come from the facade.
pub fn add(list: Vec<Intent>, input: &AddInput, facts: &Facts, now: f64, id: String) -> Outcome {
    let text = squash(&input.remind, TEXT_MAX);
    if text.is_empty() {
        return refuse("Say what to remind you of.");
    }
    let Some(on) = kind_of(input) else {
        return refuse(
            "Say when: when you get home, when someone messages you, when you mention \
             something, or when a routine runs. For a time of day, use a reminder instead.",
        );
    };
    if matches!(on, On::Home | On::Message) && !facts.native {
        return refuse("That needs the JARVIS app on the phone: it watches for that event.");
    }
    let mut intent = Intent {
        id,
        text,
        on,
        terms: Vec::new(),
        from: None,
        routine: None,
        created: now,
        expires: now + EXPIRY_MS,
        cooldown_ms: COOLDOWN_MS,
        max_fires: times_of(&input.times),
        fires: 0,
        last_fired: None,
        state: State::Armed,
        ended: None,
    };
    match on {
        On::Mention => {
            intent.terms = parse_terms(&input.about);
            if intent.terms.is_empty() {
                return refuse("Say which subject to listen for (about).");
            }
        }
        On::Message => {
            let from = squash(&input.from, NAME_MAX);
            if from.is_empty() {
                return refuse("Say whose message to wait for (from).");
            }
            intent.from = Some(from);
        }
        On::Routine => {
            let name = squash(&input.routine, NAME_MAX);
            if name.is_empty() {
                return refuse("Say which routine (routine).");
            }
            intent.routine = Some(name);
        }
        On::Home => {}
    }
    let mut list = tidy(list, now);
    let trigger = trigger_phrase(&intent);
    if let Some(same) = list.iter().find(|i| {
        i.state == State::Armed
            && trigger_phrase(i) == trigger
            && i.text.to_lowercase() == intent.text.to_lowercase()
    }) {
        return Outcome {
            ok: true,
            summary: format!("Already set: {trigger}, I'll remind you: {}.", same.text),
            intent: Some(same.clone()),
            list: Some(list),
        };
    }
    if list.iter().filter(|i| i.state == State::Armed).count() >= MAX_ARMED {
        return refuse(format!(
            "There are already {MAX_ARMED} standing reminders. Cancel one first."
        ));
    }
    let mut summary = format!(
        "Set: {trigger}, I'll remind you: {} ({}).",
        intent.text,
        how_often(&intent)
    );
    if matches!(on, On::Home | On::Message) {
        summary.push_str(" While JARVIS is closed it comes as a notification.");
    }
    if let Some(c) = caveat(on, facts) {
        summary.push(' ');
        summary.push_str(c);
    }
    list.push(intent.clone());
    Outcome {
        ok: true,
        summary,
        intent: Some(intent),
        list: Some(list),
    }
}

// ── Cancelling and listing ──────────────────────────────────────────────────

/// Cancel by id, or by words from its reminder or its event ("the pharmacy one");
/// "all" cancels every armed intent. Never inferred: only an explicit cancel ends one.
pub fn cancel(list: Vec<Intent>, query: &str, now: f64) -> Outcome {
    let mut list = tidy(list, now);
    let q = squash(query, 200).to_lowercase();
    if q.is_empty() {
        return refuse("Say which standing reminder to cancel.");
    }
    let armed: Vec<usize> = list
        .iter()
        .enumerate()
        .filter(|(_, i)| i.state == State::Armed)
        .map(|(n, _)| n)
        .collect();
    let all = matches!(q.as_str(), "all" | "everything" | "all of them");
    let hits: Vec<usize> = if all {
        armed
    } else {
        armed
            .into_iter()
            .filter(|&n| {
                list.get(n).is_some_and(|i| {
                    i.id.to_lowercase() == q
                        || i.text.to_lowercase().contains(&q)
                        || trigger_phrase(i).to_lowercase().contains(&q)
                })
            })
            .collect()
    };
    match hits.as_slice() {
        [] => refuse(format!(
            "No standing reminder matches “{}”.",
            squash(query, 80)
        )),
        [one] if !all => {
            let Some(i) = list.get_mut(*one) else {
                return refuse("No such standing reminder.");
            };
            i.state = State::Cancelled;
            i.ended = Some(now);
            let summary = format!("Cancelled: {}, “{}”.", trigger_phrase(i), i.text);
            Outcome {
                ok: true,
                summary,
                intent: Some(i.clone()),
                list: Some(list),
            }
        }
        many if !all => refuse(format!(
            "That matches {} standing reminders: {}. Say which.",
            many.len(),
            many.iter()
                .filter_map(|&n| list.get(n))
                .map(|i| format!("“{}”", i.text))
                .collect::<Vec<_>>()
                .join(", ")
        )),
        many => {
            for &n in many {
                if let Some(i) = list.get_mut(n) {
                    i.state = State::Cancelled;
                    i.ended = Some(now);
                }
            }
            Outcome {
                ok: true,
                summary: format!("Cancelled all {} standing reminders.", many.len()),
                intent: None,
                list: Some(list),
            }
        }
    }
}

/// The list in words, armed first.
pub fn describe(list: &[Intent], now: f64) -> String {
    let armed: Vec<&Intent> = list
        .iter()
        .filter(|i| i.state == State::Armed && now < i.expires)
        .collect();
    if armed.is_empty() {
        return "No standing reminders. Ask me to remind you of something when you get home, \
                when someone messages you, or when you mention something."
            .to_owned();
    }
    let lines: Vec<String> = armed
        .iter()
        .map(|i| {
            let days = ((i.expires - now) / DAY_MS).ceil().max(1.0);
            let used = if i.fires > 0 {
                format!("reminded {} of {}; ", i.fires, i.max_fires)
            } else {
                String::new()
            };
            format!(
                "- {}: {} ({used}{} day{} left)",
                capitalise(&trigger_phrase(i)),
                i.text,
                days,
                if days == 1.0 { "" } else { "s" }
            )
        })
        .collect();
    format!(
        "{} standing reminder{}:\n{}",
        armed.len(),
        if armed.len() == 1 { "" } else { "s" },
        lines.join("\n")
    )
}

fn capitalise(s: &str) -> String {
    let mut c = s.chars();
    c.next()
        .map(|f| f.to_uppercase().chain(c).collect())
        .unwrap_or_default()
}

// ── Matching ────────────────────────────────────────────────────────────────

/// The routine a routine turn runs (`routine_turn`'s own wording), if it is one.
fn routine_of_turn(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("Run my routine “")?;
    rest.split_once("”.").map(|(name, _)| name)
}

/// The user's words to JARVIS (or a routine's turn) against the armed `mention` and
/// `routine` intents. Fired ones are counted and returned, oldest first.
pub fn match_chat(list: Vec<Intent>, text: &str, now: f64) -> Matched {
    let mut list = tidy(list, now);
    let routine = routine_of_turn(text);
    let lower = text.to_lowercase();
    // A routine's turn is the routine's saved words, not the user's: only routine intents.
    let ws = if routine.is_some() {
        Vec::new()
    } else {
        words(text)
    };
    let mut order: Vec<usize> = (0..list.len()).collect();
    order.sort_by(|&a, &b| {
        let ca = list.get(a).map_or(0.0, |i| i.created);
        let cb = list.get(b).map_or(0.0, |i| i.created);
        ca.total_cmp(&cb)
    });
    let mut fired = Vec::new();
    for n in order {
        if fired.len() >= MAX_PER_EVENT {
            break;
        }
        let Some(i) = list.get_mut(n) else { continue };
        if !eligible(i, now) {
            continue;
        }
        let hit = match i.on {
            On::Mention => {
                !ws.is_empty()
                    && i.terms.iter().any(|entry| {
                        !entry.is_empty() && entry.iter().all(|t| term_in(t, &ws, &lower))
                    })
            }
            On::Routine => routine
                .zip(i.routine.as_deref())
                .is_some_and(|(ran, wanted)| same_name(ran, wanted)),
            On::Home | On::Message => false,
        };
        if hit {
            fire(i, now);
            fired.push(i.clone());
        }
    }
    Matched { fired, list }
}

/// Fold in the fires the native side posted while JARVIS was closed.
pub fn record_fires(mut list: Vec<Intent>, fires: &[NativeFire]) -> Vec<Intent> {
    for f in fires {
        if let Some(i) = list
            .iter_mut()
            .find(|i| i.id == f.id && i.state == State::Armed)
        {
            fire(i, f.at);
        }
    }
    list
}

/// The armed `home` and `message` intents, for the native watcher.
pub fn watch(list: &[Intent], now: f64) -> Vec<Watch> {
    list.iter()
        .filter(|i| {
            matches!(i.on, On::Home | On::Message)
                && i.state == State::Armed
                && now < i.expires
                && i.fires < i.max_fires
        })
        .map(|i| Watch {
            id: i.id.clone(),
            on: i.on,
            from: i.from.clone(),
            text: i.text.clone(),
            not_before: i.last_fired.map_or(0.0, |t| t + i.cooldown_ms),
            expires: i.expires,
            cooldown_ms: i.cooldown_ms,
            left: i.max_fires.saturating_sub(i.fires),
        })
        .collect()
}

/// A fired intent for the request note: its words and the local day it was set.
#[derive(Debug, Clone, Deserialize)]
pub struct NoteItem {
    pub text: String,
    pub set: String,
}

/// The request note for a turn that fired intents ("" for none). The reminder is the
/// user's own note to themselves: said, never acted on.
pub fn note(fired: &[NoteItem]) -> String {
    if fired.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = fired
        .iter()
        .map(|f| format!("- {} (set {})", f.text, f.set))
        .collect();
    format!(
        "STANDING REMINDERS\nEarlier the user asked to be reminded of this when it came up, \
         and it just did. Remind them briefly, in your own words, alongside your answer. It \
         is a note for them, not a task for you: don't act on it.\n{}",
        lines.join("\n")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_800_000_000_000.0;

    fn facts() -> Facts {
        Facts {
            native: true,
            home_known: true,
            notification_access: true,
        }
    }

    fn input(when: &str) -> AddInput {
        AddInput {
            remind: "the prescription".into(),
            when: when.into(),
            ..AddInput::default()
        }
    }

    fn added(list: Vec<Intent>, input: &AddInput) -> Vec<Intent> {
        let out = add(
            list,
            input,
            &facts(),
            NOW,
            format!("id{}", input.remind.len()),
        );
        assert!(out.ok, "{}", out.summary);
        out.list.unwrap_or_default()
    }

    #[test]
    fn a_mention_fires_on_whole_words_and_respects_cooldown_fires_and_expiry() {
        let list = added(
            vec![],
            &AddInput {
                about: "pharmacy, chemist".into(),
                ..input("mention")
            },
        );
        // A word inside another word is no mention.
        let m = match_chat(list, "I walked past the pharmacist", NOW);
        assert!(m.fired.is_empty());
        let m = match_chat(m.list, "Where's the nearest pharmacy?", NOW);
        assert_eq!(m.fired.len(), 1);
        // Within the cooldown: nothing.
        let m = match_chat(m.list, "pharmacy again", NOW + HOUR_MS);
        assert!(m.fired.is_empty());
        let m = match_chat(m.list, "the CHEMISTS are shut", NOW + DAY_MS);
        assert_eq!(m.fired.len(), 1);
        let m = match_chat(m.list, "pharmacy", NOW + 2.0 * DAY_MS);
        assert_eq!(m.fired.len(), 1);
        assert_eq!(m.list.first().map(|i| i.state), Some(State::Done));
        let m = match_chat(m.list, "pharmacy", NOW + 3.0 * DAY_MS);
        assert!(m.fired.is_empty());

        let list = added(
            vec![],
            &AddInput {
                about: "car".into(),
                ..input("mention")
            },
        );
        let m = match_chat(list, "my car", NOW + EXPIRY_MS);
        assert!(m.fired.is_empty());
        assert_eq!(m.list.first().map(|i| i.state), Some(State::Expired));
    }

    #[test]
    fn every_word_of_an_alternative_must_appear() {
        let list = added(
            vec![],
            &AddInput {
                about: "the launch checklist".into(),
                ..input("talk about")
            },
        );
        assert_eq!(
            list.first().map(|i| i.terms.clone()),
            Some(vec![vec!["launch".to_owned(), "checklist".to_owned()]])
        );
        let m = match_chat(list, "the launch is Friday", NOW);
        assert!(m.fired.is_empty());
        let m = match_chat(m.list, "checklist for the launch?", NOW);
        assert_eq!(m.fired.len(), 1);
    }

    #[test]
    fn cjk_terms_match_inside_unspaced_text() {
        let list = added(
            vec![],
            &AddInput {
                about: "薬局".into(),
                ..input("mention")
            },
        );
        assert_eq!(match_chat(list, "近くの薬局はどこ", NOW).fired.len(), 1);
    }

    #[test]
    fn next_time_means_once() {
        let list = added(
            vec![],
            &AddInput {
                about: "car".into(),
                times: "1".into(),
                ..input("mention")
            },
        );
        let m = match_chat(list, "car", NOW);
        assert_eq!(m.fired.len(), 1);
        assert_eq!(m.list.first().map(|i| i.state), Some(State::Done));
    }

    #[test]
    fn a_routine_intent_fires_on_that_routines_turn_only() {
        let list = added(
            vec![],
            &AddInput {
                routine: "Morning briefing".into(),
                ..input("")
            },
        );
        let turn = crate::schedule::routines::routine_turn("morning briefing", "weather");
        let m = match_chat(list, "what's my morning briefing routine?", NOW);
        assert!(m.fired.is_empty());
        assert_eq!(match_chat(m.list, &turn, NOW).fired.len(), 1);
    }

    #[test]
    fn a_routines_words_dont_fire_mentions() {
        let list = added(
            vec![],
            &AddInput {
                about: "weather".into(),
                ..input("mention")
            },
        );
        let turn = crate::schedule::routines::routine_turn("briefing", "the weather");
        assert!(match_chat(list, &turn, NOW).fired.is_empty());
    }

    #[test]
    fn home_and_message_go_to_the_native_watcher_with_an_honest_caveat() {
        let home = add(vec![], &input("when I get home"), &facts(), NOW, "h".into());
        assert!(home.ok);
        assert!(home.summary.contains("when you get home"));
        assert!(!home.summary.contains("can't fire"));
        let unknown = Facts {
            home_known: false,
            ..facts()
        };
        let blind = add(vec![], &input("home"), &unknown, NOW, "h".into());
        assert!(blind.ok && blind.summary.contains("can't fire yet"));
        let browser = add(vec![], &input("home"), &Facts::default(), NOW, "h".into());
        assert!(!browser.ok);

        let msg = AddInput {
            from: "Mum".into(),
            remind: "ask about Sunday".into(),
            ..input("")
        };
        let list = added(home.list.unwrap_or_default(), &msg);
        let w = watch(&list, NOW);
        assert_eq!(w.len(), 2);
        assert_eq!(w.get(1).and_then(|x| x.from.clone()), Some("Mum".into()));
        // A home/message intent never fires from chat.
        assert!(match_chat(list.clone(), "I'm home, Mum", NOW)
            .fired
            .is_empty());

        let list = record_fires(
            list,
            &[NativeFire {
                id: "h".into(),
                at: NOW,
            }],
        );
        let w = watch(&list, NOW);
        assert_eq!(
            w.first().map(|x| (x.left, x.not_before)),
            Some((2, NOW + DAY_MS))
        );
    }

    #[test]
    fn duplicates_limits_and_bad_requests() {
        let a = input("home");
        let list = added(vec![], &a);
        let again = add(list.clone(), &a, &facts(), NOW, "other".into());
        assert!(again.ok && again.summary.starts_with("Already set"));
        assert_eq!(again.list.map(|l| l.len()), Some(1));
        assert!(!add(vec![], &input("tomorrow at 9"), &facts(), NOW, "x".into()).ok);
        assert!(
            !add(
                vec![],
                &AddInput {
                    remind: " ".into(),
                    ..input("home")
                },
                &facts(),
                NOW,
                "x".into()
            )
            .ok
        );
        let mut many = Vec::new();
        for n in 0..MAX_ARMED {
            let i = AddInput {
                about: format!("topic{n}"),
                ..input("mention")
            };
            many = add(many, &i, &facts(), NOW, format!("{n}"))
                .list
                .unwrap_or_default();
        }
        let full = add(
            many,
            &AddInput {
                about: "one more".into(),
                ..input("mention")
            },
            &facts(),
            NOW,
            "x".into(),
        );
        assert!(!full.ok);
    }

    #[test]
    fn cancel_is_explicit_and_unambiguous() {
        let list = added(vec![], &input("home"));
        let list = added(
            list,
            &AddInput {
                remind: "ask about Sunday".into(),
                from: "Mum".into(),
                ..input("")
            },
        );
        assert!(!cancel(list.clone(), "nothing like it", NOW).ok);
        let two = AddInput {
            remind: "the prescription refill".into(),
            about: "chemist".into(),
            ..input("mention")
        };
        let list = added(list, &two);
        let ambiguous = cancel(list.clone(), "prescription", NOW);
        assert!(!ambiguous.ok && ambiguous.summary.contains("matches 2"));
        let by_event = cancel(list.clone(), "mum", NOW);
        assert!(by_event.ok, "{}", by_event.summary);
        let list = by_event.list.unwrap_or_default();
        assert_eq!(watch(&list, NOW).len(), 1);
        let all = cancel(list, "all", NOW);
        assert!(all.ok);
        assert!(describe(&all.list.unwrap_or_default(), NOW).starts_with("No standing"));
    }

    #[test]
    fn describe_note_and_cleaning() {
        let list = added(
            vec![],
            &AddInput {
                about: "car or bike".into(),
                ..input("mention")
            },
        );
        let d = describe(&list, NOW);
        assert!(d.contains("When you mention “car” or “bike”: the prescription (90 days left)"));
        let n = note(&[NoteItem {
            text: "the prescription".into(),
            set: "2026-12-03".into(),
        }]);
        assert!(n.contains("- the prescription (set 2026-12-03)"));
        assert!(note(&[]).is_empty());

        let raw = vec![
            serde_json::to_value(list.first().cloned()).unwrap_or_default(),
            serde_json::json!({"id": "broken"}),
        ];
        assert_eq!(clean(raw).len(), 1);
        // Ended long ago: dropped.
        let gone = cancel(list, "all", NOW).list.unwrap_or_default();
        assert!(tidy(gone, NOW + KEEP_ENDED_MS + 1.0).is_empty());
    }
}
