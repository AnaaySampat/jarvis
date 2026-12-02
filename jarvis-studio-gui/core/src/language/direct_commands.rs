//! Complete one-step commands, run without asking a model.
//! Port of `src/brain/directCommands.ts` (its tests run against this module).
//!
//! An anchored whole-command grammar: ambiguous, relative and compound requests
//! ("open it", "set a timer for 5 minutes and call Mom") are left to the model.

use crate::js;
use serde::Serialize;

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

/// `[subject pattern, action when on, action when off]`.
const SWITCHES: [(&str, &str, &str); 5] = [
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

fn command(text: &str, tv: bool) -> Option<DirectCommand> {
    let said = unwrap_politeness(text);
    let input = said.to_lowercase();
    if let Some(volume) = set_volume(&input) {
        return Some(volume);
    }
    if let Some(timer) = set_timer(&input) {
        return Some(timer);
    }
    for (subject, on, off) in SWITCHES {
        if let Some(state) = on_off(&input, subject) {
            let action = if state { on } else { off };
            return Some(DirectCommand::DeviceControl { action });
        }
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
}
