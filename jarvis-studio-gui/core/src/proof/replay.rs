//! Build a new Fixture. Detection is only for the removal counts: even a name
//! we never saw, or a secret in a JSON key, has no path into the output.

use crate::js;
use crate::tools::activity::{activity_tool_name, tool_activity, InputProbe};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

type Object = Map<String, Value>;

fn field<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or(&Value::Null)
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

#[derive(Default, Serialize)]
struct Removed {
    names: usize,
    numbers: usize,
    links: usize,
    words: usize,
}

impl Removed {
    // Count affected fields, never the length or digits of a secret.
    fn text(&mut self, text: &str, names: &[String]) {
        if text.is_empty() {
            return;
        }
        let lower = text.to_lowercase();
        self.names += usize::from(names.iter().any(|name| lower.contains(name)));
        self.numbers += usize::from(text.chars().any(char::is_numeric));
        self.links += usize::from(js::test(r"@|://|www\.|\w\.[a-z]{2,}\b", "i", text));
        self.words += 1;
    }
}

#[derive(Default)]
struct Scrub {
    names: Vec<String>,
    people: BTreeMap<String, char>,
    removed: Removed,
    attachment: Option<&'static str>,
    invalid: bool,
}

// Only fixed action codes survive, even in the expected spec.
const ACTIONS: &str = "flashlight_on flashlight_off dnd_on dnd_off mute volume_up volume_down
    brightness media_play media_pause play pause resume cast status look open_app add remove run
    list alarm timer send_to_pc get_from_pc ringer_normal ringer_vibrate ringer_silent
    media_play_pause media_next media_previous auto_rotate_on auto_rotate_off lock_screen
    toggle next previous set_volume power_on power_off key task stop";

impl Scrub {
    fn private(&mut self, v: &Value) {
        match v {
            Value::String(s) => self.removed.text(s, &self.names),
            Value::Number(_) => self.removed.numbers += 1,
            Value::Object(_) | Value::Array(_) => self.removed.words += 1,
            _ => {}
        }
    }

    fn person(&mut self, name: &str) -> String {
        let lower = js::trim(name).to_lowercase();
        let key = lower
            .strip_suffix("'s")
            .or_else(|| lower.strip_suffix("’s"))
            .unwrap_or(&lower);
        if let Some(letter) = self.people.get(key) {
            return format!("Person {letter}");
        }
        let Some(letter) = ('A'..='Z').nth(self.people.len()) else {
            self.invalid = true;
            return "Person".into();
        };
        self.people.insert(key.into(), letter);
        format!("Person {letter}")
    }

    fn fields(&mut self, input: &Value) -> Object {
        let mut out = Object::new();
        for (k, v) in input.as_object().into_iter().flatten() {
            let s = v.as_str().unwrap_or_default();
            let value = match k.as_str() {
                "type" => continue,
                "pick_photos" | "pickPhotos" | "stay_in_app" | "stayInApp" | "video" | "done"
                    if v.is_boolean() =>
                {
                    v.clone()
                }
                "app"
                    if matches!(
                        s,
                        "whatsapp" | "sms" | "phone" | "telegram" | "spotify" | "youtube_music"
                    ) =>
                {
                    json!(s)
                }
                "consequence" if matches!(s, "look" | "change" | "external" | "critical") => {
                    json!(s)
                }
                "kind" if matches!(s, "browser" | "computer") => json!(s),
                "action" | "do" if ACTIONS.split_ascii_whitespace().any(|code| code == s) => {
                    json!(s)
                }
                "to" | "from" if !s.is_empty() => {
                    self.private(v);
                    json!(self.person(s))
                }
                "level" | "value" | "seconds" | "minute" | "hour" | "in_seconds"
                    if v.is_number() =>
                {
                    self.private(v);
                    json!(1)
                }
                "text" | "goal" | "query" | "prompt" | "target" | "file" | "name" | "path"
                | "destination" | "url" | "time" | "app" | "message" | "body" | "title"
                    if v.is_string() =>
                {
                    self.private(v);
                    json!(if s.is_empty() {
                        ""
                    } else {
                        match k.as_str() {
                            "file" | "path" => "sample.txt",
                            "url" => "https://example.invalid/",
                            "destination" => "Example Street",
                            "time" => "12:00",
                            "app" => "app",
                            _ => "Sample text",
                        }
                    })
                }
                _ => {
                    self.private(v);
                    continue;
                }
            };
            out.insert(k.clone(), value);
        }
        out
    }
}

fn request<'a>(user: &str, title: &'a str, attachment: Option<&'static str>) -> &'a str {
    let s = js::trim(user);
    // A request for a file answered with a text call is itself a replayable bug.
    if js::test(r"^(?:please\s+)?(?:send|share|forward)\b", "i", s) {
        if js::test(
            r"^(?:please\s+)?send (?:this|that) to (?:the |my )?tv[.!]?$",
            "i",
            s,
        ) {
            "Send this to the TV"
        } else if js::test(
            r"^(?:please\s+)?\w+\s+(?:(?:my|that|the|a|this)\s+)?(?:photos?|videos?)\b",
            "i",
            s,
        ) {
            "Send the photos to Person A"
        } else if js::test(
            r"^(?:please\s+)?\w+\s+(?:(?:my|that|the|a|this)\s+)?(?:page|file|document)\b",
            "i",
            s,
        ) {
            "Send the file to Person A"
        } else {
            attachment.unwrap_or("Send a message to Person A")
        }
    } else if js::test(
        r"^(?:please\s+)?(?:message|text|tell|reply|whatsapp)\b",
        "i",
        s,
    ) {
        "Send a message to Person A"
    } else if js::test(r"^(?:please\s+)?call\b", "i", s) {
        "Call Person A"
    } else if js::test(r"^(?:resume|pause)$", "i", s) {
        if s.eq_ignore_ascii_case("resume") {
            "Resume"
        } else {
            "Pause"
        }
    } else {
        title
    }
}

fn flags(input: &Value, keys: &[&str]) -> Object {
    keys.iter()
        .filter_map(|k| Some(((*k).into(), json!(input.get(*k)?.as_bool()?))))
        .collect()
}

fn result(v: &Value) -> Option<Object> {
    let ok = v.get("ok")?.as_bool()?;
    let mut out = Object::new();
    out.insert("ok".into(), json!(ok));
    out.insert(
        "summary".into(),
        json!(if ok { "Done." } else { "Failed." }),
    );
    let data = flags(field(v, "data"), &["acted", "sent"]);
    if !data.is_empty() {
        out.insert("data".into(), Value::Object(data));
    }
    if let Some(status @ ("verified" | "unverified")) =
        v.pointer("/verification/status").and_then(Value::as_str)
    {
        out.insert(
            "verification".into(),
            json!({"status":status, "method":"replay"}),
        );
    }
    if field(v, "error") == "incomplete" {
        out.insert("error".into(), json!("incomplete"));
    }
    Some(out)
}

pub fn scrub_case(turn: Value, names: Vec<String>) -> Value {
    let mut scrub = Scrub {
        names: names
            .iter()
            .map(|s| js::trim(s).to_lowercase())
            .filter(|s| !s.is_empty())
            .collect(),
        ..Scrub::default()
    };
    let context = flags(
        field(&turn, "context"),
        &["pcPaired", "pcOnline", "tvPaired", "webSearch"],
    );
    let mut model = Vec::new();
    let mut title = String::new();
    let mut actions = 0;
    for step in list(field(&turn, "model")) {
        let mut calls = Vec::new();
        for call in list(field(step, "toolCalls")) {
            let tool = tool_activity(field(call, "name"), &InputProbe::default());
            let name = if field(call, "name") == "reply" {
                "reply"
            } else if tool.tool == "unknown_tool" {
                scrub.invalid = true;
                continue;
            } else {
                if tool.tool != "load_tools" {
                    if title.is_empty() {
                        title = tool.title;
                    }
                    actions += 1;
                }
                &tool.tool
            };
            let input = field(call, "args");
            let args = scrub.fields(input);
            if name == "send_message" {
                if field(input, "pick_photos") == true {
                    scrub.attachment = Some("Send the photos to Person A");
                } else if field(input, "file").as_str().is_some_and(|s| !s.is_empty()) {
                    scrub.attachment = Some("Send the file to Person A");
                }
            }
            if !input.is_null()
                && !input
                    .as_object()
                    .is_some_and(|a| a.is_empty() || !args.is_empty())
            {
                scrub.invalid = true;
            }
            calls.push(json!({"name":name, "args":args}));
        }
        let mut reply = Object::new();
        scrub.private(field(step, "text"));
        if let Some(text) = field(step, "text").as_str().filter(|s| !s.is_empty()) {
            reply.insert(
                "text".into(),
                json!(if js::test(r"^(?:done|ok)[.!]?$", "i", js::trim(text)) {
                    "Done."
                } else {
                    "Sample reply."
                }),
            );
        } else if calls.is_empty() {
            scrub.invalid = true;
        }
        reply.insert("toolCalls".into(), Value::Array(calls));
        model.push(reply);
    }
    let mut history = Vec::new();
    for m in list(field(&turn, "history")) {
        scrub.private(field(m, "content"));
        match field(m, "role").as_str() {
            Some("user") => history.push(json!({"role":"user", "content":"Earlier request."})),
            Some("assistant") => {
                history.push(json!({"role":"assistant", "content":"Earlier reply."}))
            }
            _ => {}
        }
    }
    let mut results = Vec::new();
    for r in list(field(&turn, "results")) {
        scrub.private(field(r, "summary"));
        if let Some(safe) = result(r) {
            results.push(safe);
        } else {
            scrub.invalid = true;
        }
    }
    let mut specs = Vec::new();
    let expect = field(&turn, "expect");
    let expected = field(expect, "specs");
    for spec in list(expected) {
        let ty = field(spec, "type").as_str().unwrap_or_default();
        let name = activity_tool_name(ty, "");
        if tool_activity(&json!(name), &InputProbe::default()).tool == "unknown_tool" {
            scrub.invalid = true;
            continue;
        }
        let mut safe = scrub.fields(spec);
        safe.insert("type".into(), json!(ty));
        specs.push(safe);
    }
    let stated = field(expect, "dispatched");
    let dispatched = if stated.is_null() {
        if expected.is_array() {
            specs.len()
        } else {
            results.len()
        }
    } else if let Some(count) = stated
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| *n <= actions)
    {
        count
    } else {
        scrub.invalid = true;
        0
    };
    let user = field(&turn, "user").as_str().unwrap_or_default();
    scrub.private(field(&turn, "user"));
    let why = if js::trim(user).is_empty() || actions == 0 {
        "There is no request and action to replay."
    } else if scrub.invalid
        || specs.len() > dispatched
        || dispatched > actions
        || results.len() > dispatched
    {
        "Too much of the action was private to replay it."
    } else if results.is_empty() && !expected.is_array() && stated.is_null() {
        "There is no result to check."
    } else {
        ""
    };
    let case = json!({
        "name":"Saved task", "source":"Private replay", "context":context,
        "user":request(user, &title, scrub.attachment), "history":history, "model":model, "results":results,
        "expect":{"specs":specs, "dispatched":dispatched}
    });
    json!({"case":case, "removed":scrub.removed, "ok":why.is_empty(), "why":why})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_words_never_cross_the_bridge_even_in_unexpected_places() {
        for secret in [
            "PriYA’s meeting in Hyderabad",
            "ПРИЯ",
            "张伟",
            "समीरा की फ़ाइल",
            "+९१ (9) 8\u{2009}7-6 54.32 10",
            "secret@example.net",
            "https://secret.test/x?key=abcdef",
            "384 Willow Crescent",
            "£8,940.70",
            "OTP 994123",
            "sk-PrivateKeyTest",
            "“résumé 2026.pdf”",
            "tell him 'meet me at noon'",
            "notInTheNameList",
        ] {
            let turn = json!({
                "name":secret, "source":secret, "context":{"pcPaired":true, "webSearch":secret},
                "user":format!("send {secret} to PRIYA"), "live":{"firstTool":secret},
                "history":[{"role":"user","content":secret,"images":[secret],"toolCalls":[{"name":secret}]}],
                "model":[{"text":secret,"toolCalls":[{"name":"send_message","id":secret,"args":{
                    "to":"pRiYa's","text":secret, "file":secret, "app":secret,
                    "action":secret,"goal":secret,"nested":[secret],(secret):secret
                }}]}],
                "results":[{"ok":false,"summary":secret,"error":secret,"data":{"acted":true,"findings":[secret]},"note":secret}],
                "expect":{"specs":[{"type":"message","to":"PRIYA","text":secret,"file":secret}],
                    "reply":secret,"offered":[secret]}
            });
            let out = crate::call("proof.scrub_case", json!([turn, ["Priya"]])).unwrap();
            assert_eq!(out["ok"], true);
            let case = &out["case"];
            assert_eq!(case["context"], json!({"pcPaired":true}));
            assert_eq!(case["model"][0]["toolCalls"][0]["args"]["to"], "Person A");
            assert_eq!(case["expect"]["specs"][0]["to"], "Person A");
            assert_eq!(case["results"][0]["data"], json!({"acted":true}));
            assert!(!out.to_string().contains(secret));
            assert!(!out.to_string().to_lowercase().contains("priya"));
            assert!(out["removed"]["names"].as_u64().unwrap() > 0);
        }
    }

    #[test]
    fn replaces_numbers_and_links_and_keeps_distinct_people() {
        let out = scrub_case(
            json!({
                "user":"send 9 1 2 3 to Arun and Ola https://private.test",
                "model":[{"toolCalls":[
                    {"name":"send_message","args":{"to":"Arun","text":"999 000","amount":u64::MAX}},
                    {"name":"send_message","args":{"to":"Ola","pick_photos":true}}
                ]}],
                "expect":{"specs":[{"type":"message","to":"arun"},{"type":"message","to":"OLA","pickPhotos":true}]}
            }),
            vec![],
        );
        assert_eq!(out["ok"], true);
        assert_eq!(
            out["case"]["expect"]["specs"][1],
            json!({"type":"message","to":"Person B","pickPhotos":true})
        );
        assert_eq!(out["removed"]["links"], 1);
        assert!(out["removed"]["numbers"].as_u64().unwrap() >= 2);
        assert!(!out.to_string().contains("999"));
        assert!(!out.to_string().contains(&u64::MAX.to_string()));
    }

    #[test]
    fn nothing_replayable_or_untrusted_identifiers() {
        for turn in [
            json!({}),
            json!({"user":"secret","model":[{"text":"secret"}]}),
            json!({"user":"secret","model":[{"toolCalls":[{"name":"secret"}]}],"results":[{"ok":false}]}),
            json!({"user":"secret","model":[{"toolCalls":[{"name":"send_message"}]}],"expect":{"specs":[{"type":"secret"}]}}),
            json!({"user":"secret","model":[{"toolCalls":[{"name":"reply","args":{"text":"secret"}}]}],"expect":{"specs":[]}}),
        ] {
            let out = scrub_case(turn, vec![]);
            assert_eq!(out["ok"], false);
            assert_ne!(out["why"], "");
            assert!(!out.to_string().contains("secret"));
        }
    }

    #[test]
    fn a_cast_and_a_photo_send_do_not_turn_into_text_messages() {
        for (user, name, args, want) in [
            (
                "send this to the tv",
                "tv_control",
                json!({"action":"cast"}),
                "Send this to the TV",
            ),
            (
                "send my holiday photos to Mum",
                "send_message",
                json!({"to":"Mum","pick_photos":true}),
                "Send the photos to Person A",
            ),
            (
                "send that page to Mum",
                "send_message",
                json!({"to":"Mum","text":"Private"}),
                "Send the file to Person A",
            ),
        ] {
            let reply = scrub_case(
                json!({"user":user,"model":[{"toolCalls":[{"name":name,"args":args}]}],"results":[{"ok":false}]}),
                vec![],
            );
            assert_eq!(reply["case"]["user"], want);
        }
    }

    #[test]
    fn recorded_turns_keep_the_dispatch_shape() {
        let fixtures: Vec<Value> =
            serde_json::from_str(include_str!("../../../src/brain/replay/fixtures.json")).unwrap();
        for turn in fixtures {
            let out = scrub_case(turn.clone(), vec!["Papa".into()]);
            let case = &out["case"];
            // A turn that is only words has nothing to replay.
            if out["ok"] == false {
                assert!(
                    list(&turn["expect"]["specs"]).is_empty(),
                    "{}",
                    turn["name"]
                );
                continue;
            }
            for k in ["model", "results", "history"] {
                assert_eq!(
                    list(&case[k]).len(),
                    list(&turn[k])
                        .iter()
                        .filter(|row| row["role"] != "tool")
                        .count()
                );
            }
            assert_eq!(
                list(&case["expect"]["specs"]).len(),
                list(&turn["expect"]["specs"]).len()
            );
            for private in ["Papa", "MrBeast", "192.168.1.50", "calc01", "Arcane"] {
                assert!(!out.to_string().contains(private));
            }
        }
    }
}
