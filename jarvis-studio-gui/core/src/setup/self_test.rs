//! The self-test (MASTERPLAN F0, first step): a Settings ▸ Diagnostics button runs checks
//! that need no human and change nothing, then saves the results as a JSON file shaped like
//! `docs/acceptance/foundation-evidence.json`. The facade (`src/brain/selfTest.ts`) runs the
//! probes and times them; this module turns what they found into verdicts and the file.
//!
//! The file has the ledger's top-level keys, with every one the gate counts left empty:
//! its results go under `self_test`, which `scripts/foundation-gate.mjs` never reads, so a
//! self-test can't stand in for the live runs the gate asks for. A probe that couldn't run
//! is "skipped" or "failed", never "passed".
//!
//! The overnight self-test (MASTERPLAN idea 11, first slice) is the same file from the other
//! side: `SelfTestNight.kt` gathers [`NightProbes`] with JARVIS closed, while the phone
//! charges unused, and asks this module over JNI (`setup.overnight_test`) for the verdicts,
//! the file and whether the morning needs a notification. Only this module ever writes
//! "passed"; when the core can't be reached the Kotlin side records a failure instead.

use crate::schedule::plan::{check_plan, Verdict as PlanVerdict};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// What the probes found. Each permission is absent when the health report couldn't be read.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Probes {
    /// The Rust core answered a known question with the known answer.
    pub core: bool,
    /// A value written to the app's storage read back the same, and was removed.
    pub storage: bool,
    /// The Android app answered its health check.
    pub bridge: bool,
    pub accessibility: Option<bool>,
    pub microphone: Option<bool>,
    pub battery_exempt: Option<bool>,
    pub background_restricted: Option<bool>,
    /// Wake word switched on in Settings, and whether the engine says it's listening.
    pub wake_word_on: bool,
    pub wake_listening: Option<bool>,
    /// A model provider key is saved.
    pub keys: bool,
    /// `get_time` through the one dispatcher: its result's `ok` and summary; None if it
    /// couldn't be asked (no brain yet).
    pub dispatch_ok: Option<bool>,
    pub dispatch_summary: String,
    /// The paired PC's link state, "" when none is paired.
    pub pc_state: String,
    /// How long each probe took, by check id.
    pub ms: BTreeMap<String, u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Passed,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Check {
    pub id: &'static str,
    pub title: &'static str,
    pub status: Verdict,
    pub detail: String,
    pub ms: u64,
}

/// One result before its timing is attached: id, title, verdict, detail.
type Row = (&'static str, &'static str, Verdict, String);

fn yes_no(id: &'static str, title: &'static str, value: Option<bool>, ok: &str, bad: &str) -> Row {
    match value {
        Some(true) => (id, title, Verdict::Passed, ok.into()),
        Some(false) => (id, title, Verdict::Failed, bad.into()),
        None => (
            id,
            title,
            Verdict::Skipped,
            "Couldn't be read: the Android app didn't answer.".into(),
        ),
    }
}

fn passed(v: bool) -> Verdict {
    if v {
        Verdict::Passed
    } else {
        Verdict::Failed
    }
}

// Rows the button and the overnight run share, so both say the same thing.

fn app_control_row(accessibility: Option<bool>) -> Row {
    yes_no(
        "app_control",
        "App control",
        accessibility,
        "On: JARVIS can read and drive other apps.",
        "Off: phone tasks and \"This\" can't read the screen.",
    )
}

fn microphone_row(microphone: Option<bool>) -> Row {
    yes_no(
        "microphone",
        "Microphone",
        microphone,
        "Allowed.",
        "Not allowed: voice and the wake word can't hear you.",
    )
}

fn background_row(battery_exempt: Option<bool>, background_restricted: Option<bool>) -> Row {
    let background = match (battery_exempt, background_restricted) {
        (Some(true), Some(false)) => Some(true),
        (Some(_), Some(_)) => Some(false),
        _ => None,
    };
    yes_no(
        "background",
        "Runs in the background",
        background,
        "Battery optimisation is off and nothing restricts JARVIS.",
        "Android may stop JARVIS in the background: the wake word, routines and reminders can miss.",
    )
}

fn timed(rows: Vec<Row>, ms: &BTreeMap<String, u64>) -> Vec<Check> {
    rows.into_iter()
        .map(|(id, title, status, detail)| Check {
            id,
            title,
            status,
            detail,
            ms: ms.get(id).copied().unwrap_or(0),
        })
        .collect()
}

/// The checks, in the order the page lists them.
pub fn checks(p: &Probes) -> Vec<Check> {
    let rows = vec![
        (
            "core",
            "Decision core",
            passed(p.core),
            if p.core {
                "The Rust core answered."
            } else {
                "The Rust core gave a wrong answer or none."
            }
            .to_string(),
        ),
        (
            "storage",
            "App storage",
            passed(p.storage),
            if p.storage {
                "Wrote, read back and removed a test value."
            } else {
                "A test value didn't read back: settings and memory may not be saved."
            }
            .to_string(),
        ),
        (
            "bridge",
            "Android bridge",
            passed(p.bridge),
            if p.bridge {
                "The Android app answered its health check."
            } else {
                "The Android app didn't answer: phone features won't work."
            }
            .to_string(),
        ),
        app_control_row(p.accessibility),
        microphone_row(p.microphone),
        background_row(p.battery_exempt, p.background_restricted),
        if p.wake_word_on {
            yes_no(
                "wake_word",
                "Wake word",
                p.wake_listening,
                "Listening for \"Hey Jarvis\".",
                "Switched on, but not listening.",
            )
        } else {
            (
                "wake_word",
                "Wake word",
                Verdict::Skipped,
                "Switched off in Settings.".into(),
            )
        },
        (
            "keys",
            "AI provider",
            passed(p.keys),
            if p.keys {
                "A provider key is saved."
            } else {
                "No provider key: JARVIS can only run direct commands."
            }
            .to_string(),
        ),
        match p.dispatch_ok {
            Some(ok) => (
                "dispatch",
                "Tool dispatcher",
                passed(ok),
                if ok {
                    format!("get_time ran: {}", p.dispatch_summary)
                } else {
                    format!("get_time failed: {}", p.dispatch_summary)
                },
            ),
            None => (
                "dispatch",
                "Tool dispatcher",
                Verdict::Skipped,
                "The brain isn't ready yet.".into(),
            ),
        },
        match p.pc_state.as_str() {
            "" | "idle" => (
                "pc_link",
                "PC link",
                Verdict::Skipped,
                "No PC is paired.".into(),
            ),
            "online" => (
                "pc_link",
                "PC link",
                Verdict::Passed,
                "The paired PC is connected.".into(),
            ),
            state => (
                "pc_link",
                "PC link",
                Verdict::Failed,
                format!("The paired PC isn't connected ({state})."),
            ),
        },
    ];
    timed(rows, &p.ms)
}

/// The file: the evidence ledger's keys, empty where the gate counts, and the results.
pub fn evidence(p: &Probes, build_id: &str, at: &str) -> Value {
    let results = checks(p);
    let count = |v: Verdict| results.iter().filter(|c| c.status == v).count();
    json!({
        "build_id": build_id,
        "runs": [],
        "checks": {},
        "stops": [],
        "devices": [],
        "battery": [],
        "self_test": {
            "kind": "self_test",
            "trigger": "button",
            "at": at,
            "passed": count(Verdict::Passed),
            "failed": count(Verdict::Failed),
            "skipped": count(Verdict::Skipped),
            "note": "Scripted on-device checks. Not live runs: the foundation gate doesn't count them.",
            "results": results,
        },
    })
}

// ── The overnight run (MASTERPLAN idea 11) ──

/// One known plan, as Kotlin's `PlanCore.check` read it on the phone.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct ReaderProbe {
    pub plan: Value,
    /// Whether both readers should accept it.
    pub expect_ok: bool,
    /// Kotlin's verdict; None when it didn't answer.
    pub kotlin: Option<PlanVerdict>,
}

/// The media-volume read-back: one step down (up from the bottom), read back, put back.
/// Stream indexes; -1 where a read failed.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct VolumeProbe {
    pub before: i64,
    pub target: i64,
    /// What the setter (`DirectActions.quietVolume`, a routine's own path) said.
    pub set_ok: bool,
    /// Read back after the change, and after putting it back.
    pub read: i64,
    pub after: i64,
}

/// What the overnight runner (`SelfTestNight.kt`) found with JARVIS closed.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct NightProbes {
    /// The core's answers over JNI to the button's two known questions, in order.
    pub core_answers: Vec<String>,
    /// A file written to no-backup storage read back the same, and was removed.
    pub storage: bool,
    pub readers: Vec<ReaderProbe>,
    pub accessibility: Option<bool>,
    pub microphone: Option<bool>,
    pub battery_exempt: Option<bool>,
    pub background_restricted: Option<bool>,
    /// Whether JARVIS last started (true) or stopped (false) the wake word; None when it
    /// has done neither since the phone learned to remember.
    pub wake_word_on: Option<bool>,
    pub wake_listening: Option<bool>,
    /// Background model routes in the synced plan, and how many have a readable key.
    pub routes: u32,
    pub usable_routes: u32,
    /// The read-back, or why it wasn't run (`volume_skip`: "playing", "call", "fixed",
    /// "muted", "unreachable", "unreadable").
    pub volume: Option<VolumeProbe>,
    pub volume_skip: String,
    /// An earlier try at this night stopped partway (Android ended it, the phone was
    /// picked up). It's recorded, never run again. `restore`: what became of a volume
    /// change it left behind: "restored", "left" (changed since, so left alone),
    /// "failed", or "" (none).
    pub interrupted: bool,
    pub restore: String,
    pub ms: BTreeMap<String, u64>,
}

/// The answers the `core` probe expects (`selfTest.ts` asks the same two questions).
const CORE_ANSWERS: [&str; 2] = ["dumb", "very-smart"];

/// Every overnight row, in order.
const NIGHT_ROWS: [(&str, &str); 15] = [
    ("core", "Decision core"),
    ("storage", "App storage"),
    ("plan_readers", "Plan readers"),
    ("app_control", "App control"),
    ("microphone", "Microphone"),
    ("background", "Runs in the background"),
    ("wake_word", "Wake word"),
    ("keys", "AI provider (background)"),
    ("volume", "Media volume"),
    ("torch", "Torch"),
    ("timer", "Timer"),
    ("dispatch", "Tool dispatcher"),
    ("pc_link", "PC link"),
    ("tv_link", "TV link"),
    ("playbooks", "Playbooks"),
];

fn title_of(id: &'static str) -> &'static str {
    NIGHT_ROWS
        .iter()
        .find(|(i, _)| *i == id)
        .map_or(id, |(_, t)| t)
}

fn row(id: &'static str, status: Verdict, detail: impl Into<String>) -> Row {
    (id, title_of(id), status, detail.into())
}

/// What can't be run with nobody watching, and why. Constant: no probe can pass them.
fn never_at_night(id: &'static str) -> Option<Row> {
    let why = match id {
        "torch" => "Not run at night: the torch would light up the room.",
        "timer" => "Not run at night: setting a timer brings the Clock app up and could ring.",
        "dispatch" => {
            "Only with JARVIS open: the tool dispatcher lives in the app (the button checks it)."
        }
        "pc_link" => "Only with JARVIS open: the app holds the PC link (the button checks it).",
        "tv_link" => {
            "Not run at night: the TV is usually asleep, and a first connection asks on its screen."
        }
        "playbooks" => "Not run at night: replaying a playbook drives the screen.",
        _ => return None,
    };
    Some(row(id, Verdict::Skipped, why))
}

fn readers_row(readers: &[ReaderProbe]) -> Row {
    const ID: &str = "plan_readers";
    if readers.is_empty() {
        return row(ID, Verdict::Skipped, "No plan was read.");
    }
    let mut agreed = true;
    let mut right = true;
    for r in readers {
        let rust = check_plan(&r.plan);
        match &r.kotlin {
            None => {
                return row(ID, Verdict::Failed, "Kotlin's plan reader didn't answer.");
            }
            Some(k) if *k != rust => agreed = false,
            Some(_) => {}
        }
        right &= rust.ok == r.expect_ok;
    }
    if !agreed {
        row(
            ID,
            Verdict::Failed,
            "Kotlin's plan reader and the core's disagreed: routines set to run with JARVIS closed will wait for a tap.",
        )
    } else if !right {
        row(
            ID,
            Verdict::Failed,
            "Both plan readers misread a known plan.",
        )
    } else {
        row(
            ID,
            Verdict::Passed,
            format!(
                "Kotlin's reader and the core's agreed on {} known plans.",
                readers.len()
            ),
        )
    }
}

fn volume_row(p: &NightProbes) -> Row {
    const ID: &str = "volume";
    let Some(v) = &p.volume else {
        let why = match p.volume_skip.as_str() {
            "playing" => "Not run: something was playing, so a change could have been heard.",
            "call" => "Not run: call audio was active.",
            "fixed" => "Not run: this phone's media volume can't be changed.",
            "muted" => "Not run: media volume is off or muted, and turning it on could be heard.",
            "unreachable" => "Not run: no volume percentage lands on the step it would try.",
            _ => "Not run: the media volume couldn't be read.",
        };
        return row(ID, Verdict::Skipped, why);
    };
    if v.after != v.before {
        let now = if v.after < 0 {
            "it couldn't be read afterwards".to_string()
        } else {
            format!("it's at step {}", v.after)
        };
        return row(
            ID,
            Verdict::Failed,
            format!(
                "Couldn't put the media volume back to step {}: {now}.",
                v.before
            ),
        );
    }
    if v.target == v.before {
        return row(
            ID,
            Verdict::Skipped,
            "Not run: there was no other step to move to.",
        );
    }
    if v.set_ok && v.read == v.target {
        row(
            ID,
            Verdict::Passed,
            format!(
                "Set step {} and read it back, then put it back to {}.",
                v.target, v.before
            ),
        )
    } else {
        let read = if v.read < 0 {
            "couldn't be read".to_string()
        } else {
            format!("read {}", v.read)
        };
        row(
            ID,
            Verdict::Failed,
            format!(
                "Asked for step {} and it {read}; it's back at {}.",
                v.target, v.before
            ),
        )
    }
}

fn night_rows(p: &NightProbes) -> Vec<Row> {
    let core = p.core_answers.len() == CORE_ANSWERS.len()
        && p.core_answers.iter().zip(CORE_ANSWERS).all(|(a, b)| a == b);
    let mut rows = vec![
        row(
            "core",
            passed(core),
            if core {
                "The Rust core answered over JNI, with JARVIS closed."
            } else {
                "The Rust core gave a wrong answer over JNI."
            },
        ),
        row(
            "storage",
            passed(p.storage),
            if p.storage {
                "Wrote, read back and removed a test file in no-backup storage."
            } else {
                "A test file didn't read back: overnight results may not be kept."
            },
        ),
        readers_row(&p.readers),
        app_control_row(p.accessibility),
        microphone_row(p.microphone),
        background_row(p.battery_exempt, p.background_restricted),
        match p.wake_word_on {
            None => row(
                "wake_word",
                Verdict::Skipped,
                "Not known yet: open JARVIS once so the phone knows whether it's on.",
            ),
            Some(false) => row("wake_word", Verdict::Skipped, "Switched off in Settings."),
            Some(true) => yes_no(
                "wake_word",
                "Wake word",
                p.wake_listening,
                "Listening for \"Hey Jarvis\" with JARVIS closed.",
                "Switched on, but not listening: \"Hey Jarvis\" won't work until JARVIS is opened.",
            ),
        },
        if p.routes == 0 {
            row("keys", Verdict::Failed, "No model route is set up for background work: open JARVIS with a provider key saved.")
        } else if p.usable_routes == 0 {
            row(
                "keys",
                Verdict::Failed,
                format!(
                    "None of the {} background model routes could read its key.",
                    p.routes
                ),
            )
        } else {
            row(
                "keys",
                Verdict::Passed,
                format!(
                    "{} of {} background model routes have their key.",
                    p.usable_routes, p.routes
                ),
            )
        },
        volume_row(p),
    ];
    rows.extend(NIGHT_ROWS.iter().filter_map(|(id, _)| never_at_night(id)));
    rows
}

/// A night whose earlier try stopped partway: nothing is judged again, and only a change
/// it couldn't put back fails.
fn interrupted_rows(restore: &str) -> Vec<Row> {
    const WHY: &str = "Stopped partway on an earlier try; not run again.";
    NIGHT_ROWS
        .iter()
        .map(|(id, _)| match (*id, restore) {
            ("volume", "restored") => row(
                id,
                Verdict::Skipped,
                format!("{WHY} The volume it changed was put back."),
            ),
            ("volume", "left") => row(
                id,
                Verdict::Skipped,
                format!("{WHY} The volume had been changed since, so it was left as it is."),
            ),
            ("volume", "failed") => row(
                id,
                Verdict::Failed,
                format!("{WHY} The media volume it changed couldn't be put back."),
            ),
            _ => row(id, Verdict::Skipped, WHY),
        })
        .collect()
}

/// The overnight checks, in the order the page lists them.
pub fn night_checks(p: &NightProbes) -> Vec<Check> {
    if p.interrupted {
        return timed(interrupted_rows(&p.restore), &BTreeMap::new());
    }
    timed(night_rows(p), &p.ms)
}

/// The morning notification, only when something failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Notice {
    pub title: String,
    pub text: String,
}

fn notice(results: &[Check]) -> Option<Notice> {
    let failed: Vec<&str> = results
        .iter()
        .filter(|c| c.status == Verdict::Failed)
        .map(|c| c.title)
        .collect();
    let n = failed.len();
    let names = match failed.as_slice() {
        [] => return None,
        [one] => (*one).to_string(),
        [first @ .., last] if n <= 3 => format!("{} and {last}", first.join(", ")),
        _ => format!(
            "{} and {} more",
            failed.get(..3).unwrap_or_default().join(", "),
            n - 3
        ),
    };
    Some(Notice {
        title: format!(
            "Overnight self-test: {n} check{} failed",
            if n == 1 { "" } else { "s" }
        ),
        text: format!("{names} failed. Open Settings ▸ Diagnostics to see why."),
    })
}

/// The overnight file (the button's shape, `trigger` "overnight" and its `night`), and
/// the morning notification if one is due.
pub fn night_evidence(p: &NightProbes, build_id: &str, at: &str, night: &str) -> Value {
    let results = night_checks(p);
    let count = |v: Verdict| results.iter().filter(|c| c.status == v).count();
    let notice = notice(&results);
    json!({
        "file": {
            "build_id": build_id,
            "runs": [],
            "checks": {},
            "stops": [],
            "devices": [],
            "battery": [],
            "self_test": {
                "kind": "self_test",
                "trigger": "overnight",
                "night": night,
                "at": at,
                "passed": count(Verdict::Passed),
                "failed": count(Verdict::Failed),
                "skipped": count(Verdict::Skipped),
                "note": "Scripted on-device checks, run overnight with JARVIS closed. Not live runs: the foundation gate doesn't count them.",
                "results": results,
            },
        },
        "notice": notice,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn healthy() -> Probes {
        Probes {
            core: true,
            storage: true,
            bridge: true,
            accessibility: Some(true),
            microphone: Some(true),
            battery_exempt: Some(true),
            background_restricted: Some(false),
            wake_word_on: true,
            wake_listening: Some(true),
            keys: true,
            dispatch_ok: Some(true),
            dispatch_summary: "It's 9:41 PM.".into(),
            pc_state: "online".into(),
            ms: [("dispatch".to_string(), 12)].into_iter().collect(),
        }
    }

    #[test]
    fn a_healthy_phone_passes_all_ten() {
        let out = checks(&healthy());
        assert_eq!(out.len(), 10);
        assert!(out.iter().all(|c| c.status == Verdict::Passed), "{out:?}");
        assert_eq!(out.iter().find(|c| c.id == "dispatch").unwrap().ms, 12);
    }

    #[test]
    fn what_couldnt_be_read_is_never_a_pass() {
        let p = Probes {
            bridge: false,
            ..Default::default()
        };
        let out = checks(&p);
        let status = |id: &str| out.iter().find(|c| c.id == id).unwrap().status;
        assert_eq!(status("bridge"), Verdict::Failed);
        assert_eq!(status("app_control"), Verdict::Skipped);
        assert_eq!(status("background"), Verdict::Skipped);
        assert_eq!(status("wake_word"), Verdict::Skipped);
        assert_eq!(status("dispatch"), Verdict::Skipped);
        assert_eq!(status("pc_link"), Verdict::Skipped);
        assert!(out.iter().all(|c| c.status != Verdict::Passed));
    }

    #[test]
    fn failures_say_what_they_cost() {
        let p = Probes {
            accessibility: Some(false),
            battery_exempt: Some(true),
            background_restricted: Some(true),
            wake_listening: Some(false),
            dispatch_ok: Some(false),
            dispatch_summary: "boom".into(),
            pc_state: "offline".into(),
            ..healthy()
        };
        let out = checks(&p);
        let detail = |id: &str| out.iter().find(|c| c.id == id).unwrap().detail.clone();
        assert!(detail("app_control").contains("can't read the screen"));
        assert!(detail("background").contains("may stop JARVIS"));
        assert_eq!(detail("wake_word"), "Switched on, but not listening.");
        assert_eq!(detail("dispatch"), "get_time failed: boom");
        assert_eq!(
            detail("pc_link"),
            "The paired PC isn't connected (offline)."
        );
    }

    #[test]
    fn the_file_has_the_ledgers_shape_and_nothing_the_gate_counts() {
        let file = evidence(&healthy(), "1.4.0 (140)", "2026-12-13T09:00:00.000Z");
        for key in ["runs", "stops", "devices", "battery"] {
            assert_eq!(file[key], json!([]), "{key}");
        }
        assert_eq!(file["checks"], json!({}));
        assert_eq!(file["build_id"], "1.4.0 (140)");
        assert_eq!(file["self_test"]["kind"], "self_test");
        assert_eq!(file["self_test"]["trigger"], "button");
        assert_eq!(file["self_test"]["passed"], 10);
        assert_eq!(file["self_test"]["results"][0]["id"], "core");
        assert_eq!(file["self_test"]["results"][0]["status"], "passed");
    }

    // ── The overnight run ──

    const GOOD: &str = r#"{"version":2,"strategy":"plan-runner","source":"routine","steps":[{"kind":"device","action":"dnd_on","says":"turn Do Not Disturb on"}]}"#;
    const BAD: &str = r#"{"version":2,"strategy":"plan-runner","source":"routine","steps":[{"kind":"device","action":"lock_screen","says":"lock the screen"}]}"#;

    fn reader(plan: &str, expect_ok: bool) -> ReaderProbe {
        let plan: Value = serde_json::from_str(plan).unwrap_or_default();
        let kotlin = Some(check_plan(&plan));
        ReaderProbe {
            plan,
            expect_ok,
            kotlin,
        }
    }

    fn night() -> NightProbes {
        NightProbes {
            core_answers: vec!["dumb".into(), "very-smart".into()],
            storage: true,
            readers: vec![reader(GOOD, true), reader(BAD, false)],
            accessibility: Some(true),
            microphone: Some(true),
            battery_exempt: Some(true),
            background_restricted: Some(false),
            wake_word_on: Some(true),
            wake_listening: Some(true),
            routes: 3,
            usable_routes: 2,
            volume: Some(VolumeProbe {
                before: 7,
                target: 6,
                set_ok: true,
                read: 6,
                after: 7,
            }),
            ms: [("volume".to_string(), 40)].into_iter().collect(),
            ..Default::default()
        }
    }

    fn status_of(out: &[Check], id: &str) -> Verdict {
        out.iter()
            .find(|c| c.id == id)
            .map_or(Verdict::Failed, |c| c.status)
    }

    fn detail_of(out: &[Check], id: &str) -> String {
        out.iter()
            .find(|c| c.id == id)
            .map(|c| c.detail.clone())
            .unwrap_or_default()
    }

    #[test]
    fn a_healthy_night_passes_what_it_can_run_and_skips_the_rest() {
        let out = night_checks(&night());
        assert_eq!(out.len(), 15);
        let ids: Vec<&str> = out.iter().map(|c| c.id).collect();
        assert_eq!(
            ids,
            NIGHT_ROWS.iter().map(|(id, _)| *id).collect::<Vec<_>>()
        );
        for id in [
            "torch",
            "timer",
            "dispatch",
            "pc_link",
            "tv_link",
            "playbooks",
        ] {
            assert_eq!(status_of(&out, id), Verdict::Skipped, "{id}");
        }
        assert_eq!(
            out.iter().filter(|c| c.status == Verdict::Passed).count(),
            9
        );
        assert_eq!(
            out.iter().filter(|c| c.status == Verdict::Failed).count(),
            0
        );
        assert_eq!(
            detail_of(&out, "keys"),
            "2 of 3 background model routes have their key."
        );
        assert_eq!(
            detail_of(&out, "volume"),
            "Set step 6 and read it back, then put it back to 7."
        );
        assert_eq!(
            out.iter().find(|c| c.id == "volume").map(|c| c.ms),
            Some(40)
        );
        assert!(detail_of(&out, "torch").contains("light up the room"));
    }

    #[test]
    fn what_the_night_couldnt_read_is_never_a_pass() {
        let out = night_checks(&NightProbes::default());
        assert!(out.iter().all(|c| c.status != Verdict::Passed), "{out:?}");
        assert_eq!(status_of(&out, "core"), Verdict::Failed);
        assert_eq!(status_of(&out, "storage"), Verdict::Failed);
        assert_eq!(status_of(&out, "plan_readers"), Verdict::Skipped);
        assert_eq!(status_of(&out, "app_control"), Verdict::Skipped);
        assert_eq!(status_of(&out, "wake_word"), Verdict::Skipped);
        assert!(detail_of(&out, "wake_word").starts_with("Not known yet"));
        assert_eq!(status_of(&out, "keys"), Verdict::Failed);
        assert_eq!(status_of(&out, "volume"), Verdict::Skipped);
        // A wrong answer from the core is a failure, not a pass.
        let wrong = NightProbes {
            core_answers: vec!["dumb".into(), "smart".into()],
            ..night()
        };
        assert_eq!(status_of(&night_checks(&wrong), "core"), Verdict::Failed);
    }

    #[test]
    fn the_wake_word_fails_only_when_it_was_meant_to_listen() {
        let off = NightProbes {
            wake_word_on: Some(false),
            wake_listening: Some(false),
            ..night()
        };
        assert_eq!(
            status_of(&night_checks(&off), "wake_word"),
            Verdict::Skipped
        );
        let deaf = NightProbes {
            wake_listening: Some(false),
            ..night()
        };
        let out = night_checks(&deaf);
        assert_eq!(status_of(&out, "wake_word"), Verdict::Failed);
        assert!(detail_of(&out, "wake_word").contains("won't work until JARVIS is opened"));
    }

    #[test]
    fn the_volume_must_read_back_and_be_put_back() {
        let with = |v: VolumeProbe| {
            night_checks(&NightProbes {
                volume: Some(v),
                ..night()
            })
        };
        let base = VolumeProbe {
            before: 7,
            target: 6,
            set_ok: true,
            read: 6,
            after: 7,
        };
        // The setter said ok but the phone read something else.
        let out = with(VolumeProbe {
            read: 7,
            ..base.clone()
        });
        assert_eq!(status_of(&out, "volume"), Verdict::Failed);
        assert_eq!(
            detail_of(&out, "volume"),
            "Asked for step 6 and it read 7; it's back at 7."
        );
        // The phone read the step but the setter said it failed: only both count.
        let out = with(VolumeProbe {
            set_ok: false,
            ..base.clone()
        });
        assert_eq!(status_of(&out, "volume"), Verdict::Failed);
        // Not put back: a failure whatever the read-back said.
        let out = with(VolumeProbe {
            after: 6,
            ..base.clone()
        });
        assert_eq!(status_of(&out, "volume"), Verdict::Failed);
        assert_eq!(
            detail_of(&out, "volume"),
            "Couldn't put the media volume back to step 7: it's at step 6."
        );
        let out = with(VolumeProbe {
            after: -1,
            ..base.clone()
        });
        assert!(detail_of(&out, "volume").ends_with("it couldn't be read afterwards."));
        // Nothing moved: nothing to pass.
        let out = with(VolumeProbe {
            target: 7,
            read: 7,
            ..base
        });
        assert_eq!(status_of(&out, "volume"), Verdict::Skipped);
        // Skipped, with the reason, when a change could be heard.
        let playing = NightProbes {
            volume: None,
            volume_skip: "playing".into(),
            ..night()
        };
        let out = night_checks(&playing);
        assert_eq!(status_of(&out, "volume"), Verdict::Skipped);
        assert!(detail_of(&out, "volume").contains("could have been heard"));
    }

    #[test]
    fn the_plan_readers_must_agree_and_be_right() {
        let mut disagree = night();
        if let Some(r) = disagree.readers.get_mut(1) {
            r.kotlin = Some(PlanVerdict {
                ok: true,
                reason: String::new(),
                steps: 1,
            });
        }
        let out = night_checks(&disagree);
        assert_eq!(status_of(&out, "plan_readers"), Verdict::Failed);
        assert!(detail_of(&out, "plan_readers").contains("disagreed"));
        let mut silent = night();
        if let Some(r) = silent.readers.get_mut(0) {
            r.kotlin = None;
        }
        assert_eq!(
            status_of(&night_checks(&silent), "plan_readers"),
            Verdict::Failed
        );
        let mut misread = night();
        if let Some(r) = misread.readers.get_mut(1) {
            r.expect_ok = true;
        }
        let out = night_checks(&misread);
        assert_eq!(status_of(&out, "plan_readers"), Verdict::Failed);
        assert_eq!(
            detail_of(&out, "plan_readers"),
            "Both plan readers misread a known plan."
        );
    }

    #[test]
    fn an_interrupted_night_is_recorded_not_run_again() {
        for restore in ["", "restored", "left"] {
            let p = NightProbes {
                interrupted: true,
                restore: restore.into(),
                ..night()
            };
            let out = night_checks(&p);
            assert_eq!(out.len(), 15);
            assert!(
                out.iter().all(|c| c.status == Verdict::Skipped),
                "{restore}"
            );
            assert!(out.iter().all(|c| c.ms == 0));
        }
        let p = NightProbes {
            interrupted: true,
            restore: "failed".into(),
            ..night()
        };
        let out = night_checks(&p);
        assert_eq!(status_of(&out, "volume"), Verdict::Failed);
        assert_eq!(
            out.iter().filter(|c| c.status == Verdict::Failed).count(),
            1
        );
    }

    #[test]
    fn the_morning_notice_comes_only_when_something_failed() {
        let file = night_evidence(&night(), "b", "t", "2026-12-16");
        assert_eq!(file["notice"], Value::Null);
        let one = NightProbes {
            accessibility: Some(false),
            ..night()
        };
        let file = night_evidence(&one, "b", "t", "2026-12-16");
        assert_eq!(
            file["notice"]["title"],
            "Overnight self-test: 1 check failed"
        );
        assert_eq!(
            file["notice"]["text"],
            "App control failed. Open Settings ▸ Diagnostics to see why."
        );
        let two = NightProbes {
            accessibility: Some(false),
            routes: 0,
            ..night()
        };
        let file = night_evidence(&two, "b", "t", "2026-12-16");
        assert_eq!(
            file["notice"]["text"],
            "App control and AI provider (background) failed. Open Settings ▸ Diagnostics to see why."
        );
        let five = night_checks(&NightProbes {
            readers: vec![reader(GOOD, true)],
            ..NightProbes::default()
        });
        let n = notice(&five).unwrap_or(Notice {
            title: String::new(),
            text: String::new(),
        });
        assert_eq!(n.title, "Overnight self-test: 3 checks failed");
        assert_eq!(
            n.text,
            "Decision core, App storage and AI provider (background) failed. Open Settings ▸ Diagnostics to see why."
        );
        let many: Vec<Check> = NIGHT_ROWS
            .iter()
            .take(5)
            .map(|(id, title)| Check {
                id,
                title,
                status: Verdict::Failed,
                detail: String::new(),
                ms: 0,
            })
            .collect();
        assert_eq!(
            notice(&many).map(|n| n.text),
            Some("Decision core, App storage, Plan readers and 2 more failed. Open Settings ▸ Diagnostics to see why.".to_string())
        );
    }

    #[test]
    fn the_overnight_file_has_the_buttons_shape_and_nothing_the_gate_counts() {
        let out = night_evidence(
            &night(),
            "JARVIS 3.1.0 (Android API 36)",
            "2026-12-16T02:10:00.000Z",
            "2026-12-16",
        );
        let file = &out["file"];
        let button = evidence(&healthy(), "x", "y");
        let keys = |v: &Value| v.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>());
        assert_eq!(keys(file), keys(&button));
        for key in ["runs", "stops", "devices", "battery"] {
            assert_eq!(file[key], json!([]), "{key}");
        }
        assert_eq!(file["checks"], json!({}));
        let t = &file["self_test"];
        assert_eq!(t["kind"], "self_test");
        assert_eq!(t["trigger"], "overnight");
        assert_eq!(t["night"], "2026-12-16");
        assert_eq!(t["at"], "2026-12-16T02:10:00.000Z");
        assert_eq!(
            (
                t["passed"].clone(),
                t["failed"].clone(),
                t["skipped"].clone()
            ),
            (json!(9), json!(0), json!(6))
        );
        assert_eq!(t["results"][8]["id"], "volume");
        assert_eq!(t["results"][8]["status"], "passed");
    }

    #[test]
    fn kotlin_reaches_it_through_the_one_door() {
        // The JSON `SelfTestNight.kt` sends over JNI (snake_case, as the button's probes).
        let probes = json!({
            "core_answers": ["dumb", "very-smart"],
            "storage": true,
            "readers": [{"plan": serde_json::from_str::<Value>(GOOD).unwrap_or_default(), "expect_ok": true,
                         "kotlin": {"ok": true, "reason": "", "steps": 1}}],
            "accessibility": true, "microphone": null,
            "battery_exempt": true, "background_restricted": false,
            "wake_word_on": false, "wake_listening": false,
            "routes": 1, "usable_routes": 1,
            "volume": null, "volume_skip": "playing",
            "interrupted": false, "restore": "",
            "ms": {"core": 1}
        });
        let out = crate::bridge::call(
            "setup.overnight_test",
            json!([
                probes,
                "JARVIS 3.1.0 (Android API 36)",
                "2026-12-16T02:10:00.000Z",
                "2026-12-16"
            ]),
        );
        let Ok(out) = out else {
            panic!("{out:?}");
        };
        let t = &out["file"]["self_test"];
        assert_eq!(t["results"][2]["status"], "passed", "{t}");
        assert_eq!(t["results"][4]["status"], "skipped"); // microphone unread
        assert_eq!(t["passed"], 6); // core, storage, readers, app control, background, keys
        assert_eq!(out["notice"], Value::Null);
    }
}
