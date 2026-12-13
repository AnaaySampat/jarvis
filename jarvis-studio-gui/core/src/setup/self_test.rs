//! The self-test (MASTERPLAN F0, first step): a Settings ▸ Diagnostics button runs checks
//! that need no human and change nothing, then saves the results as a JSON file shaped like
//! `docs/acceptance/foundation-evidence.json`. The facade (`src/brain/selfTest.ts`) runs the
//! probes and times them; this module turns what they found into verdicts and the file.
//!
//! The file has the ledger's top-level keys, with every one the gate counts left empty:
//! its results go under `self_test`, which `scripts/foundation-gate.mjs` never reads, so a
//! self-test can't stand in for the live runs the gate asks for. A probe that couldn't run
//! is "skipped" or "failed", never "passed".

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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
    pub ms: std::collections::BTreeMap<String, u64>,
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

fn yes_no(
    id: &'static str,
    title: &'static str,
    value: Option<bool>,
    ok: &str,
    bad: &str,
) -> (&'static str, &'static str, Verdict, String) {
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

/// The checks, in the order the page lists them.
pub fn checks(p: &Probes) -> Vec<Check> {
    let passed = |v: bool| if v { Verdict::Passed } else { Verdict::Failed };
    let background = match (p.battery_exempt, p.background_restricted) {
        (Some(true), Some(false)) => Some(true),
        (Some(_), Some(_)) => Some(false),
        _ => None,
    };
    let rows = vec![
        (
            "core",
            "Decision core",
            passed(p.core),
            if p.core { "The Rust core answered." } else { "The Rust core gave a wrong answer or none." }.to_string(),
        ),
        (
            "storage",
            "App storage",
            passed(p.storage),
            if p.storage { "Wrote, read back and removed a test value." } else { "A test value didn't read back: settings and memory may not be saved." }.to_string(),
        ),
        (
            "bridge",
            "Android bridge",
            passed(p.bridge),
            if p.bridge { "The Android app answered its health check." } else { "The Android app didn't answer: phone features won't work." }.to_string(),
        ),
        yes_no(
            "app_control",
            "App control",
            p.accessibility,
            "On: JARVIS can read and drive other apps.",
            "Off: phone tasks and \"This\" can't read the screen.",
        ),
        yes_no(
            "microphone",
            "Microphone",
            p.microphone,
            "Allowed.",
            "Not allowed: voice and the wake word can't hear you.",
        ),
        yes_no(
            "background",
            "Runs in the background",
            background,
            "Battery optimisation is off and nothing restricts JARVIS.",
            "Android may stop JARVIS in the background: the wake word, routines and reminders can miss.",
        ),
        if p.wake_word_on {
            yes_no(
                "wake_word",
                "Wake word",
                p.wake_listening,
                "Listening for \"Hey Jarvis\".",
                "Switched on, but not listening.",
            )
        } else {
            ("wake_word", "Wake word", Verdict::Skipped, "Switched off in Settings.".into())
        },
        (
            "keys",
            "AI provider",
            passed(p.keys),
            if p.keys { "A provider key is saved." } else { "No provider key: JARVIS can only run direct commands." }.to_string(),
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
            None => ("dispatch", "Tool dispatcher", Verdict::Skipped, "The brain isn't ready yet.".into()),
        },
        match p.pc_state.as_str() {
            "" | "idle" => ("pc_link", "PC link", Verdict::Skipped, "No PC is paired.".into()),
            "online" => ("pc_link", "PC link", Verdict::Passed, "The paired PC is connected.".into()),
            state => (
                "pc_link",
                "PC link",
                Verdict::Failed,
                format!("The paired PC isn't connected ({state})."),
            ),
        },
    ];
    rows.into_iter()
        .map(|(id, title, status, detail)| Check {
            id,
            title,
            status,
            detail,
            ms: p.ms.get(id).copied().unwrap_or(0),
        })
        .collect()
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
            "at": at,
            "passed": count(Verdict::Passed),
            "failed": count(Verdict::Failed),
            "skipped": count(Verdict::Skipped),
            "note": "Scripted on-device checks. Not live runs: the foundation gate doesn't count them.",
            "results": results,
        },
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
        assert_eq!(file["self_test"]["passed"], 10);
        assert_eq!(file["self_test"]["results"][0]["id"], "core");
        assert_eq!(file["self_test"]["results"][0]["status"], "passed");
    }
}
