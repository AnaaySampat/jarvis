//! The `setup` domain: "Check my setup", after OpenClaw's `doctor`. One tap walks the
//! facts JARVIS already has (the native health report, the settings, what's waiting on
//! home Wi-Fi or messages) and says, for each thing that needs the user, what is wrong,
//! why it matters, and the one action that fixes it.
//!
//! Facts in, findings out: the facade (`src/brain/setupCheck.ts`) reads the facts and runs
//! the fix the user taps, through the same buttons Settings already has. A check only
//! reports what a fact says: a permission nobody could read is "not checked", never
//! "fine".

use crate::bridge::{run, unknown, CoreError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub mod self_test;

/// The phone's own answers, each absent when it couldn't be read.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Facts {
    /// The Android app answered its health check (`health_status`).
    pub native: bool,
    pub online: bool,
    /// A model provider key (or service account) is saved.
    pub keys: bool,
    pub accessibility: Option<bool>,
    pub microphone: Option<bool>,
    pub calendar: Option<bool>,
    pub notification_access: Option<bool>,
    pub notifications: Option<bool>,
    pub battery_exempt: Option<bool>,
    pub background_restricted: Option<bool>,
    /// Settings that depend on a permission.
    pub wake_word: bool,
    pub whatsapp: bool,
    pub calendar_sync: bool,
    pub telegram: bool,
    /// The Telegram listener's last word (TelegramBot.kt): "ok", "unauthorized",
    /// "conflict", "offline", "no_token" or "" (not answered yet).
    pub telegram_state: String,
    /// Paired PC (`usePcLink`): "online", "connecting", "offline", "unauthorized", or ""
    /// (or "idle") when none is paired.
    pub pc_state: String,
    /// What waits on the home Wi-Fi, and on messages.
    pub home_waiting: u32,
    pub homes: u32,
    pub message_waiting: u32,
    /// Timed routines and standing reminders that come as notifications.
    pub notifying: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Needs the user.
    Fix,
    /// Couldn't be checked.
    Unknown,
    Ok,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Fix {
    /// What the facade runs: keys, test, wifi, accessibility, app_permissions,
    /// notifications, notification_access, background, home_wifi, pair, telegram.
    pub action: &'static str,
    pub label: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Item {
    pub id: &'static str,
    pub status: Status,
    pub title: String,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix: Option<Fix>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Report {
    pub items: Vec<Item>,
    /// How many need the user.
    pub fixes: usize,
    pub summary: String,
}

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "check" => run(args, |(facts,): (Facts,)| check(&facts)),
        "self_test" => run(
            args,
            |(probes, build_id, at): (self_test::Probes, String, String)| {
                self_test::evidence(&probes, &build_id, &at)
            },
        ),
        // The overnight run's verdicts, asked over JNI by `SelfTestNight.kt` (idea 11).
        "overnight_test" => run(
            args,
            |(probes, build_id, at, night): (self_test::NightProbes, String, String, String)| {
                self_test::night_evidence(&probes, &build_id, &at, &night)
            },
        ),
        _ => unknown(name),
    }
}

fn item(id: &'static str, status: Status, title: &str, detail: &str) -> Item {
    Item {
        id,
        status,
        title: title.to_owned(),
        detail: detail.to_owned(),
        fix: None,
    }
}

fn with(mut i: Item, action: &'static str, label: &'static str) -> Item {
    i.fix = Some(Fix { action, label });
    i
}

/// A permission row: fixed when denied, "not checked" when unread, fine when granted.
fn permission(
    id: &'static str,
    value: Option<bool>,
    ok: &str,
    denied: (&str, &str),
    action: &'static str,
) -> Item {
    match value {
        Some(true) => item(id, Status::Ok, ok, ""),
        Some(false) => with(item(id, Status::Fix, denied.0, denied.1), action, "Allow"),
        None => item(
            id,
            Status::Unknown,
            denied.0,
            "Not checked: the phone didn't say. Reopen JARVIS and check again.",
        ),
    }
}

pub fn check(f: &Facts) -> Report {
    let mut items = Vec::new();

    items.push(if f.keys {
        with(
            item(
                "keys",
                Status::Ok,
                "An AI key is saved",
                "Test it to see which models answer.",
            ),
            "test",
            "Test",
        )
    } else {
        with(
            item(
                "keys",
                Status::Fix,
                "No AI key yet",
                "JARVIS needs one to think. A free Gemini key takes a minute.",
            ),
            "keys",
            "Add a key",
        )
    });

    if !f.online {
        items.push(with(
            item(
                "network",
                Status::Fix,
                "No internet connection",
                "Connect to Wi-Fi or mobile data: every answer needs the AI service.",
            ),
            "wifi",
            "Open Wi-Fi settings",
        ));
    }

    if f.native {
        items.push(permission(
            "accessibility",
            f.accessibility,
            "App control is on",
            (
                "App control is off",
                "Without it JARVIS can't open apps, tap or type for you, or read the screen.",
            ),
            "accessibility",
        ));
        let mic_why = if f.wake_word {
            "The wake word is on but can't hear anything, and the mic button won't work."
        } else {
            "The mic button won't work; typing still does."
        };
        items.push(permission(
            "microphone",
            f.microphone,
            "Microphone allowed",
            ("The microphone is blocked", mic_why),
            "app_permissions",
        ));
        let notes_why = if f.notifying > 0 {
            "Your timed routines and standing reminders come as notifications, and Android is \
             hiding them."
        } else {
            "Reminders, task progress and the Stop button come as notifications, and Android \
             is hiding them."
        };
        items.push(permission(
            "notifications",
            f.notifications,
            "Notifications allowed",
            ("Notifications are blocked", notes_why),
            "notifications",
        ));
        // Telegram is read over the network, not from notifications.
        let needs_access = f.whatsapp || f.message_waiting > 0;
        if needs_access || f.notification_access == Some(true) {
            let why = match (f.whatsapp, f.message_waiting > 0) {
                (true, _) => "WhatsApp on the phone is on, but JARVIS can't see any messages.",
                (false, true) => "A standing reminder waits for a message JARVIS can't see.",
                _ => "JARVIS can't read your notifications when you ask.",
            };
            items.push(permission(
                "notification_access",
                f.notification_access,
                "Notification access is on",
                ("Notification access is off", why),
                "notification_access",
            ));
        }
        if f.calendar_sync {
            items.push(permission(
                "calendar",
                f.calendar,
                "Calendar allowed",
                (
                    "Calendar access is off",
                    "Agenda items can't be added to your phone's calendar: JARVIS opens a draft \
                     for you instead.",
                ),
                "app_permissions",
            ));
        }
        match (f.background_restricted, f.battery_exempt) {
            (Some(true), _) | (_, Some(false)) => items.push(with(
                item(
                    "background",
                    Status::Fix,
                    "Android may pause JARVIS",
                    "Battery saving can stop the wake word, phone tasks and reminders while \
                     JARVIS is in the background.",
                ),
                "background",
                "Allow",
            )),
            (Some(false), Some(true)) => {
                items.push(item("background", Status::Ok, "Runs in the background", ""))
            }
            _ => items.push(item(
                "background",
                Status::Unknown,
                "Background running",
                "Not checked: the phone didn't say.",
            )),
        }
        if f.home_waiting > 0 {
            items.push(if f.homes > 0 {
                item("home_wifi", Status::Ok, "Home Wi-Fi is known", "")
            } else {
                with(
                    item(
                        "home_wifi",
                        Status::Fix,
                        "JARVIS doesn't know your home Wi-Fi",
                        "Something waits for you to get home, and it can't happen yet. Tap \
                         this while you're at home, on your Wi-Fi.",
                    ),
                    "home_wifi",
                    "This Wi-Fi is home",
                )
            });
        }
    } else {
        items.push(item(
            "phone",
            Status::Unknown,
            "Phone permissions",
            "Not checked: this isn't the Android app, or it didn't answer.",
        ));
    }

    match f.pc_state.as_str() {
        "" | "idle" => {}
        "online" => items.push(item("pc", Status::Ok, "Your PC is connected", "")),
        "connecting" => items.push(item(
            "pc",
            Status::Unknown,
            "Connecting to your PC",
            "Check again in a moment.",
        )),
        "rejected" | "unauthorized" => items.push(with(
            item(
                "pc",
                Status::Fix,
                "Your PC rejected the pairing",
                "Pair again from the PC's JARVIS.",
            ),
            "pair",
            "Pair again",
        )),
        _ => items.push(item(
            "pc",
            Status::Unknown,
            "Your PC is offline",
            "It may be asleep or off; JARVIS can wake it if Wake-on-LAN is set up.",
        )),
    }

    if f.telegram {
        items.push(match f.telegram_state.as_str() {
            "ok" => item("telegram", Status::Ok, "Telegram bot is connected", ""),
            "unauthorized" => with(
                item(
                    "telegram",
                    Status::Fix,
                    "Telegram refused the bot token",
                    "The token is wrong or was revoked: get a new one from @BotFather.",
                ),
                "telegram",
                "Open Telegram settings",
            ),
            "no_token" => with(
                item(
                    "telegram",
                    Status::Fix,
                    "Telegram has no bot token",
                    "Make a bot with @BotFather and paste its token.",
                ),
                "telegram",
                "Open Telegram settings",
            ),
            "conflict" => with(
                item(
                    "telegram",
                    Status::Fix,
                    "Another program reads the Telegram bot",
                    "Only one program can read a bot: stop the other, or give JARVIS its own bot.",
                ),
                "telegram",
                "Open Telegram settings",
            ),
            "offline" => item(
                "telegram",
                Status::Unknown,
                "Telegram can't be reached",
                "It retries on its own once the phone is online.",
            ),
            _ => item(
                "telegram",
                Status::Unknown,
                "Telegram bot",
                "Not checked yet: it connects within a minute of being turned on.",
            ),
        });
    }

    // Things to fix first, then what couldn't be checked, then what's fine.
    items.sort_by_key(|i| match i.status {
        Status::Fix => 0,
        Status::Unknown => 1,
        Status::Ok => 2,
    });
    let fixes = items.iter().filter(|i| i.status == Status::Fix).count();
    let unknown = items.iter().filter(|i| i.status == Status::Unknown).count();
    let summary = match (fixes, unknown) {
        (0, 0) => "Everything checks out.".to_owned(),
        (0, n) => format!(
            "Nothing needs you. {n} thing{} couldn't be checked.",
            if n == 1 { "" } else { "s" }
        ),
        (1, _) => "One thing needs you.".to_owned(),
        (n, _) => format!("{n} things need you."),
    };
    Report {
        items,
        fixes,
        summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn healthy() -> Facts {
        Facts {
            native: true,
            online: true,
            keys: true,
            accessibility: Some(true),
            microphone: Some(true),
            calendar: Some(true),
            notification_access: Some(true),
            notifications: Some(true),
            battery_exempt: Some(true),
            background_restricted: Some(false),
            wake_word: true,
            ..Facts::default()
        }
    }

    fn ids(r: &Report, status: Status) -> Vec<&'static str> {
        r.items
            .iter()
            .filter(|i| i.status == status)
            .map(|i| i.id)
            .collect()
    }

    #[test]
    fn a_healthy_phone_checks_out() {
        let r = check(&healthy());
        assert_eq!(r.fixes, 0);
        assert_eq!(r.summary, "Everything checks out.");
        assert!(ids(&r, Status::Unknown).is_empty());
    }

    #[test]
    fn each_problem_comes_first_with_its_fix() {
        let f = Facts {
            keys: false,
            accessibility: Some(false),
            microphone: Some(false),
            whatsapp: true,
            notification_access: Some(false),
            battery_exempt: Some(false),
            home_waiting: 1,
            homes: 0,
            pc_state: "rejected".into(),
            ..healthy()
        };
        let r = check(&f);
        assert_eq!(r.summary, "7 things need you.");
        let fixes: Vec<(&str, &str)> = r
            .items
            .iter()
            .take(r.fixes)
            .filter_map(|i| i.fix.as_ref().map(|x| (i.id, x.action)))
            .collect();
        assert_eq!(
            fixes,
            vec![
                ("keys", "keys"),
                ("accessibility", "accessibility"),
                ("microphone", "app_permissions"),
                ("notification_access", "notification_access"),
                ("background", "background"),
                ("home_wifi", "home_wifi"),
                ("pc", "pair"),
            ]
        );
        let mic = r.items.iter().find(|i| i.id == "microphone");
        assert!(mic.is_some_and(|i| i.detail.contains("wake word is on")));
    }

    #[test]
    fn what_nobody_could_read_is_not_called_fine() {
        let f = Facts {
            accessibility: None,
            battery_exempt: None,
            background_restricted: None,
            ..healthy()
        };
        let r = check(&f);
        assert_eq!(
            ids(&r, Status::Unknown),
            vec!["accessibility", "background"]
        );
        assert!(r.summary.contains("2 things couldn't be checked"));
        let off = check(&Facts {
            native: false,
            ..healthy()
        });
        assert_eq!(ids(&off, Status::Unknown), vec!["phone"]);
    }

    #[test]
    fn rows_only_for_what_is_in_use() {
        let r = check(&Facts {
            notification_access: Some(false),
            ..healthy()
        });
        // Nothing needs notification access: no row, and nothing to fix.
        assert!(!r.items.iter().any(|i| i.id == "notification_access"));
        let r = check(&Facts {
            notification_access: Some(false),
            message_waiting: 2,
            ..healthy()
        });
        assert_eq!(ids(&r, Status::Fix), vec!["notification_access"]);
        let r = check(&Facts {
            telegram: true,
            telegram_state: "unauthorized".into(),
            ..healthy()
        });
        assert_eq!(r.summary, "One thing needs you.");
        // Telegram is read over the network: notification access is no business of its.
        for state in ["no_token", "conflict"] {
            let r = check(&Facts {
                telegram: true,
                telegram_state: state.into(),
                notification_access: Some(false),
                ..healthy()
            });
            assert_eq!(ids(&r, Status::Fix), vec!["telegram"]);
        }
    }
}
