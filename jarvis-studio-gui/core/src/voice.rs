//! The `voice` domain: how JARVIS listens and talks, given where its sound goes
//! (MASTERPLAN idea 7, "Pocket Jarvis: hands-free, for real"). Two decisions:
//!
//! * [`hands_free`]: from the audio route the phone reports (`poll_audio_route`,
//!   `AudioRoute.kt`) and the user's switches, the hands-free behaviour: whether the user
//!   may cut a reply off by talking over it (barge-in), whether and how long the mic stays
//!   open for a follow-up, and the driving profile.
//! * [`barge_in`]: whether the mic, open while JARVIS reads a reply, has heard the user
//!   start to talk.
//!
//! Facts in, answers out: the facade is `src/brain/handsFree.ts`; `useVoice.js` and
//! `platform/bargeIn.ts` act on it. Everything here is off until the user turns on
//! Settings ▸ Voice ▸ Hands-free with earbuds.

use crate::bridge::{run, unknown, CoreError};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "hands_free" => run(
            args,
            |(snapshot, settings): (Option<Snapshot>, Settings)| {
                hands_free(snapshot.as_ref(), &settings)
            },
        ),
        "barge_in" => run(args, |(levels,): (Vec<f64>,)| barge_in(&levels)),
        _ => unknown(name),
    }
}

// ── The route ─────────────────────────────────────────────────────────────────

/// What `poll_audio_route` reports: the device replies play on, the mic a recording
/// would use, and whether the phone is in car mode (Android Auto). Nothing else about a
/// device crosses: its kind and, for one that isn't the phone itself, a short name.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Snapshot {
    pub output: Device,
    pub input: Device,
    pub car_mode: bool,
}

/// One device: `type` is `AudioRoute.kt`'s name for Android's `AudioDeviceInfo.TYPE_*`
/// (`bluetooth_a2dp`, `wired_headset`, `builtin_speaker`, …; `other` for a type it doesn't
/// know). `name` is the product name, empty for the phone's own speaker and mic.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Device {
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
}

/// Where JARVIS's voice is heard.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// The phone's own speaker or earpiece.
    Phone,
    /// Bluetooth earbuds or a headset, or a hearing aid: in the user's ears.
    Earbuds,
    /// A wired or USB headset, or wired headphones.
    Wired,
    /// The car: Android Auto, or a Bluetooth device whose name is a car's.
    Car,
    /// A speaker in the room: Bluetooth or LE speakers, HDMI, line out, a dock, USB audio.
    Speaker,
    /// A device of a kind Android has and this doesn't know.
    Other,
    /// No route was read (off the phone, or the poll failed).
    Unknown,
}

/// The route, classified.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Route {
    pub kind: Kind,
    /// The output's product name, cleaned; empty for the phone itself.
    pub name: String,
    /// What the route indicator shows: "Galaxy Buds2", "Phone speaker", "Car: MY VW".
    pub label: String,
}

/// The most of a product name that's kept, in UTF-16 units (`AudioRoute.kt` cuts at the
/// same length).
pub const NAME_MAX: usize = 40;

/// A product name on one line, without control characters, at most [`NAME_MAX`] long.
fn clean_name(raw: &str) -> String {
    let flat = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split(js::is_js_space)
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if js::utf16_len(&flat) <= NAME_MAX {
        return flat;
    }
    js::trim_end(&js::utf16_slice(&flat, 0, NAME_MAX)).to_owned()
}

/// A Bluetooth name that's a car's: what head units and car kits call themselves, and
/// carmakers that make no earbuds or speakers. A guess from the name alone (reading the
/// device's Bluetooth class needs a permission JARVIS doesn't ask for); Android Auto's
/// car mode doesn't need it.
const CAR_NAME: &str = r"\b(?:car|carkit|car kit|car audio|car multimedia|my car|sync|uconnect|mmi|idrive|mzd|hft|smartplay|bmw|audi|vw|volkswagen|skoda|toyota|lexus|honda|hyundai|kia|ford|mazda|nissan|renault|peugeot|citroen|opel|vauxhall|volvo|mercedes|benz|chevrolet|chevy|jeep|subaru|tesla|suzuki|maruti|mahindra|tata|fiat|mitsubishi|porsche|polestar)\b";

/// A name that says it's worn, which wins over [`SPEAKER_NAME`] ("Echo Buds").
const WORN_NAME: &str =
    r"\b(?:buds?|earbuds?|pods|airpods|headphones?|headset|earphones?|ear|beats|wh-|wf-)";

/// A Bluetooth name that's a speaker in the room, where the mic would hear JARVIS.
const SPEAKER_NAME: &str = r"\b(?:speakers?|soundbar|sound bar|soundlink|boom|megaboom|wonderboom|partybox|flip|xtreme|homepod|sonos|echo|nest|tv)\b";

/// Classify what the phone reported.
pub fn route(snapshot: Option<&Snapshot>) -> Route {
    let Some(s) = snapshot else {
        return Route {
            kind: Kind::Unknown,
            name: String::new(),
            label: String::new(),
        };
    };
    let name = clean_name(&s.output.name);
    let car = !name.is_empty() && js::test(CAR_NAME, "i", &name);
    let worn = js::test(WORN_NAME, "i", &name);
    let speaker = !worn && js::test(SPEAKER_NAME, "i", &name);
    let by_type = match s.output.kind.as_str() {
        "builtin_speaker" | "builtin_earpiece" | "builtin_speaker_safe" => Kind::Phone,
        "wired_headset" | "wired_headphones" | "usb_headset" => Kind::Wired,
        "bluetooth_a2dp" | "bluetooth_sco" | "ble_headset" if car => Kind::Car,
        "bluetooth_a2dp" | "bluetooth_sco" | "ble_headset" if speaker => Kind::Speaker,
        "bluetooth_a2dp" | "bluetooth_sco" | "ble_headset" | "hearing_aid" => Kind::Earbuds,
        "ble_speaker" | "ble_broadcast" if car => Kind::Car,
        "ble_speaker" | "ble_broadcast" | "hdmi" | "hdmi_arc" | "hdmi_earc" | "line_analog"
        | "line_digital" | "aux_line" | "dock" | "dock_analog" | "usb_device" | "usb_accessory" => {
            Kind::Speaker
        }
        "" | "unknown" => Kind::Unknown,
        _ => Kind::Other,
    };
    // Android Auto puts the phone in car mode, whatever the route says.
    let kind = if s.car_mode { Kind::Car } else { by_type };
    // The phone's own devices carry the phone's model as their name: never shown.
    let name = match by_type {
        Kind::Phone | Kind::Wired | Kind::Unknown => String::new(),
        _ => name,
    };
    let label = match kind {
        Kind::Phone => "Phone speaker".to_owned(),
        Kind::Wired => "Wired headset".to_owned(),
        Kind::Earbuds if name.is_empty() => "Bluetooth earbuds".to_owned(),
        Kind::Car if name.is_empty() => "Car".to_owned(),
        Kind::Car => format!("Car: {name}"),
        Kind::Speaker if name.is_empty() => "Speaker".to_owned(),
        Kind::Other if name.is_empty() => "Other audio".to_owned(),
        Kind::Unknown => String::new(),
        _ => name.clone(),
    };
    Route { kind, name, label }
}

// ── The policy ────────────────────────────────────────────────────────────────

/// The user's switches the policy reads.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Settings ▸ Voice ▸ Hands-free with earbuds (off by default).
    pub hands_free: bool,
    /// Conversation mode: a follow-up window after every spoken reply, on any route.
    pub conversation_mode: bool,
}

/// How long the mic stays open for a follow-up after a spoken reply.
pub const FOLLOW_UP_MS: u32 = 5_000;
/// The same with earbuds in or in the car: the phone is in a pocket or a cradle, and the
/// user may take a moment to think.
pub const HANDS_FREE_FOLLOW_UP_MS: u32 = 8_000;

/// The hands-free behaviour for a route.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandsFree {
    pub route: Route,
    /// The switch is on and the sound is private: earbuds, a headset or the car.
    pub active: bool,
    /// The user may cut a reply off by talking over it: earbuds or a wired headset only,
    /// where the mic hears little of JARVIS. Never on a loudspeaker or in the car.
    pub barge_in: bool,
    /// A reply read to the end opens the mic for a follow-up (no second "Hey Jarvis").
    pub follow_up: bool,
    /// How long that window waits for speech.
    pub follow_up_ms: u32,
    /// The car: every reply short and speakable, and nothing that needs a look or a tap.
    pub driving: bool,
}

/// The hands-free behaviour for what the phone reported and the user's switches. With
/// the switch off it is exactly what JARVIS did before: a 5 s follow-up window in
/// conversation mode, no barge-in, no driving profile.
pub fn hands_free(snapshot: Option<&Snapshot>, settings: &Settings) -> HandsFree {
    let route = route(snapshot);
    let on = settings.hands_free;
    let active = on && matches!(route.kind, Kind::Earbuds | Kind::Wired | Kind::Car);
    let barge_in = on && matches!(route.kind, Kind::Earbuds | Kind::Wired);
    let driving = on && route.kind == Kind::Car;
    HandsFree {
        route,
        active,
        barge_in,
        follow_up: settings.conversation_mode || active,
        follow_up_ms: if active {
            HANDS_FREE_FOLLOW_UP_MS
        } else {
            FOLLOW_UP_MS
        },
        driving,
    }
}

// ── Barge-in ──────────────────────────────────────────────────────────────────

/// Ticks (100 ms each) the mic must have been open before a tick can start an onset: the
/// WebView's mic and its noise suppressor are still settling.
pub const BARGE_SETTLE_TICKS: usize = 5;
/// Loud ticks in a row that make an onset: 300 ms of a voice, not a cough or a bump.
pub const BARGE_ONSET_TICKS: usize = 3;
/// How far above the room a tick must be. `speechEnd` (stt.ts) uses 2; cutting a reply
/// off by mistake costs more than ending a recording.
pub const BARGE_ROOM_RATIO: f64 = 3.0;
/// And never quieter than this RMS (`speechEnd`'s floor is 0.01).
pub const BARGE_FLOOR: f64 = 0.02;

/// Has the user started talking over JARVIS? `levels` is the RMS of each 100 ms tick
/// since the mic opened (or the newest of them), JARVIS's own voice included: on earbuds
/// the phone's mic hears little of it. The room is the quietest tenth of the ticks, so a
/// steady sound (a fan, a faint leak from the earbuds) never counts; an onset is the
/// newest [`BARGE_ONSET_TICKS`] all standing out, after the settling ticks.
/// ponytail: energy only, untuned on a phone; a model VAD (Silero) if it misfires.
pub fn barge_in(levels: &[f64]) -> bool {
    let mut live = levels
        .iter()
        .copied()
        .filter(|v| v.is_finite() && *v > 0.0)
        .collect::<Vec<_>>();
    if live.len() < BARGE_SETTLE_TICKS + BARGE_ONSET_TICKS {
        return false;
    }
    live.sort_by(f64::total_cmp);
    let room = live.get(live.len() / 10).copied().unwrap_or(0.0);
    let loud = (room * BARGE_ROOM_RATIO).max(BARGE_FLOOR);
    let run = levels.iter().rev().take_while(|v| **v > loud).count();
    run >= BARGE_ONSET_TICKS && levels.len() - run >= BARGE_SETTLE_TICKS
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bridge::call;
    use serde_json::json;

    fn snap(kind: &str, name: &str) -> Snapshot {
        Snapshot {
            output: Device {
                kind: kind.into(),
                name: name.into(),
            },
            input: Device {
                kind: "builtin_mic".into(),
                name: String::new(),
            },
            car_mode: false,
        }
    }

    const ON: Settings = Settings {
        hands_free: true,
        conversation_mode: false,
    };

    fn policy(kind: &str, name: &str) -> HandsFree {
        hands_free(Some(&snap(kind, name)), &ON)
    }

    #[test]
    fn earbuds_allow_barge_in_and_a_longer_follow_up() {
        let hf = policy("bluetooth_a2dp", "Galaxy Buds2");
        assert_eq!(hf.route.kind, Kind::Earbuds);
        assert_eq!(hf.route.label, "Galaxy Buds2");
        assert!(hf.active && hf.barge_in && hf.follow_up && !hf.driving);
        assert_eq!(hf.follow_up_ms, HANDS_FREE_FOLLOW_UP_MS);
        // LE audio earbuds, a headset on the call profile, a hearing aid: the same.
        for kind in ["ble_headset", "bluetooth_sco", "hearing_aid"] {
            assert!(policy(kind, "Pixel Buds Pro").barge_in, "{kind}");
        }
        assert_eq!(
            policy("bluetooth_a2dp", "").route.label,
            "Bluetooth earbuds"
        );
    }

    #[test]
    fn a_wired_headset_allows_barge_in_and_never_shows_the_phones_name() {
        for kind in ["wired_headset", "wired_headphones", "usb_headset"] {
            let hf = policy(kind, "SM-E156B");
            assert_eq!(hf.route.kind, Kind::Wired, "{kind}");
            assert_eq!(hf.route.label, "Wired headset");
            assert_eq!(hf.route.name, "");
            assert!(hf.barge_in && hf.active);
        }
    }

    #[test]
    fn the_loudspeaker_never_allows_barge_in() {
        let hf = policy("builtin_speaker", "SM-E156B");
        assert_eq!(hf.route.kind, Kind::Phone);
        assert_eq!(hf.route.label, "Phone speaker");
        assert_eq!(hf.route.name, "");
        assert!(!hf.active && !hf.barge_in && !hf.follow_up && !hf.driving);
        assert_eq!(hf.follow_up_ms, FOLLOW_UP_MS);
        // A speaker in the room, by type or by its Bluetooth name: no barge-in either.
        for (kind, name) in [
            ("ble_speaker", "Soundcore"),
            ("hdmi", "TV"),
            ("usb_device", "DAC"),
            ("bluetooth_a2dp", "JBL Flip 5"),
            ("bluetooth_a2dp", "Bose SoundLink Micro"),
            ("bluetooth_a2dp", "Living room speaker"),
        ] {
            let hf = policy(kind, name);
            assert_eq!(hf.route.kind, Kind::Speaker, "{name}");
            assert!(!hf.barge_in && !hf.active, "{name}");
        }
        // Worn wins over a speaker word: Amazon's earbuds.
        assert_eq!(
            policy("bluetooth_a2dp", "Echo Buds").route.kind,
            Kind::Earbuds
        );
    }

    #[test]
    fn the_car_is_a_driving_profile_without_barge_in() {
        for name in [
            "MY VW 1234",
            "Toyota Camry",
            "SYNC",
            "Uconnect",
            "CAR MULTIMEDIA",
        ] {
            let hf = policy("bluetooth_a2dp", name);
            assert_eq!(hf.route.kind, Kind::Car, "{name}");
            assert_eq!(hf.route.label, format!("Car: {name}"));
            assert!(
                hf.driving && hf.active && hf.follow_up && !hf.barge_in,
                "{name}"
            );
            assert_eq!(hf.follow_up_ms, HANDS_FREE_FOLLOW_UP_MS);
        }
        // A carmaker's name inside another word is not a car.
        for name in ["Nokia Buds", "Oxford Audio", "Scarlett Pods"] {
            assert_eq!(
                policy("bluetooth_a2dp", name).route.kind,
                Kind::Earbuds,
                "{name}"
            );
        }
        // Android Auto's car mode, whatever the route says.
        let mut s = snap("builtin_speaker", "SM-E156B");
        s.car_mode = true;
        let hf = hands_free(Some(&s), &ON);
        assert_eq!(hf.route.kind, Kind::Car);
        assert_eq!(hf.route.label, "Car");
        assert!(hf.driving && !hf.barge_in);
    }

    #[test]
    fn with_the_switch_off_nothing_changes() {
        let off = Settings::default();
        for (kind, name) in [
            ("bluetooth_a2dp", "Galaxy Buds2"),
            ("wired_headset", ""),
            ("bluetooth_a2dp", "MY VW"),
        ] {
            let hf = hands_free(Some(&snap(kind, name)), &off);
            assert!(
                !hf.active && !hf.barge_in && !hf.driving && !hf.follow_up,
                "{name}"
            );
            assert_eq!(hf.follow_up_ms, FOLLOW_UP_MS);
        }
        // Conversation mode keeps its 5 s window on any route, as before.
        let convo = Settings {
            hands_free: false,
            conversation_mode: true,
        };
        let hf = hands_free(Some(&snap("bluetooth_a2dp", "Galaxy Buds2")), &convo);
        assert!(hf.follow_up && !hf.barge_in);
        assert_eq!(hf.follow_up_ms, FOLLOW_UP_MS);
        let hf = hands_free(
            Some(&snap("builtin_speaker", "")),
            &Settings {
                hands_free: true,
                conversation_mode: true,
            },
        );
        assert!(hf.follow_up && !hf.barge_in);
        assert_eq!(hf.follow_up_ms, FOLLOW_UP_MS);
    }

    #[test]
    fn no_route_read_is_unknown_and_changes_nothing() {
        let hf = hands_free(None, &ON);
        assert_eq!(hf.route.kind, Kind::Unknown);
        assert_eq!(hf.route.label, "");
        assert!(!hf.active && !hf.barge_in && !hf.follow_up && !hf.driving);
        assert_eq!(policy("", "").route.kind, Kind::Unknown);
        let other = policy("other", "Mystery");
        assert_eq!(other.route.kind, Kind::Other);
        assert_eq!(other.route.label, "Mystery");
        assert!(!other.barge_in);
        assert_eq!(policy("telephony", "").route.label, "Other audio");
    }

    #[test]
    fn names_are_one_short_clean_line() {
        let hf = policy("bluetooth_a2dp", "  Galaxy\u{0}  Buds2\n Pro  ");
        assert_eq!(hf.route.name, "Galaxy Buds2 Pro");
        let long = "Very Long Bluetooth Earbuds Name That Goes On And On";
        let cut = policy("bluetooth_a2dp", long).route.name;
        assert_eq!(cut, "Very Long Bluetooth Earbuds Name That Go");
        assert_eq!(js::utf16_len(&cut), NAME_MAX);
    }

    /// A reply read on earbuds: `quiet` ticks of the room, then `voice` ticks of the user.
    fn ticks(room: f64, quiet: usize, voice: f64, talking: usize) -> Vec<f64> {
        let mut v = vec![room; quiet];
        v.extend(std::iter::repeat_n(voice, talking));
        v
    }

    #[test]
    fn barge_in_hears_300_ms_of_a_voice_over_the_room() {
        assert!(!barge_in(&ticks(0.004, 20, 0.08, 2)));
        assert!(barge_in(&ticks(0.004, 20, 0.08, 3)));
        assert!(barge_in(&ticks(0.004, 20, 0.08, 6)));
        // A cough: two loud ticks, then the room again.
        let mut cough = ticks(0.004, 20, 0.08, 2);
        cough.extend([0.004, 0.004]);
        assert!(!barge_in(&cough));
    }

    #[test]
    fn barge_in_ignores_silence_steady_sound_and_quiet_voices() {
        assert!(!barge_in(&[]));
        assert!(!barge_in(&ticks(0.004, 40, 0.004, 0)));
        // A steady leak of JARVIS from the earbuds, or a fan: it is the room.
        assert!(!barge_in(&ticks(0.03, 40, 0.03, 0)));
        // A voice over that leak still counts once it's three times the room.
        assert!(barge_in(&ticks(0.03, 30, 0.12, 3)));
        assert!(!barge_in(&ticks(0.03, 30, 0.07, 6)));
        // Under the floor, however quiet the room: a murmur nearby.
        assert!(!barge_in(&ticks(0.001, 30, 0.015, 6)));
        // The analyser's first zeros don't count as a quiet room.
        let mut v = vec![0.0; 10];
        v.extend(ticks(0.004, 2, 0.08, 3));
        assert!(!barge_in(&v));
    }

    #[test]
    fn barge_in_waits_for_the_mic_to_settle() {
        // Loud from the first tick: the mic opening, or the user already talking to
        // someone else. Not an onset until the settling ticks have gone by quietly.
        assert!(!barge_in(&ticks(0.004, 0, 0.08, 8)));
        assert!(!barge_in(&ticks(0.004, 4, 0.08, 4)));
        assert!(barge_in(&ticks(0.004, 5, 0.08, 3)));
        // Not-a-number from a broken analyser is skipped.
        let mut v = ticks(0.004, 10, 0.08, 0);
        v.push(f64::NAN);
        assert!(!barge_in(&v));
    }

    #[test]
    fn the_bridge_reaches_both() {
        let hf = call(
            "voice.hands_free",
            json!([
                {"seq": 3, "output": {"type": "bluetooth_a2dp", "name": "Galaxy Buds2"},
                 "input": {"type": "builtin_mic", "name": ""}, "carMode": false},
                {"handsFree": true, "conversationMode": false}
            ]),
        )
        .unwrap();
        assert_eq!(
            hf,
            json!({
                "route": {"kind": "earbuds", "name": "Galaxy Buds2", "label": "Galaxy Buds2"},
                "active": true, "bargeIn": true, "followUp": true, "followUpMs": 8000,
                "driving": false
            })
        );
        let none = call("voice.hands_free", json!([null, {}])).unwrap();
        assert_eq!(none["route"]["kind"], "unknown");
        assert_eq!(none["followUpMs"], 5000);
        assert_eq!(
            call("voice.barge_in", json!([ticks(0.004, 20, 0.08, 3)])).unwrap(),
            json!(true)
        );
    }
}
