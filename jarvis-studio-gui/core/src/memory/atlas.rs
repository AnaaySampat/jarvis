//! App Atlas (MASTERPLAN §2, `src/brain/memory/atlas.ts`): the pure decisions that turn
//! phone tasks the checker passed into skills that run in about two seconds.
//!
//! * [`build_template`]: a learned path's goal with its values replaced by the
//!   parameters they became, "message {contact} saying {message}", so the next request
//!   in the same shape can run the skill with no model in the loop. Built from word
//!   positions the trace recorded (`OperatorTrace.kt` `goalSlots`); a template exists only
//!   when every value the skill needs has its own place in the words.
//! * [`match_request`]: which promoted template a request fits, with the values it
//!   captured, in the user's own spelling. One template, one way of reading it, or none.
//! * [`same_path`]: did two compiled runs take the same path (same actions on the same
//!   controls)? Shadow mode counts a slow operator run that did as a match.
//! * [`readiness`]: may a skill run on its own: three verified replays, or a shadow
//!   record of at least three matches and 80 % of the last ten runs that the user then
//!   turned on with one tap. A repaired skill earns it again the same way.
//! * [`brinkable`]: may a skill's last step be a tap JARVIS asks about before pressing
//!   ("brink replay")? Send, share, post, reply: yes. Pay, buy, delete, sign in: never.
//! * [`control_words`] and [`money_app`]: the same rules for the native replay
//!   (`WorkflowCore.kt`, over JNI), which keeps no copy of them.

use super::{procedural, CONSEQUENCE};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

/// Words a brink tap may carry: the step sends what the skill prepared.
const BRINK: &str = r"\b(send|share|post|reply)\b";
/// Words a brink tap may never carry, even beside Send: money, deleting, accounts,
/// installing, calls. A tap like that stays the user's, every time.
const NEVER_BRINK: &str = r"\b(pay|payment|money|cash|upi|amount|donate|tip|purchase|buy|checkout|order|transfer|wire|bank|crypto|wallet|delete|trash|erase|remove|install|uninstall|password|passcode|pin|otp|one time|verification code|credential|log in|login|sign in|security|administrator|root|permission|call)\b";
/// Apps where Send moves money (UPI, wallets, banks, brokers): no brink and no request
/// template there, whatever the button says. Known packages, then words in the package.
const MONEY_APPS: &[&str] = &[
    "com.phonepe.app",
    "net.one97.paytm",
    "com.google.android.apps.nbu.paisa.user",
    "in.org.npci.upiapp",
    "in.amazon.mshop.android.shopping",
    "com.dreamplug.androidapp",
    "com.mobikwik_new",
    "com.freecharge.android",
    "com.bharatpe.app",
    "money.super.payments",
    "com.sbi.lotusintouch",
    "com.sbi.upi",
    "com.csam.icici.bank.imobile",
    "com.snapwork.hdfc",
    "com.axis.mobile",
    "com.msf.kbank.mobile",
    "com.zerodha.kite3",
    "com.nextbillion.groww",
    "com.paypal.android.p2pmobile",
];
const MONEY_WORDS: &[&str] = &[
    "pay", "upi", "bank", "wallet", "paisa", "money", "cash", "finance", "loan", "credit", "trade",
    "trading", "invest", "crypto", "broker", "insur", "kite", "groww",
];
/// Shadow promotion: at least this many matching runs …
pub const SHADOW_MIN_MATCHES: usize = 3;
/// … over at most this many of the latest observations …
pub const SHADOW_WINDOW: usize = 10;
/// … of which at least this share (in fifths) matched: 4/5 = 80 %.
const SHADOW_FIFTHS: usize = 4;
/// At most this many repairs in a row without a clean run; then the skill stays off.
pub const MAX_HEALS: u64 = 3;
/// Longest value a request may fill a slot with.
const MAX_VALUE: usize = 200;

/// The words of `text` the way `OperatorTrace.kt`'s `wordsKey` reads them: letters,
/// marks (vowel signs in Hindi or Tamil) and digits of any script, lower case, with each
/// word's place in `text`.
fn word_spans(text: &str) -> Vec<(usize, usize, String)> {
    js::with_re(r"[\p{L}\p{M}\p{N}]+", "u", |re| {
        re.find_iter(text)
            .map(|m| (m.start(), m.end(), m.as_str().to_lowercase()))
            .collect()
    })
}

/// `wordsKey`: the words of `text`, lower case, one space apart.
pub fn words_key(text: &str) -> Vec<String> {
    word_spans(text).into_iter().map(|(_, _, w)| w).collect()
}

/// Where a value of the run sat in the goal's words, `[from, to)`, as a parameter.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    pub from: usize,
    pub to: usize,
    pub parameter: String,
}

/// The goal `words` with each slot replaced by `{parameter}`, or `None` when the slots
/// don't describe the skill exactly: every parameter in `parameters` once, no overlap,
/// no two slots side by side (a request couldn't tell where one value ends), and at least
/// one word of the goal's own left to recognise the request by.
pub fn build_template(words: &[String], slots: &[Slot], parameters: &[String]) -> Option<String> {
    let mut slots: Vec<&Slot> = slots.iter().collect();
    slots.sort_by_key(|s| s.from);
    let names: HashSet<&str> = slots.iter().map(|s| s.parameter.as_str()).collect();
    if names.len() != slots.len()
        || names.len() != parameters.len()
        || parameters.iter().any(|p| !names.contains(p.as_str()))
    {
        return None;
    }
    let mut parts: Vec<String> = Vec::new();
    let mut at = 0;
    let mut literal = false;
    for slot in slots {
        if slot.from < at || slot.to <= slot.from || slot.to > words.len() {
            return None;
        }
        if slot.from == at && at > 0 && parts.last().is_some_and(|p| p.starts_with('{')) {
            return None;
        }
        for w in words.get(at..slot.from)? {
            parts.push(w.clone());
            literal = true;
        }
        if !js::test(r"^[a-z][a-z0-9_]{0,39}$", "", &slot.parameter) {
            return None;
        }
        parts.push(format!("{{{}}}", slot.parameter));
        at = slot.to;
    }
    for w in words.get(at..)? {
        parts.push(w.clone());
        literal = true;
    }
    let template = parts.join(" ");
    (literal && js::utf16_len(&template) <= 160).then_some(template)
}

/// A template's pieces: a literal word or a slot's parameter name.
#[derive(Debug, Clone, PartialEq)]
enum Part {
    Word(String),
    Slot(String),
}

fn parts(template: &str) -> Vec<Part> {
    template
        .split(' ')
        .filter(|p| !p.is_empty())
        .map(
            |p| match p.strip_prefix('{').and_then(|p| p.strip_suffix('}')) {
                Some(name) => Part::Slot(name.to_owned()),
                None => Part::Word(p.to_owned()),
            },
        )
        .collect()
}

/// Every way `parts` reads `words[at..]`, as slot → `(first word, last word + 1)`; stops
/// at two, which is enough to know a reading isn't the only one.
fn readings(
    parts: &[Part],
    words: &[(usize, usize, String)],
    at: usize,
    bound: &mut Vec<(String, usize, usize)>,
    found: &mut Vec<Vec<(String, usize, usize)>>,
) {
    if found.len() >= 2 {
        return;
    }
    let Some((first, rest)) = parts.split_first() else {
        if at == words.len() {
            found.push(bound.clone());
        }
        return;
    };
    match first {
        Part::Word(w) => {
            if words.get(at).is_some_and(|(_, _, u)| u == w) {
                readings(rest, words, at + 1, bound, found);
            }
        }
        Part::Slot(name) => {
            for end in (at + 1)..=words.len() {
                bound.push((name.clone(), at, end));
                readings(rest, words, end, bound, found);
                bound.pop();
                if found.len() >= 2 {
                    return;
                }
            }
        }
    }
}

/// What a request may start or end with that isn't part of the task.
fn trimmed(words: &[(usize, usize, String)]) -> &[(usize, usize, String)] {
    let lead = ["hey", "ok", "okay", "jarvis", "please", "kindly", "just"];
    let asks = ["can", "could", "would", "will"];
    let mut from = 0;
    loop {
        let w = words.get(from).map(|(_, _, w)| w.as_str());
        let next = words.get(from + 1).map(|(_, _, w)| w.as_str());
        if w.is_some_and(|w| lead.contains(&w)) {
            from += 1;
        } else if w.is_some_and(|w| asks.contains(&w)) && next == Some("you") {
            from += 2;
        } else {
            break;
        }
    }
    let mut to = words.len();
    while to > from {
        let w = words.get(to - 1).map(|(_, _, w)| w.as_str());
        if matches!(w, Some("please" | "thanks" | "jarvis")) {
            to -= 1;
        } else if to - from >= 2
            && w == Some("you")
            && words.get(to - 2).map(|(_, _, w)| w.as_str()) == Some("thank")
        {
            to -= 2;
        } else {
            break;
        }
    }
    words.get(from..to).unwrap_or(&[])
}

/// A skill a request could run: its id and its template.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub workflow_id: String,
    pub template: String,
}

/// The skill a request runs and the values it gives each parameter.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    pub workflow_id: String,
    pub parameters: Map<String, Value>,
}

fn read_one(template: &str, request: &str) -> Option<Map<String, Value>> {
    let all = word_spans(request);
    let ps = parts(template);
    for words in [&all[..], trimmed(&all)] {
        let mut found = Vec::new();
        readings(&ps, words, 0, &mut Vec::new(), &mut found);
        if found.len() > 1 {
            return None;
        }
        if let Some(reading) = found.pop() {
            let mut out = Map::new();
            for (name, from, to) in reading {
                let start = words.get(from)?.0;
                let end = words.get(to.checked_sub(1)?)?.1;
                let value = request.get(start..end)?.to_owned();
                if js::utf16_len(&value) > MAX_VALUE {
                    return None;
                }
                out.insert(name, json!(value));
            }
            return Some(out);
        }
    }
    None
}

/// The one skill `request` fits, with its values in the request's own spelling. When
/// two skills fit, the one with more of its own words wins; a tie runs neither.
pub fn match_request(request: &str, entries: &[Entry]) -> Option<Match> {
    let mut best: Option<(usize, Match)> = None;
    let mut tied = false;
    for entry in entries {
        let Some(parameters) = read_one(&entry.template, request) else {
            continue;
        };
        let literal = parts(&entry.template)
            .iter()
            .filter(|p| matches!(p, Part::Word(_)))
            .count();
        let candidate = Match {
            workflow_id: entry.workflow_id.clone(),
            parameters,
        };
        match &best {
            Some((n, _)) if *n > literal => {}
            Some((n, _)) if *n == literal => tied = true,
            _ => {
                best = Some((literal, candidate));
                tied = false;
            }
        }
    }
    if tied {
        return None;
    }
    best.map(|(_, m)| m)
}

/// A step as a path compares it: what it did, to which control, with which value.
fn signature(step: &Value) -> Value {
    json!([
        step.get("action"),
        step.get("packageName"),
        step.get("selector"),
        step.get("value"),
        step.get("direction"),
    ])
}

/// Did `a` and `b` (two compiled workflows) take the same path: the same app, the same
/// actions on the same controls with the same values, the same last step? Step ids and
/// postconditions (what the screens showed in between) don't count.
pub fn same_path(a: &Value, b: &Value) -> bool {
    let steps = |w: &Value| -> Vec<Value> {
        match w.get("procedure") {
            Some(Value::Array(items)) => items.iter().map(signature).collect(),
            _ => Vec::new(),
        }
    };
    let pkg = |w: &Value| w.get("app").and_then(|a| a.get("packageName")).cloned();
    let brink = |w: &Value| w.get("brink").and_then(|b| b.get("selector")).cloned();
    let handoff = |w: &Value| w.get("handoff").cloned();
    let (sa, sb) = (steps(a), steps(b));
    !sa.is_empty()
        && sa == sb
        && pkg(a) == pkg(b)
        && brink(a) == brink(b)
        && handoff(a) == handoff(b)
}

/// Whether a skill may run on its own, and the record behind it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Readiness {
    pub ready: bool,
    /// `verified` (three checked replays) or `shadow` (it matched the slow runs and the
    /// user turned it on), or empty.
    pub why: String,
    /// The shadow record is good enough for the user to turn the skill on with one tap.
    pub promotable: bool,
    /// Shadow record over the latest [`SHADOW_WINDOW`] runs.
    pub matches: usize,
    pub observed: usize,
    /// Repairs in a row since the last clean run; past [`MAX_HEALS`] JARVIS stops
    /// repairing and leaves the skill off.
    pub heals: u64,
}

fn shadow(workflow: &Value) -> Vec<bool> {
    match workflow.get("atlas").and_then(|a| a.get("shadow")) {
        Some(Value::Array(items)) => {
            let all: Vec<bool> = items.iter().map(|v| v.as_bool() == Some(true)).collect();
            let skip = all.len().saturating_sub(SHADOW_WINDOW);
            all.into_iter().skip(skip).collect()
        }
        _ => Vec::new(),
    }
}

/// May `workflow` run on its own? `qualifying` is how many of its successes
/// `procedural::qualifying_successes` counted for this revision. A shadow record never
/// turns a skill on by itself: it makes it `promotable`, and the user's tap
/// (`atlas.approvedAt`) turns it on, which holds only while the record stays good.
pub fn readiness(workflow: &Value, qualifying: usize) -> Readiness {
    let record = shadow(workflow);
    let matches = record.iter().filter(|m| **m).count();
    let observed = record.len();
    let atlas = workflow.get("atlas");
    let heals = atlas
        .and_then(|a| a.get("healedFrom"))
        .and_then(|h| h.get("heals"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let approved = atlas
        .and_then(|a| a.get("approvedAt"))
        .is_some_and(Value::is_number);
    // The shadow record and the user's tap belong to the revision they were made on.
    let this_revision = atlas.and_then(|a| a.get("revision")).is_some_and(|r| {
        r.as_f64().is_some() && r.as_f64() == workflow.get("revision").and_then(Value::as_f64)
    });
    let (matches, observed) = if this_revision {
        (matches, observed)
    } else {
        (0, 0)
    };
    let approved = approved && this_revision;
    let promotable = matches >= SHADOW_MIN_MATCHES && matches * 5 >= observed * SHADOW_FIFTHS;
    let why = if qualifying >= super::procedural::REQUIRED_SUCCESSES {
        "verified"
    } else if promotable && approved {
        "shadow"
    } else {
        ""
    };
    Readiness {
        ready: !why.is_empty() && heals <= MAX_HEALS,
        why: why.to_owned(),
        promotable,
        matches,
        observed,
        heals,
    }
}

fn fields(atlas: &Value) -> Map<String, Value> {
    match atlas {
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    }
}

/// `atlas` with one more shadow observation (did the slow run take this skill's path?)
/// for `revision`, keeping the latest [`SHADOW_WINDOW`]. An observation for another
/// revision starts the record over and drops the user's tap: trust is per revision.
pub fn observe(atlas: &Value, revision: u64, matched: bool) -> Value {
    let mut out = fields(atlas);
    let same = out.get("revision").and_then(Value::as_u64) == Some(revision);
    let mut record = if same {
        shadow(&json!({ "atlas": atlas }))
    } else {
        out.remove("approvedAt");
        Vec::new()
    };
    record.push(matched);
    let skip = record.len().saturating_sub(SHADOW_WINDOW);
    out.insert("revision".into(), json!(revision));
    out.insert(
        "shadow".into(),
        json!(record.into_iter().skip(skip).collect::<Vec<_>>()),
    );
    Value::Object(out)
}

/// `atlas` for the repaired revision `to` of revision `from`: one more repair in a row,
/// and no shadow record or tap carried over, so the repair earns trust again.
pub fn heal(atlas: &Value, from: u64, to: u64) -> Value {
    let mut out = fields(atlas);
    let heals = out
        .get("healedFrom")
        .and_then(|h| h.get("heals"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    out.remove("approvedAt");
    out.insert("shadow".into(), json!([]));
    out.insert("revision".into(), json!(to));
    out.insert(
        "healedFrom".into(),
        json!({"revision": from, "heals": heals + 1}),
    );
    Value::Object(out)
}

/// `atlas` with the user's tap that turns `revision` on. Only a promotable record of
/// that same revision takes it; anything else comes back unchanged.
pub fn approve(workflow: &Value, now: f64) -> Value {
    let atlas = workflow.get("atlas").cloned().unwrap_or(Value::Null);
    if !readiness(workflow, 0).promotable {
        return atlas;
    }
    let mut out = fields(&atlas);
    out.insert("approvedAt".into(), json!(now));
    Value::Object(out)
}

/// A clean run of `revision` (every step found as stored): the repair count starts over.
pub fn clean_run(atlas: &Value) -> Value {
    let mut out = fields(atlas);
    out.remove("healedFrom");
    Value::Object(out)
}

/// May a tap on a control named `text` (its id or description) be a skill's brink: the
/// one tap JARVIS asks about before pressing? `text` is read with ids' `_` and `/` as
/// spaces, like every consequence check.
pub fn brinkable(text: &str) -> bool {
    let spaced = procedural::semantic(text);
    js::test(BRINK, "i", &spaced)
        && !js::test(NEVER_BRINK, "i", &spaced)
        && js::test(CONSEQUENCE, "i", &spaced)
}

/// What a control's own words (its ids, description and text, space-joined) allow a
/// replay to do with it. The native replay asks this about each control it finds on
/// screen; what a skill may contain is checked by the same rules when it's saved
/// (`procedural::validate_workflow`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlWords {
    /// It may be the tap JARVIS asks about first ([`brinkable`]).
    pub brinkable: bool,
    /// It sends, pays, deletes or signs in: a repair may never land on it.
    pub consequential: bool,
    /// It's a search or address box, the only field Enter is pressed in.
    pub search_field: bool,
}

pub fn control_words(named: &str) -> ControlWords {
    ControlWords {
        brinkable: brinkable(named),
        consequential: procedural::consequential(named),
        search_field: js::test(procedural::SEARCH_FIELD, "i", named),
    }
}

/// Is `package` an app where a send can move money? Then a learned path never ends in a
/// brink and never gets a request template: payments are never learned (MASTERPLAN §2).
pub fn money_app(package: &str) -> bool {
    let p = package.to_lowercase();
    MONEY_APPS.contains(&p.as_str()) || MONEY_WORDS.iter().any(|w| p.contains(w))
}

/// The values a template asks for, in order: `{contact}` → `contact`.
pub fn template_parameters(template: &str) -> Vec<String> {
    parts(template)
        .into_iter()
        .filter_map(|p| match p {
            Part::Slot(name) => Some(name),
            Part::Word(_) => None,
        })
        .collect()
}

/// How many different runs a skill's record holds, for "I've done this 4 times".
pub fn run_count(workflow: &Value) -> usize {
    match workflow.get("successHistory") {
        Some(Value::Array(history)) => history
            .iter()
            .filter_map(|r| r.get("runId").and_then(Value::as_str))
            .collect::<HashSet<_>>()
            .len(),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(s: &str) -> Vec<String> {
        words_key(s)
    }

    fn slot(from: usize, to: usize, p: &str) -> Slot {
        Slot {
            from,
            to,
            parameter: p.into(),
        }
    }

    #[test]
    fn words_read_like_the_trace_reads_them() {
        assert_eq!(w("Message Dad: “hi!”"), vec!["message", "dad", "hi"]);
        assert_eq!(w("पापा को मैसेज"), vec!["पापा", "को", "मैसेज"]);
    }

    #[test]
    fn a_template_has_each_value_once_and_a_word_of_its_own() {
        let goal = w("message Dad saying see you at 5");
        let t = build_template(
            &goal,
            &[slot(1, 2, "contact"), slot(3, 7, "message")],
            &["contact".into(), "message".into()],
        );
        assert_eq!(t.as_deref(), Some("message {contact} saying {message}"));
        // A value the skill needs but the words don't hold: no template.
        assert!(build_template(
            &goal,
            &[slot(1, 2, "contact")],
            &["contact".into(), "message".into()]
        )
        .is_none());
        // Side by side, a request couldn't tell where one ends.
        assert!(build_template(
            &w("message dad hi"),
            &[slot(1, 2, "contact"), slot(2, 3, "message")],
            &["contact".into(), "message".into()],
        )
        .is_none());
        // Nothing but a value: nothing to recognise the request by.
        assert!(build_template(&w("dad"), &[slot(0, 1, "contact")], &["contact".into()]).is_none());
        // No values at all is fine: "turn hotspot on".
        assert_eq!(
            build_template(&w("Turn hotspot on"), &[], &[]).as_deref(),
            Some("turn hotspot on")
        );
    }

    fn entry(id: &str, t: &str) -> Entry {
        Entry {
            workflow_id: id.into(),
            template: t.into(),
        }
    }

    #[test]
    fn a_request_fills_the_template_in_its_own_spelling() {
        let entries = [entry("wf_msg", "message {contact} saying {message}")];
        let m = match_request(
            "Hey Jarvis, can you message Priya Shah saying Running late, sorry!",
            &entries,
        )
        .expect("matches");
        assert_eq!(m.workflow_id, "wf_msg");
        assert_eq!(m.parameters["contact"], json!("Priya Shah"));
        assert_eq!(m.parameters["message"], json!("Running late, sorry"));
        assert!(match_request("call Priya", &entries).is_none());
        // Two ways to read it: neither.
        assert!(match_request("message Dad saying hi saying bye", &entries).is_none());
    }

    #[test]
    fn the_more_specific_skill_wins_and_a_tie_runs_neither() {
        let entries = [
            entry("a", "turn {state} hotspot"),
            entry("b", "turn on hotspot"),
        ];
        assert_eq!(
            match_request("turn on hotspot", &entries)
                .map(|m| m.workflow_id)
                .as_deref(),
            Some("b")
        );
        let tied = [entry("a", "open {x} notes"), entry("b", "open my {y}")];
        assert!(match_request("open my notes", &tied).is_none());
    }

    fn wf(steps: Value) -> Value {
        json!({"app": {"packageName": "com.whatsapp"}, "procedure": steps})
    }

    #[test]
    fn the_same_path_ignores_step_ids_and_screens() {
        let a = wf(json!([
            {"stepId": "s0", "action": "open_app", "packageName": "com.whatsapp", "postconditions": [1]},
            {"stepId": "s1", "action": "tap", "selector": {"packageName": "com.whatsapp", "resourceId": "com.whatsapp:id/search"}, "postconditions": [2]},
        ]));
        let mut b = a.clone();
        b["procedure"][1]["stepId"] = json!("s7");
        b["procedure"][1]["postconditions"] = json!([3]);
        assert!(same_path(&a, &b));
        b["procedure"][1]["selector"]["resourceId"] = json!("com.whatsapp:id/menu");
        assert!(!same_path(&a, &b));
        let mut c = a.clone();
        c["brink"] = json!({"label": "Send", "selector": {"resourceId": "send"}});
        assert!(!same_path(&a, &c));
    }

    #[test]
    fn ready_by_replays_or_by_shadow_and_your_tap() {
        assert!(readiness(&json!({}), 3).ready);
        assert!(!readiness(&json!({}), 2).ready);
        let mut atlas = json!({});
        for m in [true, true] {
            atlas = observe(&atlas, 1, m);
        }
        assert!(!readiness(&json!({ "revision": 1, "atlas": atlas }), 0).promotable);
        atlas = observe(&atlas, 1, true);
        let r = readiness(&json!({ "revision": 1, "atlas": atlas }), 0);
        // A good shadow record only offers the skill: it runs once you turn it on.
        assert!(r.promotable && !r.ready && r.matches == 3 && r.observed == 3);
        atlas["approvedAt"] = json!(1_700_000_000_000_u64);
        let r = readiness(&json!({ "revision": 1, "atlas": atlas }), 0);
        assert!(r.ready && r.why == "shadow");
        // A miss that drops it under 80 % turns it off again, approval or not.
        let missed = observe(&atlas, 1, false);
        assert!(!readiness(&json!({ "revision": 1, "atlas": missed }), 0).ready);
        // 3 of 5 is under 80 %.
        let mut mixed = json!({});
        for m in [true, false, true, false, true] {
            mixed = observe(&mixed, 1, m);
        }
        assert!(!readiness(&json!({ "revision": 1, "atlas": mixed }), 0).promotable);
        // Only the last ten count.
        let mut long = json!({});
        for _ in 0..12 {
            long = observe(&long, 1, true);
        }
        assert_eq!(long["shadow"].as_array().map(Vec::len), Some(10));
        // Too many repairs in a row: off, even with three verified runs.
        let worn = json!({"atlas": {"healedFrom": {"revision": 2, "heals": 4}}});
        assert!(!readiness(&worn, 3).ready);
        let healed = json!({"atlas": {"healedFrom": {"revision": 2, "heals": 1}}});
        assert!(!readiness(&healed, 0).ready);
        assert!(readiness(&healed, 3).ready);
    }

    #[test]
    fn a_repair_and_a_new_revision_earn_trust_again() {
        let mut atlas = json!({});
        for _ in 0..3 {
            atlas = observe(&atlas, 1, true);
        }
        let wf = json!({"revision": 1, "atlas": atlas});
        let atlas = approve(&wf, 5.0);
        assert!(readiness(&json!({"revision": 1, "atlas": atlas}), 0).ready);
        // The same record read against another revision counts for nothing.
        assert!(!readiness(&json!({"revision": 2, "atlas": atlas}), 0).promotable);
        // A repair drops the record and the tap, and counts the repair.
        let healed = heal(&atlas, 1, 2);
        assert_eq!(healed["shadow"], json!([]));
        assert!(healed.get("approvedAt").is_none());
        assert_eq!(healed["healedFrom"], json!({"revision": 1, "heals": 1}));
        let wf2 = json!({"revision": 2, "atlas": healed});
        assert!(!readiness(&wf2, 0).ready);
        assert_eq!(heal(&healed, 2, 3)["healedFrom"]["heals"], 2);
        // An observation of a new revision starts over and drops the tap.
        let moved = observe(&atlas, 2, true);
        assert_eq!(moved["shadow"], json!([true]));
        assert!(moved.get("approvedAt").is_none());
        // A tap on a record that isn't good enough changes nothing.
        let thin = json!({"revision": 1, "atlas": {"revision": 1, "shadow": [true]}});
        assert!(approve(&thin, 5.0).get("approvedAt").is_none());
        assert!(clean_run(&healed).get("healedFrom").is_none());
    }

    #[test]
    fn a_controls_words_are_judged_together() {
        let words = |named| {
            let w = control_words(named);
            (w.brinkable, w.consequential, w.search_field)
        };
        assert_eq!(words("com.whatsapp:id/send Send"), (true, true, false));
        assert_eq!(words("com.app:id/pay Pay"), (false, true, false));
        assert_eq!(words("com.app:id/emoji Emoji"), (false, false, false));
        assert_eq!(words("com.app:id/search_box"), (false, false, true));
        // The names Kotlin reads over JNI.
        assert_eq!(
            crate::bridge::call("memory.control_words", json!(["Send"])),
            Ok(json!({"brinkable": true, "consequential": true, "searchField": false}))
        );
    }

    #[test]
    fn money_apps_never_get_a_brink() {
        for p in [
            "com.phonepe.app",
            "net.one97.paytm",
            "com.google.android.apps.nbu.paisa.user",
            "in.org.npci.upiapp",
            "com.dreamplug.androidapp",
            "com.example.mybank",
        ] {
            assert!(money_app(p), "{p}");
        }
        assert!(!money_app("com.whatsapp"));
        assert!(!money_app("org.telegram.messenger"));
    }

    #[test]
    fn send_can_be_a_brink_but_money_never_is() {
        assert!(brinkable("com.whatsapp:id/send"));
        assert!(brinkable("Send"));
        assert!(brinkable("Share"));
        assert!(!brinkable("Pay"));
        assert!(!brinkable("Send money"));
        assert!(!brinkable("Place order"));
        assert!(!brinkable("Delete"));
        assert!(!brinkable("com.app:id/send_payment"));
        assert!(!brinkable("Search"));
        assert!(!brinkable("Submit"));
        assert!(!brinkable("Upload"));
    }

    #[test]
    fn template_parameters_in_order() {
        assert_eq!(
            template_parameters("message {contact} saying {message}"),
            vec!["contact".to_owned(), "message".to_owned()]
        );
    }
}
