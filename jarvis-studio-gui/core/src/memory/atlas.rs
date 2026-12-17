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

use super::CONSEQUENCE;
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

/// Words a brink tap may carry: the step sends what the skill prepared.
const BRINK: &str = r"\b(send|share|post|publish|upload|submit|reply)\b";
/// Words a brink tap may never carry, even beside Send: money, deleting, accounts,
/// installing, calls. A tap like that stays the user's, every time.
const NEVER_BRINK: &str = r"\b(pay|payment|money|cash|upi|amount|donate|tip|purchase|buy|checkout|order|transfer|wire|bank|crypto|wallet|delete|trash|erase|remove|install|uninstall|password|passcode|pin|otp|one time|verification code|credential|log in|login|sign in|security|administrator|root|permission|call)\b";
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

/// `atlas` with one more shadow observation (did the slow run take this skill's path?),
/// keeping the latest [`SHADOW_WINDOW`].
pub fn observe(atlas: &Value, matched: bool) -> Value {
    let mut out = match atlas {
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    };
    let mut record = shadow(&json!({ "atlas": atlas }));
    record.push(matched);
    let skip = record.len().saturating_sub(SHADOW_WINDOW);
    out.insert(
        "shadow".into(),
        json!(record.into_iter().skip(skip).collect::<Vec<_>>()),
    );
    Value::Object(out)
}

/// May a tap on a control named `text` (its id or description) be a skill's brink: the
/// one tap JARVIS asks about before pressing? `text` is read with ids' `_` and `/` as
/// spaces, like every consequence check.
pub fn brinkable(text: &str) -> bool {
    let spaced = js::re(r"[_./:\-]+", "g").replace_all(text, " ");
    js::test(BRINK, "i", &spaced)
        && !js::test(NEVER_BRINK, "i", &spaced)
        && js::test(CONSEQUENCE, "i", &spaced)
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
            atlas = observe(&atlas, m);
        }
        assert!(!readiness(&json!({ "atlas": atlas }), 0).promotable);
        atlas = observe(&atlas, true);
        let r = readiness(&json!({ "atlas": atlas }), 0);
        // A good shadow record only offers the skill: it runs once you turn it on.
        assert!(r.promotable && !r.ready && r.matches == 3 && r.observed == 3);
        atlas["approvedAt"] = json!(1_700_000_000_000_u64);
        let r = readiness(&json!({ "atlas": atlas }), 0);
        assert!(r.ready && r.why == "shadow");
        // A miss that drops it under 80 % turns it off again, approval or not.
        let missed = observe(&atlas, false);
        assert!(!readiness(&json!({ "atlas": missed }), 0).ready);
        // 3 of 5 is under 80 %.
        let mut mixed = json!({});
        for m in [true, false, true, false, true] {
            mixed = observe(&mixed, m);
        }
        assert!(!readiness(&json!({ "atlas": mixed }), 0).promotable);
        // Only the last ten count.
        let mut long = json!({});
        for _ in 0..12 {
            long = observe(&long, true);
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
    }

    #[test]
    fn template_parameters_in_order() {
        assert_eq!(
            template_parameters("message {contact} saying {message}"),
            vec!["contact".to_owned(), "message".to_owned()]
        );
    }
}
