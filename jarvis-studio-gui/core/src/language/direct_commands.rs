//! Complete one-step commands, run without asking a model.
//! Port of `src/brain/directCommands.ts` (its tests run against this module).
//!
//! An anchored whole-command grammar: ambiguous, relative and compound requests
//! ("open it", "set a timer for 5 minutes and call Mom") are left to the model.
//! [`direct_chain`] is the one way round that for a compound request: two to six of
//! these commands joined by "and", "then", a comma… ("turn on the torch and set volume
//! to 40") run in order, still without a model, when every part is one.

use super::jsval::js_string_or_empty;
use super::reply_checks::{partial_reply, Outcome};
use super::types::Args;
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A direct command, in the `ToolCall` shape (`{id: "direct", name, args}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DirectCall {
    pub id: &'static str,
    #[serde(flatten)]
    pub command: DirectCommand,
}

/// The tool a direct command calls, with its arguments.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "name", content = "args", rename_all = "snake_case")]
pub enum DirectCommand {
    SetVolume { level: u32 },
    SetTimer { seconds: u64 },
    DeviceControl { action: &'static str },
    GetTime {},
    GetDay {},
    OpenApplication { name: String },
    SetAlarm { hour: u32, minute: u32 },
    CallContact { to: String, app: &'static str },
}

/// Only names that are an app on practically every phone: anything else ("open it",
/// "open my emails", "open youtube.com") needs the model.
/// A fixed list — match Android's installed app labels if people want every app.
const OPEN_APP: &str = r"^(?:open|launch) (?:the )?(whatsapp|youtube music|youtube|spotify|instagram|facebook|snapchat|telegram|discord|reddit|netflix|chrome|gmail|google maps|maps|photos|gallery|camera|settings|clock|calendar|calculator|contacts|phone|messages|play store)(?: app)?$";

/// `(subject pattern, action when on, action when off)`.
type Switch = (&'static str, &'static str, &'static str);

const SWITCHES: [Switch; 5] = [
    ("(?:flash ?light|torch)", "flashlight_on", "flashlight_off"),
    ("(?:do not disturb|dnd)(?: mode)?", "dnd_on", "dnd_off"),
    (
        "(?:auto[- ]?rotat(?:e|ion)|screen rotation)",
        "auto_rotate_on",
        "auto_rotate_off",
    ),
    ("silent mode", "ringer_silent", "ringer_normal"),
    (
        "(?:vibrate|vibration) mode",
        "ringer_vibrate",
        "ringer_normal",
    ),
];

/// One-step phone actions with no on/off.
const ACTIONS: [(&str, &str); 4] = [
    (
        r"^lock (?:my |the )?(?:phone|screen|device)$",
        "lock_screen",
    ),
    (
        r"^(?:put|set|switch) (?:my |the )?phone (?:on|to|in)(?:to)? silent(?: mode)?$",
        "ringer_silent",
    ),
    (
        r"^(?:put|set|switch) (?:my |the )?phone (?:on|to|in)(?:to)? vibrat(?:e|ion)(?: mode)?$",
        "ringer_vibrate",
    ),
    (
        r"^(?:put|set|switch) (?:my |the )?phone (?:back )?(?:on|to)(?: normal| ring| sound)(?: mode)?$",
        "ringer_normal",
    ),
];

/// Media actions: skipped while a TV is paired, when "pause" and "next" are about
/// the TV (index.ts PAIRED TV).
const MEDIA: [(&str, &str); 6] = [
    (
        r"^(?:pause|stop) (?:the |my )?(?:music|song|playback)$",
        "media_pause",
    ),
    (
        r"^(?:resume|unpause|continue) (?:the |my )?(?:music|song|playback)$",
        "media_play",
    ),
    (
        r"^(?:(?:play|go to) (?:the )?next|next|skip(?: the| this)?) (?:song|track)$",
        "media_next",
    ),
    (
        r"^(?:(?:play|go (?:back )?to) (?:the )?previous|previous|go back a) (?:song|track)$",
        "media_previous",
    ),
    (
        r"^(?:turn (?:the )?volume up|turn up the volume|volume up)$",
        "volume_up",
    ),
    (
        r"^(?:turn (?:the )?volume down|turn down the volume|volume down)$",
        "volume_down",
    ),
];

/// "Call …" words that are not someone to call, or that make it a request for later.
const NOT_A_NAME: &str = r"^(?:it|me|us|them|him|her|back|off|that|this|the|a|an|someone|somebody|anyone)$|^(?:later|tomorrow|tonight|when|after|before|at|in|and|then|about|if|of|for)$";

/// The longest timer the Clock app takes (a signed 32-bit count of seconds).
const MAX_TIMER_SECONDS: u64 = 2_147_483_647;

/// The command a whole request is, or `None` for the model. `tv`: a TV is paired,
/// so media words are left to the model (they may mean the TV).
pub fn direct_command(text: &str, tv: bool) -> Option<DirectCall> {
    command(text, tv).map(|command| DirectCall {
        id: "direct",
        command,
    })
}

/// The most steps one chained request runs without a model.
pub const MAX_CHAIN: usize = 6;

/// What joins the commands of one request: a comma or semicolon, a sentence break, or
/// "and", "then", "also", "after that", "&", "+" and Hinglish "aur", "phir", "fir".
/// "And then", ", and" and ". Then" leave a joining word at the start of the next part
/// for [`CHAIN_LEAD`] to take off.
const CHAIN_JOIN: &str =
    r"\s*[,;]\s*|[.!?]\s+|\s+(?:and|then|also|after that|&|\+|aur|phir|fir)\s+";

/// Joining words and a "please" at the start of a part: "and then", "also", "please".
const CHAIN_LEAD: &str = r"^(?:(?:and|then|also|after that|aur|phir|fir|please),?(?:\s+|$))+";

/// A bare "on" or "off" that means the previous part's switch: "turn the torch on then
/// off", "… and back on", "… then off again", "… then turn it off".
const BARE_STATE: &str = r"^(?:(?:turn|switch) it )?(?:back )?(on|off)(?: again)?$";

/// The commands a request chains, in order, or `None` for the model: two to
/// [`MAX_CHAIN`] parts joined by [`CHAIN_JOIN`], each one whole direct command
/// ("open Spotify and turn the volume up"). A lone command is [`direct_command`]'s, and
/// one part that isn't a command sends the whole request to the model ("set volume to
/// 40 and play lofi"). Only a switch may be left half-said, and only right after a part
/// that switched something: "turn on the torch and do not disturb", "turn off dnd and the
/// flashlight", "turn the torch on then off". A call opens the dialer and waits for
/// approval, so it may only come last.
pub fn direct_chain(text: &str, tv: bool) -> Option<Vec<DirectCall>> {
    let said = unwrap_politeness(text);
    let parts: Vec<String> = js::re(CHAIN_JOIN, "i")
        .split(&said)
        .map(|part| {
            js::re(CHAIN_LEAD, "i")
                .replace(js::trim(part), "")
                .into_owned()
        })
        .filter(|part| !js::trim(part).is_empty())
        .collect();
    if !(2..=MAX_CHAIN).contains(&parts.len()) {
        return None;
    }
    let mut calls = Vec::with_capacity(parts.len());
    // The switch the part before turned on or off.
    let mut previous: Option<(Switch, bool)> = None;
    for part in &parts {
        let input = unwrap_politeness(part).to_lowercase();
        let flipped = switch(&input).or_else(|| carried(&input, previous?));
        let command = match flipped {
            Some((switch, state)) => switched(switch, state),
            None => command(part, tv)?,
        };
        previous = flipped;
        calls.push(DirectCall {
            id: "direct",
            command,
        });
    }
    let call_before_the_end = calls
        .iter()
        .rev()
        .skip(1)
        .any(|c| matches!(c.command, DirectCommand::CallContact { .. }));
    (!call_before_the_end).then_some(calls)
}

/// A part that says only half of a switch, completed from the part before: its switch
/// for a bare "on"/"off", its on or off for a bare switch ("… and the flashlight").
fn carried(input: &str, (switch, state): (Switch, bool)) -> Option<(Switch, bool)> {
    if let Some(m) = js::re(BARE_STATE, "").captures(input) {
        return Some((switch, m.get(1)?.as_str() == "on"));
    }
    SWITCHES
        .into_iter()
        .find(|(subject, _, _)| {
            js::test(
                &format!("^(?:the |my )?{subject}(?: too| as well| bhi)?$"),
                "",
                input,
            )
        })
        .map(|other| (other, state))
}

/// A step of a chain: its call's `name` and `args`.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
pub struct Step {
    pub name: String,
    #[serde(default)]
    pub args: Args,
}

/// What a chained request answers: its reply and its status (`ResultStatus`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ChainReply {
    pub reply: String,
    pub status: &'static str,
}

/// Statuses from best to worst (`ResultStatus` in results.ts).
const STATUSES: [&str; 5] = ["succeeded", "partial", "unverified", "blocked", "failed"];

/// The reply to a chained request, in its receipts' own words, and its status. `ran`:
/// the receipts of the steps that ran, in order; `not_run`: the calls STOP kept from
/// running. When every step ran and succeeded it is the receipts as sentences
/// ("Flashlight on. Do Not Disturb on."). Otherwise it is the labelled list the model
/// path gives ([`partial_reply`]: an unconfirmed alarm is marked "(unconfirmed)", never
/// read as done), then the steps that didn't run. The status is `succeeded` only when
/// every step ran and succeeded, otherwise the worst step's; a step that never ran
/// counts as `partial`, and nothing run at all as `failed`.
pub fn chain_reply(ran: &[Outcome], not_run: &[Step]) -> ChainReply {
    if ran.is_empty() {
        return ChainReply {
            reply: "Stopped. None of that ran.".to_owned(),
            status: "failed",
        };
    }
    let status = ran
        .iter()
        .map(status_of)
        .chain((!not_run.is_empty()).then_some("partial"))
        .max_by_key(|status| STATUSES.iter().position(|s| s == status))
        .unwrap_or("failed");
    if status == "succeeded" {
        return ChainReply {
            reply: sentences(ran),
            status,
        };
    }
    let mut reply = partial_reply(ran, !not_run.is_empty());
    if !not_run.is_empty() {
        let steps: Vec<String> = not_run.iter().map(describe).collect();
        reply.push_str(&format!(
            " Stopped, so {} didn't run: {}.",
            if steps.len() == 1 { "this" } else { "these" },
            steps.join(", ")
        ));
    }
    ChainReply { reply, status }
}

/// A receipt's status; `succeeded` only with `ok` too, anything unknown `failed`.
fn status_of(r: &Outcome) -> &'static str {
    let named = STATUSES
        .into_iter()
        .find(|s| r.status.as_deref().unwrap_or("succeeded") == *s);
    match named {
        Some("succeeded") if r.ok != Some(true) => "failed",
        Some(status) => status,
        None => "failed",
    }
}

/// The receipts' own words, each a sentence: "Flashlight on. Volume 40% confirmed."
fn sentences(ran: &[Outcome]) -> String {
    let said: Vec<String> = ran
        .iter()
        .map(|r| js::trim(r.summary.as_deref().unwrap_or_default()))
        .filter(|summary| !summary.is_empty())
        .map(|summary| {
            if js::test(r"[.!?…]$", "", summary) {
                summary.to_owned()
            } else {
                format!("{summary}.")
            }
        })
        .collect();
    if said.is_empty() {
        "Done, sir.".to_owned()
    } else {
        said.join(" ")
    }
}

/// A step of a chain in words: "turn Do Not Disturb on", "set an alarm for 7:30 AM". What
/// the step's own journaled run is for, and what a stopped chain's reply says didn't run.
pub fn describe(step: &Step) -> String {
    let text = |key: &str| js_string_or_empty(step.args.get(key));
    let number = |key: &str| step.args.get(key).and_then(Value::as_u64).unwrap_or(0);
    match step.name.as_str() {
        "device_control" => device_words(&text("action")),
        "set_volume" => format!("set the volume to {}%", number("level")),
        "set_timer" => format!("set a timer for {}", duration(number("seconds"))),
        "set_alarm" => format!(
            "set an alarm for {}",
            clock_time(number("hour"), number("minute"))
        ),
        "get_time" => "tell you the time".to_owned(),
        "get_day" => "tell you the date".to_owned(),
        "open_application" => format!("open {}", text("name")),
        "call_contact" if text("app") == "whatsapp" => format!("call {} on WhatsApp", text("to")),
        "call_contact" => format!("call {}", text("to")),
        other => other.replace('_', " "),
    }
}

/// A `device_control` action a direct command can take, in words.
fn device_words(action: &str) -> String {
    let words = match action {
        "flashlight_on" => "turn the flashlight on",
        "flashlight_off" => "turn the flashlight off",
        "dnd_on" => "turn Do Not Disturb on",
        "dnd_off" => "turn Do Not Disturb off",
        "auto_rotate_on" => "turn auto-rotate on",
        "auto_rotate_off" => "turn auto-rotate off",
        "ringer_silent" => "put the phone on silent",
        "ringer_vibrate" => "put the phone on vibrate",
        "ringer_normal" => "set the ringer back to normal",
        "lock_screen" => "lock the screen",
        "media_pause" => "pause the music",
        "media_play" => "resume the music",
        "media_next" => "skip to the next track",
        "media_previous" => "go back a track",
        "volume_up" => "turn the volume up",
        "volume_down" => "turn the volume down",
        other => return other.replace('_', " "),
    };
    words.to_owned()
}

/// "5 minutes", "2 hours", "1 second": a timer length in its largest whole unit.
fn duration(seconds: u64) -> String {
    let (count, unit) = if seconds > 0 && seconds.is_multiple_of(3600) {
        (seconds / 3600, "hour")
    } else if seconds > 0 && seconds.is_multiple_of(60) {
        (seconds / 60, "minute")
    } else {
        (seconds, "second")
    };
    format!("{count} {unit}{}", if count == 1 { "" } else { "s" })
}

/// "7:30 AM", "12:00 PM" for a 24-hour `hour`.
fn clock_time(hour: u64, minute: u64) -> String {
    let half = if hour < 12 { "AM" } else { "PM" };
    let twelve = match hour % 12 {
        0 => 12,
        h => h,
    };
    format!("{twelve}:{minute:02} {half}")
}

fn command(text: &str, tv: bool) -> Option<DirectCommand> {
    let said = unwrap_politeness(text);
    let input = said.to_lowercase();
    if let Some(volume) = set_volume(&input) {
        return Some(volume);
    }
    if let Some(timer) = set_timer(&input) {
        return Some(timer);
    }
    if let Some((subject, state)) = switch(&input) {
        return Some(switched(subject, state));
    }
    let media: &[(&str, &str)] = if tv { &[] } else { &MEDIA };
    for (pattern, action) in ACTIONS.iter().chain(media) {
        if js::test(pattern, "", &input) {
            return Some(DirectCommand::DeviceControl { action });
        }
    }
    if js::test(
        r"^(?:what's the time|what is the time|what time is it)(?: now| right now)?\??$",
        "",
        &input,
    ) {
        return Some(DirectCommand::GetTime {});
    }
    if js::test(
        r"^(?:what's|what is) (?:the date|today's date)(?: today)?\??$|^what day is (?:it|today)(?: today)?\??$",
        "",
        &input,
    ) {
        return Some(DirectCommand::GetDay {});
    }
    if let Some(app) = js::re(OPEN_APP, "i").captures(&said).and_then(|m| m.get(1)) {
        return Some(DirectCommand::OpenApplication {
            name: app.as_str().to_owned(),
        });
    }
    alarm(&input).or_else(|| call(&said))
}

/// The request without "hey Jarvis", "please", "for me" and a polite "can you …?"
/// ("Can you …?" is the same request asked politely; a bare "…?" stays a question).
fn unwrap_politeness(text: &str) -> String {
    let steps: [(&str, &str, &str); 6] = [
        (r"^(?:hey )?jarvis[,.:!]? +", "i", ""),
        (r"^please,? ", "i", ""),
        (
            r"^(?:can|could|would|will) you (?:please )?(.+?)\??$",
            "i",
            "${1}",
        ),
        (r"[.!]$", "", ""),
        (r",? please$", "i", ""),
        (r" for me$", "i", ""),
    ];
    let mut said = js::trim(text).replace('’', "'");
    for (pattern, flags, with) in steps {
        said = js::re(pattern, flags).replace(&said, with).into_owned();
    }
    said
}

fn set_volume(input: &str) -> Option<DirectCommand> {
    let m = js::re(
        r"^(?:set|change) (?:the |my )?(?:media )?volume to (\d{1,3})(?:%| percent)?$",
        "",
    )
    .captures(input)?;
    let level: u32 = m.get(1)?.as_str().parse().ok()?;
    (level <= 100).then_some(DirectCommand::SetVolume { level })
}

fn set_timer(input: &str) -> Option<DirectCommand> {
    let m = js::re(
        r"^(?:set|start) (?:a |the )?timer for ([1-9]\d{0,6}) (seconds?|minutes?|hours?)$",
        "",
    )
    .captures(input)?;
    let count: u64 = m.get(1)?.as_str().parse().ok()?;
    let unit = m.get(2)?.as_str();
    let per = if unit.starts_with("hour") {
        3600
    } else if unit.starts_with("minute") {
        60
    } else {
        1
    };
    let seconds = count * per;
    (seconds <= MAX_TIMER_SECONDS).then_some(DirectCommand::SetTimer { seconds })
}

/// Which of [`SWITCHES`] `input` turns on or off, and `true` for on.
fn switch(input: &str) -> Option<(Switch, bool)> {
    SWITCHES
        .into_iter()
        .find_map(|switch| on_off(input, switch.0).map(|state| (switch, state)))
}

/// The command that turns `switch` on or off.
fn switched((_, on, off): Switch, state: bool) -> DirectCommand {
    DirectCommand::DeviceControl {
        action: if state { on } else { off },
    }
}

/// "turn on X", "turn X off", "X on", "enable X" → `Some(true)` for on, `Some(false)`
/// for off. `subject` is a pattern, composed into the grammar (and cached by it).
fn on_off(input: &str, subject: &str) -> Option<bool> {
    let grammar = format!(
        "^(?:(?:turn|switch) (on|off) (?:the |my )?{subject}|(?:turn|switch) (?:the |my )?{subject} (on|off)|{subject} (on|off)|(enable|disable) (?:the |my )?{subject})$"
    );
    let m = js::re(&grammar, "").captures(input)?;
    Some(match m.get(1).or(m.get(2)).or(m.get(3)) {
        Some(word) => word.as_str() == "on",
        None => m.get(4).is_some_and(|w| w.as_str() == "enable"),
    })
}

fn alarm(input: &str) -> Option<DirectCommand> {
    let m = js::re(
        r"^(?:(?:set|create|make) (?:an |my |the )?alarm (?:for|at)|wake me(?: up)? at) (\d{1,2})(?:[:.](\d{2}))? ?([ap])\.?m\.?$",
        "",
    )
    .captures(input)?;
    let hour: u32 = m.get(1)?.as_str().parse().ok()?;
    let minute: u32 = match m.get(2) {
        Some(min) => min.as_str().parse().ok()?,
        None => 0,
    };
    if !(1..=12).contains(&hour) || minute > 59 {
        return None;
    }
    let pm = m.get(3).is_some_and(|ap| ap.as_str() == "p");
    Some(DirectCommand::SetAlarm {
        hour: hour % 12 + if pm { 12 } else { 0 },
        minute,
    })
}

/// "call Mum", "dial my mom on WhatsApp": up to three words that make a name.
fn call(said: &str) -> Option<DirectCommand> {
    let m = js::re(r"^(?:call|dial) (?:my )?(.+?)( on whatsapp)?$", "i").captures(said)?;
    let who = m.get(1)?.as_str();
    let words: Vec<&str> = who.split(' ').collect();
    let not_a_name = |w: &&str| {
        !js::test(r"^[\p{L}\d'+-]+$", "u", w) || js::test(NOT_A_NAME, "", &w.to_lowercase())
    };
    if words.len() > 3 || words.iter().any(not_a_name) {
        return None;
    }
    Some(DirectCommand::CallContact {
        to: who.to_owned(),
        app: if m.get(2).is_some() {
            "whatsapp"
        } else {
            "phone"
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parsed(text: &str) -> Option<serde_json::Value> {
        direct_command(text, false).map(|c| serde_json::to_value(c).unwrap())
    }

    #[test]
    fn parses_complete_commands() {
        for (input, name, args) in [
            ("Set volume to 40%", "set_volume", json!({"level": 40})),
            (
                "set a timer for 5 minutes",
                "set_timer",
                json!({"seconds": 300}),
            ),
            (
                "Start timer for 2 hours please!",
                "set_timer",
                json!({"seconds": 7200}),
            ),
            (
                "switch the torch off",
                "device_control",
                json!({"action": "flashlight_off"}),
            ),
            (
                "flash light on please",
                "device_control",
                json!({"action": "flashlight_on"}),
            ),
            (
                "Open WhatsApp.",
                "open_application",
                json!({"name": "WhatsApp"}),
            ),
            (
                "Hey Jarvis, turn on the flashlight.",
                "device_control",
                json!({"action": "flashlight_on"}),
            ),
            (
                "turn off silent mode",
                "device_control",
                json!({"action": "ringer_normal"}),
            ),
            (
                "disable auto-rotate",
                "device_control",
                json!({"action": "auto_rotate_off"}),
            ),
            (
                "skip this song",
                "device_control",
                json!({"action": "media_next"}),
            ),
            (
                "Set an alarm for 7:30 a.m.",
                "set_alarm",
                json!({"hour": 7, "minute": 30}),
            ),
            (
                "set an alarm for 12 am",
                "set_alarm",
                json!({"hour": 0, "minute": 0}),
            ),
            (
                "wake me up at 6 pm",
                "set_alarm",
                json!({"hour": 18, "minute": 0}),
            ),
            ("What time is it?", "get_time", json!({})),
            ("what’s today’s date", "get_day", json!({})),
            (
                "call my mom on WhatsApp",
                "call_contact",
                json!({"to": "mom", "app": "whatsapp"}),
            ),
            (
                "Can you turn off the torch for me please?",
                "device_control",
                json!({"action": "flashlight_off"}),
            ),
            (
                "could you call Mum?",
                "call_contact",
                json!({"to": "Mum", "app": "phone"}),
            ),
        ] {
            assert_eq!(
                parsed(input),
                Some(json!({"id": "direct", "name": name, "args": args})),
                "{input}"
            );
        }
    }

    #[test]
    fn leaves_ambiguous_or_compound_input_to_the_model() {
        for input in [
            "set volume to 101",
            "set volume to 4.5",
            "set a timer for 0 minutes",
            "set a timer for 9999999 hours",
            "set a timer for 5 minutes and call Mom",
            "open it",
            "open Spotify and play lofi",
            "turn on the light",
            "call me later",
            "call it a day",
            "call mom and tell her I'm late",
            "set an alarm for 13:30 pm",
            "set an alarm for 7:75 am",
            "pause",
            "can you call me later?",
        ] {
            assert_eq!(parsed(input), None, "{input}");
        }
    }

    #[test]
    fn leaves_media_words_to_the_model_while_a_tv_is_paired() {
        assert_eq!(direct_command("pause the music", true), None);
        assert_eq!(
            direct_command("lock my phone", true).map(|c| c.command),
            Some(DirectCommand::DeviceControl {
                action: "lock_screen"
            })
        );
    }

    /// A chain as `[name, args]` pairs, every call's id checked on the way.
    fn chain(text: &str, tv: bool) -> Option<Vec<serde_json::Value>> {
        direct_chain(text, tv).map(|calls| {
            calls
                .into_iter()
                .map(|call| {
                    let v = serde_json::to_value(call).unwrap();
                    assert_eq!(v["id"], "direct");
                    json!([v["name"], v["args"]])
                })
                .collect()
        })
    }

    fn device(action: &str) -> serde_json::Value {
        json!(["device_control", {"action": action}])
    }

    #[test]
    fn runs_a_chain_of_direct_commands_in_order() {
        for (input, expected) in [
            (
                "turn on the torch and set volume to 40",
                vec![
                    device("flashlight_on"),
                    json!(["set_volume", {"level": 40}]),
                ],
            ),
            (
                "Open Spotify and turn the volume up",
                vec![
                    json!(["open_application", {"name": "Spotify"}]),
                    device("volume_up"),
                ],
            ),
            (
                "set an alarm for 7am, then turn on do not disturb",
                vec![
                    json!(["set_alarm", {"hour": 7, "minute": 0}]),
                    device("dnd_on"),
                ],
            ),
            (
                "Set an alarm for 7:30 a.m. and lock my phone.",
                vec![
                    json!(["set_alarm", {"hour": 7, "minute": 30}]),
                    device("lock_screen"),
                ],
            ),
            (
                "Hey Jarvis, pause the music. Then turn off the flashlight please!",
                vec![device("media_pause"), device("flashlight_off")],
            ),
            (
                "what time is it and what's the date?",
                vec![json!(["get_time", {}]), json!(["get_day", {}])],
            ),
            (
                "Can you turn the volume down & skip this song?",
                vec![device("volume_down"), device("media_next")],
            ),
            (
                "set a timer for 10 minutes and then call mum on WhatsApp",
                vec![
                    json!(["set_timer", {"seconds": 600}]),
                    json!(["call_contact", {"to": "mum", "app": "whatsapp"}]),
                ],
            ),
            (
                "put my phone on vibrate; after that set the volume to 20%",
                vec![
                    device("ringer_vibrate"),
                    json!(["set_volume", {"level": 20}]),
                ],
            ),
            (
                "lock my phone + pause the music",
                vec![device("lock_screen"), device("media_pause")],
            ),
            (
                "Turn on DND, and also please set a timer for 5 minutes for me",
                vec![device("dnd_on"), json!(["set_timer", {"seconds": 300}])],
            ),
            // The same command twice is two steps, not one.
            (
                "volume up and volume up",
                vec![device("volume_up"), device("volume_up")],
            ),
            (
                "torch on, dnd on, volume up, lock my phone, what time is it and call Mum",
                vec![
                    device("flashlight_on"),
                    device("dnd_on"),
                    device("volume_up"),
                    device("lock_screen"),
                    json!(["get_time", {}]),
                    json!(["call_contact", {"to": "Mum", "app": "phone"}]),
                ],
            ),
        ] {
            assert_eq!(chain(input, false), Some(expected), "{input}");
        }
    }

    #[test]
    fn a_switch_part_may_leave_its_subject_or_its_state_to_the_part_before() {
        for (input, expected) in [
            (
                "turn on the torch and do not disturb",
                vec![device("flashlight_on"), device("dnd_on")],
            ),
            (
                "turn off dnd and the flashlight",
                vec![device("dnd_off"), device("flashlight_off")],
            ),
            (
                "turn the torch on then off",
                vec![device("flashlight_on"), device("flashlight_off")],
            ),
            (
                "switch off the torch, then back on again",
                vec![device("flashlight_off"), device("flashlight_on")],
            ),
            (
                "turn on the torch then turn it off",
                vec![device("flashlight_on"), device("flashlight_off")],
            ),
            (
                "turn on dnd and the torch too",
                vec![device("dnd_on"), device("flashlight_on")],
            ),
            (
                "turn off dnd and silent mode",
                vec![device("dnd_off"), device("ringer_normal")],
            ),
            (
                "turn on the torch, dnd and auto-rotate",
                vec![
                    device("flashlight_on"),
                    device("dnd_on"),
                    device("auto_rotate_on"),
                ],
            ),
            (
                "turn on the torch then off then on",
                vec![
                    device("flashlight_on"),
                    device("flashlight_off"),
                    device("flashlight_on"),
                ],
            ),
        ] {
            assert_eq!(chain(input, false), Some(expected), "{input}");
        }
        // Only straight after a part that switched something.
        for input in [
            "set volume to 40 and the torch",
            "set volume to 40 and then off",
            "the torch and dnd on",
            "off and turn on the torch",
            "turn on the torch, set volume to 40 and dnd",
            "turn on the torch and the light",
            "turn on the torch and it",
        ] {
            assert_eq!(chain(input, false), None, "{input}");
        }
    }

    #[test]
    fn hinglish_joins_split_a_chain() {
        for (input, expected) in [
            (
                "turn on the torch aur set volume to 40",
                vec![
                    device("flashlight_on"),
                    json!(["set_volume", {"level": 40}]),
                ],
            ),
            (
                "torch on phir dnd on",
                vec![device("flashlight_on"), device("dnd_on")],
            ),
            (
                "torch on aur dnd bhi",
                vec![device("flashlight_on"), device("dnd_on")],
            ),
            (
                "Turn on the torch FIR lock my phone",
                vec![device("flashlight_on"), device("lock_screen")],
            ),
        ] {
            assert_eq!(chain(input, false), Some(expected), "{input}");
        }
    }

    #[test]
    fn leaves_media_chains_to_the_model_while_a_tv_is_paired() {
        assert_eq!(chain("pause the music and turn on the torch", true), None);
        assert_eq!(
            chain("turn on the torch and turn the volume up", true),
            None
        );
        assert!(chain("pause the music and turn on the torch", false).is_some());
        assert_eq!(
            chain("turn on the torch and lock my phone", true),
            Some(vec![device("flashlight_on"), device("lock_screen")])
        );
    }

    #[test]
    fn leaves_anything_but_a_whole_chain_to_the_model() {
        for input in [
            // One command is direct_command's: the single path is unchanged.
            "turn on the torch",
            "turn on the torch, please",
            "Can you turn off the torch for me please?",
            "call Mum",
            // One part that isn't a direct command.
            "turn on the torch and play lofi",
            "open Spotify and play lofi",
            "set volume to 40 and start music",
            "set a timer for 5 minutes and message Mom I'm late",
            "open it and turn on the torch",
            "set a timer for 1 hour and 20 minutes",
            "turn on the torch and",
            "rock and roll",
            "play rock and roll",
            "turn on the torch and do not disturb?",
            // A call may only come last, and only one person.
            "call mum and dad",
            "call mum and turn on the torch",
            "call mum and call dad",
            "call mum then set an alarm for 7am",
            // Seven parts.
            "torch on, dnd on, volume up, volume down, lock my phone, what time is it and what's the date",
        ] {
            assert_eq!(chain(input, false), None, "{input}");
        }
    }

    fn outcome(ok: bool, summary: &str, status: &str) -> Outcome {
        Outcome {
            ok: Some(ok),
            summary: Some(summary.into()),
            status: Some(status.into()),
        }
    }

    fn step(name: &str, args: serde_json::Value) -> Step {
        serde_json::from_value(json!({"name": name, "args": args})).unwrap()
    }

    const ALARM: &str =
        "Sent the 07:00 alarm request to your Clock app. Check there to confirm it was saved.";

    #[test]
    fn a_chain_that_all_succeeded_says_each_receipt() {
        assert_eq!(
            chain_reply(
                &[
                    outcome(true, "Flashlight on.", "succeeded"),
                    outcome(true, " Volume 40% confirmed ", "succeeded"),
                    outcome(true, "", "succeeded"),
                ],
                &[]
            ),
            ChainReply {
                reply: "Flashlight on. Volume 40% confirmed.".into(),
                status: "succeeded"
            }
        );
        let silent = chain_reply(&[outcome(true, "", "succeeded")], &[]);
        assert_eq!(silent.reply, "Done, sir.");
    }

    #[test]
    fn a_chain_says_which_step_is_unconfirmed_or_failed() {
        // A Clock intent is never confirmed: where things stand, not "done".
        assert_eq!(
            chain_reply(
                &[
                    outcome(false, ALARM, "unverified"),
                    outcome(true, "Do Not Disturb on.", "succeeded"),
                ],
                &[]
            ),
            ChainReply {
                reply: format!(
                    "Here's where that stands, sir: (unconfirmed) {ALARM} — Do Not Disturb on."
                ),
                status: "unverified"
            }
        );
        assert_eq!(
            chain_reply(
                &[
                    outcome(false, "No torch on this phone.", "failed"),
                    outcome(false, ALARM, "unverified"),
                    outcome(true, "Volume up.", "succeeded"),
                ],
                &[]
            ),
            ChainReply {
                reply: format!("I couldn't finish all of that, sir. Here's what I did get: (failed) No torch on this phone. — (unconfirmed) {ALARM} — Volume up."),
                status: "failed"
            }
        );
        let denied = chain_reply(
            &[
                outcome(true, "Flashlight on.", "succeeded"),
                outcome(
                    false,
                    "I didn't call that, sir — you didn't approve it.",
                    "blocked",
                ),
            ],
            &[],
        );
        assert_eq!(denied.status, "blocked");
        assert!(denied
            .reply
            .ends_with("(not done) I didn't call that, sir — you didn't approve it."));
        // `ok` must agree with a success, and an unknown status is a failure.
        assert_eq!(
            chain_reply(&[outcome(false, "x", "succeeded")], &[]).status,
            "failed"
        );
        assert_eq!(
            chain_reply(&[outcome(true, "x", "odd")], &[]).status,
            "failed"
        );
        // Six steps, every one quoted.
        let six: Vec<Outcome> = (1..=6)
            .map(|n| {
                if n == 3 {
                    outcome(false, "three failed", "failed")
                } else {
                    outcome(true, &format!("step {n}"), "succeeded")
                }
            })
            .collect();
        assert!(chain_reply(&six, &[])
            .reply
            .ends_with("step 1 — step 2 — (failed) three failed — step 4 — step 5 — step 6"));
    }

    #[test]
    fn a_stopped_chain_says_what_never_ran() {
        let stopped = chain_reply(
            &[outcome(true, "Flashlight on.", "succeeded")],
            &[
                step("device_control", json!({"action": "dnd_on"})),
                step("set_alarm", json!({"hour": 7, "minute": 30})),
                step("call_contact", json!({"to": "mum", "app": "whatsapp"})),
            ],
        );
        assert_eq!(
            stopped,
            ChainReply {
                reply: "I couldn't finish all of that, sir. Here's what I did get: Flashlight on. Stopped, so these didn't run: turn Do Not Disturb on, set an alarm for 7:30 AM, call mum on WhatsApp.".into(),
                status: "partial"
            }
        );
        // The worst of what ran still counts.
        assert_eq!(
            chain_reply(
                &[outcome(false, ALARM, "unverified")],
                &[step("device_control", json!({"action": "volume_up"}))]
            )
            .status,
            "unverified"
        );
        assert_eq!(
            chain_reply(
                &[],
                &[step("device_control", json!({"action": "volume_up"}))]
            ),
            ChainReply {
                reply: "Stopped. None of that ran.".into(),
                status: "failed"
            }
        );
    }

    #[test]
    fn describes_each_kind_of_step() {
        for (name, args, words) in [
            ("set_volume", json!({"level": 40}), "set the volume to 40%"),
            (
                "set_timer",
                json!({"seconds": 3600}),
                "set a timer for 1 hour",
            ),
            (
                "set_timer",
                json!({"seconds": 120}),
                "set a timer for 2 minutes",
            ),
            (
                "set_timer",
                json!({"seconds": 90}),
                "set a timer for 90 seconds",
            ),
            (
                "set_timer",
                json!({"seconds": 1}),
                "set a timer for 1 second",
            ),
            (
                "set_alarm",
                json!({"hour": 0, "minute": 5}),
                "set an alarm for 12:05 AM",
            ),
            (
                "set_alarm",
                json!({"hour": 12, "minute": 0}),
                "set an alarm for 12:00 PM",
            ),
            (
                "set_alarm",
                json!({"hour": 18, "minute": 30}),
                "set an alarm for 6:30 PM",
            ),
            ("get_time", json!({}), "tell you the time"),
            ("get_day", json!({}), "tell you the date"),
            (
                "open_application",
                json!({"name": "Spotify"}),
                "open Spotify",
            ),
            (
                "call_contact",
                json!({"to": "Mum", "app": "phone"}),
                "call Mum",
            ),
            (
                "device_control",
                json!({"action": "ringer_normal"}),
                "set the ringer back to normal",
            ),
            (
                "device_control",
                json!({"action": "media_previous"}),
                "go back a track",
            ),
        ] {
            assert_eq!(describe(&step(name, args)), words);
        }
    }
}
