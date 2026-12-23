//! The approval ledger: every yes or no the user gave a consent prompt (a message or call
//! card, a phone task's up-front consent, a PC action), and what it says about what they
//! usually approve. MASTERPLAN idea 10, "earned trust", first step: record and show only.
//! Nothing here changes whether JARVIS asks; a row becomes a rule only when the user turns
//! it into one, which is a later step and waits on native approvals (F4, SECURITY N4).
//!
//! The ledger is kept by `memory/approvals.ts`, on this phone only. It holds who and where,
//! never a message's words.

use crate::js;
use serde::{Deserialize, Serialize};

/// The most entries kept; the oldest goes first.
pub const MAX_ENTRIES: usize = 500;

/// The longest contact or app kept, in UTF-16 units.
const MAX_FIELD: usize = 80;

/// One answer to one prompt.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// What was asked: "message", "call", "task" (a phone task's up-front consent) or "pc".
    pub kind: String,
    /// The contact, as the card named them; empty when there is none.
    #[serde(default)]
    pub contact: String,
    /// The app's id ("whatsapp", "sms", "phone"); empty when there is none.
    #[serde(default)]
    pub app: String,
    /// true: approved. false: declined.
    pub yes: bool,
    /// Where it was answered: "app" (the card) or "notification".
    #[serde(default)]
    pub via: String,
    pub at: f64,
}

/// What the user usually answers for one kind of prompt to one contact in one app.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Usual {
    /// The group's id (kind, contact and app, lower case): stable across calls.
    pub id: String,
    /// The row as it reads: "Messages to Mum on WhatsApp".
    pub label: String,
    pub kind: String,
    pub contact: String,
    pub app: String,
    pub yes: u32,
    pub no: u32,
    /// Approvals since the last decline (all of them when there was none).
    pub streak: u32,
    /// When it was last answered.
    pub last: f64,
}

fn clean(s: &str) -> String {
    let t = js::trim(s)
        .split(js::is_js_space)
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if js::utf16_len(&t) > MAX_FIELD {
        js::utf16_slice(&t, 0, MAX_FIELD)
    } else {
        t
    }
}

/// The ledger with `entry` added (cleaned), keeping the newest [`MAX_ENTRIES`]. An entry
/// with no kind is not recorded.
pub fn record(mut entries: Vec<Entry>, entry: Entry) -> Vec<Entry> {
    let kind = clean(&entry.kind).to_lowercase();
    if kind.is_empty() {
        return entries;
    }
    entries.push(Entry {
        kind,
        contact: clean(&entry.contact),
        app: clean(&entry.app).to_lowercase(),
        via: clean(&entry.via).to_lowercase(),
        ..entry
    });
    entries.sort_by(|a, b| a.at.total_cmp(&b.at));
    let over = entries.len().saturating_sub(MAX_ENTRIES);
    entries.drain(..over);
    entries
}

fn app_label(app: &str) -> String {
    match app {
        "whatsapp" => "WhatsApp".into(),
        "sms" => "SMS".into(),
        "phone" => "Phone".into(),
        "pc" => "PC".into(),
        other => other.to_owned(),
    }
}

/// How a group reads on the page.
fn label(kind: &str, contact: &str, app: &str) -> String {
    let to = if contact.is_empty() {
        String::new()
    } else {
        format!(" to {contact}")
    };
    // A plain call is a phone call; a call on WhatsApp says so.
    let on = if app.is_empty() || (kind == "call" && app == "phone") {
        String::new()
    } else {
        format!(" on {}", app_label(app))
    };
    match kind {
        "message" => format!("Messages{to}{on}"),
        "call" => format!("Calls{to}{on}"),
        "task" => "Phone tasks that reach someone (send, share, post or call)".into(),
        "pc" => "Actions on your PC".into(),
        // A cross-device act's card (deviceApproval.ts records `device:<act>`): read as the
        // raw key "device:mcp_call" on the device run of 2026-12-17.
        device if device.starts_with("device:") => device_label(&device["device:".len()..]).into(),
        other => format!("{other}{to}{on}"),
    }
}

/// A cross-device act in words (the acts are `DeviceAct.act` in deviceApproval.ts).
fn device_label(act: &str) -> &'static str {
    match act {
        "mcp_call" => "Tools on your MCP servers",
        "handoff_url" => "Pages handed to your other devices",
        "send_file" => "Files sent to your PC",
        "get_file" => "Files brought from your PC",
        "cast" => "Casting to a TV",
        _ => "Actions on your other devices",
    }
}

/// The row's id for an entry: its kind, contact (any case) and app (`usual` groups by it).
fn row_id(e: &Entry) -> String {
    format!("{}|{}|{}", e.kind, e.contact.to_lowercase(), e.app)
}

/// Every entry except those of the row `id` (Memory ▸ What I've learned ▸ Forget it).
pub fn forget(entries: Vec<Entry>, id: &str) -> Vec<Entry> {
    entries.into_iter().filter(|e| row_id(e) != id).collect()
}

/// Each kind, contact and app the user answered, with how often they said yes and no. Most
/// approvals in a row first, then most approvals, then most recent.
pub fn usual(entries: &[Entry]) -> Vec<Usual> {
    let mut sorted: Vec<&Entry> = entries.iter().collect();
    sorted.sort_by(|a, b| a.at.total_cmp(&b.at));
    let mut rows: Vec<Usual> = Vec::new();
    for e in sorted {
        let id = row_id(e);
        if !rows.iter().any(|r| r.id == id) {
            rows.push(Usual {
                id: id.clone(),
                label: String::new(),
                kind: e.kind.clone(),
                contact: String::new(),
                app: e.app.clone(),
                yes: 0,
                no: 0,
                streak: 0,
                last: 0.0,
            });
        }
        let Some(r) = rows.iter_mut().find(|r| r.id == id) else {
            continue;
        };
        // The contact as most recently named.
        r.contact = e.contact.clone();
        r.last = e.at;
        if e.yes {
            r.yes += 1;
            r.streak += 1;
        } else {
            r.no += 1;
            r.streak = 0;
        }
    }
    for r in &mut rows {
        r.label = label(&r.kind, &r.contact, &r.app);
    }
    rows.sort_by(|a, b| {
        b.streak
            .cmp(&a.streak)
            .then(b.yes.cmp(&a.yes))
            .then(b.last.total_cmp(&a.last))
    });
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(kind: &str, contact: &str, app: &str, yes: bool, at: f64) -> Entry {
        Entry {
            kind: kind.into(),
            contact: contact.into(),
            app: app.into(),
            yes,
            via: "app".into(),
            at,
        }
    }

    #[test]
    fn records_cleaned_entries_in_order() {
        let list = record(vec![], entry(" Message ", "  Mum  ", "WhatsApp", true, 2.0));
        let list = record(list, entry("call", "Dad", "phone", false, 1.0));
        assert_eq!(list[0].kind, "call");
        assert_eq!(list[1].kind, "message");
        assert_eq!(list[1].contact, "Mum");
        assert_eq!(list[1].app, "whatsapp");
    }

    #[test]
    fn an_entry_without_a_kind_is_not_recorded() {
        assert!(record(vec![], entry("  ", "Mum", "", true, 1.0)).is_empty());
    }

    #[test]
    fn keeps_the_newest_entries_and_clips_long_fields() {
        let mut list = vec![];
        for i in 0..(MAX_ENTRIES + 3) {
            list = record(list, entry("message", "Mum", "sms", true, i as f64));
        }
        assert_eq!(list.len(), MAX_ENTRIES);
        assert_eq!(list[0].at, 3.0);
        let long = record(vec![], entry("message", &"x".repeat(200), "", true, 0.0));
        assert_eq!(long[0].contact.len(), MAX_FIELD);
    }

    #[test]
    fn groups_by_kind_contact_and_app_with_a_streak() {
        let list = vec![
            entry("message", "Mum", "whatsapp", true, 1.0),
            entry("message", "mum", "whatsapp", false, 2.0),
            entry("message", "Mum", "whatsapp", true, 3.0),
            entry("message", "Mum", "whatsapp", true, 4.0),
            entry("message", "Mum", "sms", true, 5.0),
            entry("call", "Dad", "phone", true, 6.0),
        ];
        let rows = usual(&list);
        assert_eq!(rows.len(), 3);
        let mum = &rows[0];
        assert_eq!(mum.label, "Messages to Mum on WhatsApp");
        assert_eq!((mum.yes, mum.no, mum.streak, mum.last), (3, 1, 2, 4.0));
        // Same streak and yeses: the more recent first.
        assert_eq!(rows[1].label, "Calls to Dad");
        assert_eq!(rows[2].label, "Messages to Mum on SMS");
    }

    #[test]
    fn forgets_one_row_in_any_case() {
        let entries = vec![
            entry("message", "Mum", "whatsapp", true, 1.0),
            entry("message", "mum", "whatsapp", false, 2.0),
            entry("message", "Mum", "sms", true, 3.0),
            entry("call", "Mum", "phone", true, 4.0),
        ];
        let left = forget(entries, "message|mum|whatsapp");
        assert_eq!(left.len(), 2);
        assert!(left.iter().all(|e| e.app != "whatsapp"));
        assert_eq!(usual(&left).len(), 2);
        assert_eq!(forget(left.clone(), "no|such|row").len(), 2);
    }

    #[test]
    fn labels_tasks_and_pc_actions() {
        let rows = usual(&[
            entry("task", "", "", false, 1.0),
            entry("pc", "", "pc", true, 2.0),
            entry("call", "Priya", "whatsapp", true, 3.0),
        ]);
        let devices = usual(&[
            entry("device:mcp_call", "", "", true, 1.0),
            entry("device:something_new", "", "", true, 2.0),
        ]);
        let words: Vec<&str> = devices.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(
            words,
            vec!["Actions on your other devices", "Tools on your MCP servers"]
        );
        let labels: Vec<&str> = rows.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(
            labels,
            vec![
                "Calls to Priya on WhatsApp",
                "Actions on your PC",
                "Phone tasks that reach someone (send, share, post or call)"
            ]
        );
        assert_eq!((rows[2].yes, rows[2].no, rows[2].streak), (0, 1, 0));
    }
}
