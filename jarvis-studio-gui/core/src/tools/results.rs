//! Port of `agentResult` (`src/brain/results.ts`): the validated, provider-neutral
//! handover for one tool result. Version 1 matches Windows `agent_results.py`. Never
//! forward arbitrary tool data.
//!
//! `resultId` (randomness) and `modelToolResult` (a re-ordering of the same fields)
//! stay in TypeScript; the facade passes two fresh ids in.

use super::jsval::js_string;
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The slice of `ToolResult.data` this projection reads (everything else is ignored,
/// so nothing arbitrary can reach the handover). Fields the TS left `undefined` are
/// simply absent.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DataFacts {
    /// `data.verificationReceipt`, only when it is a string.
    pub verification_receipt: Option<String>,
    /// `data.proof.passed === true`.
    pub proof_passed: bool,
    /// `data.proof.evidence_ids`, as received.
    pub proof_evidence_ids: Value,
    /// `data.acted === true`.
    pub acted: bool,
    pub sent: Option<bool>,
    pub artifacts: Value,
    pub findings: Value,
    pub sources: Value,
    pub content: Value,
    pub text: Value,
    pub answer: Value,
    pub completed: Value,
    pub remaining: Value,
}

/// One expected key of a readback check, prepared where `JSON.stringify` lives:
/// `expected`/`observed` are the stringified values, compared as text exactly like the
/// TS does (so key order inside nested values counts).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pair {
    /// `value !== undefined`.
    pub defined: bool,
    /// `Object.hasOwn(check.observed, key)`.
    pub observed_has_key: bool,
    pub expected: Option<String>,
    pub observed: Option<String>,
}

/// `ToolResult.verification`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    /// `check.status === "verified"`.
    pub verified: bool,
    /// `check.status === "unverified"`.
    pub unverified: bool,
    /// `check.method`, only when it is a string.
    pub method: Option<String>,
    /// `String(check.method)`.
    pub method_text: String,
    /// `check.expected` is non-empty and `check.observed` is set.
    pub has_expectation: bool,
    pub pairs: Vec<Pair>,
    /// `String(JSON.stringify(check.observed))`.
    pub observed_json: String,
}

/// Everything `agentResult` reads, pre-flattened by the facade.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultFacts {
    pub ok: bool,
    /// Absent only for a malformed tool result; passed through as absent.
    #[serde(default)]
    pub summary: Option<String>,
    pub error: Option<String>,
    /// `Boolean(r.needsApproval)`.
    pub needs_approval: bool,
    pub data: DataFacts,
    pub verification: Option<Check>,
    pub task: String,
    pub tool: String,
    /// Fresh ids from `resultId()`: the result's own, and the evidence's fallback.
    pub result_id: String,
    pub evidence_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ResultStatus {
    Succeeded,
    Partial,
    Failed,
    Blocked,
    Unverified,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Evidence {
    pub id: String,
    pub kind: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Artifact {
    pub uri: String,
    pub kind: String,
}

#[derive(Debug, Serialize)]
pub struct AgentResult {
    pub version: u8,
    pub result_id: String,
    pub status: ResultStatus,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub findings: Vec<String>,
    pub artifacts: Vec<Artifact>,
    pub completed: Vec<String>,
    pub remaining: Vec<String>,
    pub evidence: Vec<Evidence>,
}

/// The non-blank strings of an array (`strings()` in the TS).
fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::Array(items) => items
            .iter()
            .filter_map(|s| s.as_str())
            .filter(|s| !js::trim(s).is_empty())
            .map(str::to_owned)
            .collect(),
        _ => Vec::new(),
    }
}

/// `object(v)[key]`: the property of an object, `Null` for anything else.
fn field<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or(&Value::Null)
}

/// `String(v ?? fallback)`.
fn text_or(v: &Value, fallback: &str) -> String {
    if v.is_null() {
        fallback.to_owned()
    } else {
        js_string(v)
    }
}

/// Does the readback (if any) prove what was expected?
fn readback_matches(check: Option<&Check>) -> bool {
    let Some(check) = check else { return true };
    check.verified
        && check
            .method
            .as_deref()
            .is_some_and(|m| !js::trim(m).is_empty())
        && check.has_expectation
        && check
            .pairs
            .iter()
            .all(|p| p.defined && p.observed_has_key && p.expected == p.observed)
}

fn classify(f: &ResultFacts, verified: bool) -> ResultStatus {
    if f.ok {
        return if verified && !(f.tool == "send_message" && f.data.sent == Some(false)) {
            ResultStatus::Succeeded
        } else {
            ResultStatus::Unverified
        };
    }
    let error = f.error.as_deref().unwrap_or("");
    if f.verification.as_ref().is_some_and(|c| c.unverified) {
        ResultStatus::Unverified
    } else if f.needs_approval
        || error == "question_parked"
        || js::test("approval|blocked", "", error)
    {
        ResultStatus::Blocked
    } else if f.data.acted
        || js::test(
            "unverified|operator_lost|verification|plugin_error|native_outcome_unknown",
            "",
            error,
        )
    {
        ResultStatus::Unverified
    } else {
        ResultStatus::Failed
    }
}

/// What a finished tool or phone task goes into the scorecard as (`proof.Outcome`).
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Outcome {
    pub status: &'static str,
    /// Whose fault a failure was; "" for anything that didn't fail, or when nothing says.
    pub cause: String,
    /// The error as a code, or "": a raw message never goes in.
    pub code: String,
}

/// Read off the receipt's `status` and the result's error code, never off its words. `cause`
/// is the phone operator's own verdict (`EndedBy.cause`), when one ran. `None`: it hasn't
/// finished, it is waiting for the user on a notification.
pub fn outcome(status: &str, error: &str, cause: Option<&str>) -> Option<Outcome> {
    let is = |pattern: &str| js::test(pattern, "i", error);
    if is("^(approval|question)_parked$") {
        return None;
    }
    let status = if status == "blocked"
        || is("^(permission_required|capability_unavailable|accessibility_disabled|no_key|cancelled|declined|already_declined|question_unanswered|needs_confirmation|device_locked)$")
    {
        "blocked"
    } else if error == "incomplete" {
        // The operator gave up and says so. That it had tapped something first makes its
        // receipt "unverified", which is about repeating it, not about whether it worked.
        "failed"
    } else {
        match status {
            "succeeded" => "verified",
            "failed" => "failed",
            _ => "unconfirmed",
        }
    };
    let cause = match cause {
        _ if status != "failed" => "",
        Some(known @ ("model" | "network" | "screen" | "tool" | "")) => known,
        // The call itself was wrong: names and values are the model's to get right.
        _ if is("^(invalid_tool_call|invalid_args|bad_arguments|bad_plan)$") => "model",
        _ if is(
            "offline|timed? ?out|unreachable|link_lost|rate_limited|client_stalled|network",
        ) =>
        {
            "network"
        }
        _ => "tool",
    };
    Some(Outcome {
        status,
        cause: cause.to_owned(),
        code: if js::test("^[a-z][a-z0-9_]{0,39}$", "", error) {
            error.to_owned()
        } else {
            String::new()
        },
    })
}

/// Findings: the declared ones, one line per source, then any readable content.
fn findings(data: &DataFacts) -> Vec<String> {
    let mut out = strings(&data.findings);
    if let Value::Array(sources) = &data.sources {
        for source in sources {
            if let Some(uri) = field(source, "uri").as_str() {
                let title = text_or(field(source, "title"), "");
                out.push(js::trim(&format!("{title} {uri}")).to_owned());
            }
        }
    }
    // File/web readers return their actual content here. Keep it, not just "Read file".
    for value in [&data.content, &data.text, &data.answer] {
        if let Some(s) = value.as_str().filter(|s| !s.is_empty()) {
            out.push(s.to_owned());
        }
    }
    out
}

fn artifacts(data: &DataFacts) -> Vec<Artifact> {
    let Value::Array(items) = &data.artifacts else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let uri = field(item, "uri").as_str()?;
            Some(Artifact {
                uri: uri.to_owned(),
                kind: text_or(field(item, "kind"), "file"),
            })
        })
        .collect()
}

/// Build the handover for one tool result.
pub fn agent_result(f: ResultFacts) -> AgentResult {
    let delegated = matches!(f.tool.as_str(), "phone_task" | "pc_task" | "pc_screenshot");
    let receipt = f.data.verification_receipt.as_deref().filter(|r| {
        js::test(
            r"^aura\.verify\.v1:(model|deterministic):[a-f0-9]{64}$",
            "",
            r,
        )
    });
    let proof_ids = strings(&f.data.proof_evidence_ids);
    let remote_receipt = f.data.proof_passed && !proof_ids.is_empty();
    let verified = (!delegated || receipt.is_some() || remote_receipt)
        && readback_matches(f.verification.as_ref());
    let status = classify(&f, verified);

    let evidence = if f.ok && verified {
        let id = match receipt {
            Some(r) => r.to_owned(),
            None => proof_ids.first().cloned().unwrap_or(f.evidence_id.clone()),
        };
        let detail = match &f.verification {
            Some(c) => Some(format!("{}: {}", c.method_text, c.observed_json)),
            None => f.summary.clone(),
        };
        vec![Evidence {
            id,
            kind: if delegated {
                "completion_check"
            } else {
                "tool_result"
            }
            .into(),
            source: f.tool.clone(),
            detail,
        }]
    } else {
        Vec::new()
    };

    let summary = if f.ok && !verified {
        if f.verification.as_ref().is_some_and(|c| c.unverified) {
            f.summary.clone()
        } else {
            Some("Completion could not be verified. Check before retrying.".into())
        }
    } else {
        f.summary.clone()
    };
    let succeeded = status == ResultStatus::Succeeded;
    let completed = strings(&f.data.completed);
    let remaining = strings(&f.data.remaining);
    AgentResult {
        version: 1,
        result_id: f.result_id.clone(),
        status,
        ok: succeeded,
        summary,
        findings: findings(&f.data),
        artifacts: artifacts(&f.data),
        evidence,
        completed: if !completed.is_empty() {
            completed
        } else if succeeded && !f.task.is_empty() {
            vec![f.task.clone()]
        } else {
            Vec::new()
        },
        remaining: if !remaining.is_empty() {
            remaining
        } else if !succeeded && !f.task.is_empty() {
            vec![f.task.clone()]
        } else {
            Vec::new()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn facts(value: Value) -> ResultFacts {
        let mut base = json!({
            "ok": true, "summary": "Done", "needsApproval": false, "data": {},
            "task": "", "tool": "get_time", "resultId": "r1", "evidenceId": "e1"
        });
        if let (Some(b), Value::Object(extra)) = (base.as_object_mut(), value) {
            b.extend(extra);
        }
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn an_outcome_comes_from_the_receipt_and_the_code() {
        let told = |status: &str, error: &str, cause: Option<&str>| {
            outcome(status, error, cause).map(|o| (o.status, o.cause))
        };
        let row = |status: &'static str, cause: &str| Some((status, cause.to_owned()));
        assert_eq!(told("succeeded", "", None), row("verified", ""));
        assert_eq!(told("unverified", "", None), row("unconfirmed", ""));
        assert_eq!(told("partial", "", None), row("unconfirmed", ""));
        assert_eq!(told("failed", "no_match", None), row("failed", "tool"));
        // Waiting on a notification isn't an end.
        assert_eq!(told("blocked", "approval_parked", None), None);
        assert_eq!(told("failed", "question_parked", None), None);
    }

    #[test]
    fn the_model_is_blamed_only_for_its_own_mistakes() {
        let cause = |status: &str, error: &str, cause: Option<&str>| {
            let o = outcome(status, error, cause).unwrap();
            (o.status, o.cause)
        };
        for error in ["invalid_tool_call", "bad_arguments", "bad_plan"] {
            assert_eq!(cause("failed", error, None), ("failed", "model".into()));
        }
        for error in [
            "offline",
            "timeout",
            "tv_unreachable",
            "rate_limited",
            "timed out after 12s",
        ] {
            assert_eq!(cause("failed", error, None), ("failed", "network".into()));
        }
        // A no, a missing permission or key, and a stopped task, whatever ran before it.
        for (status, error) in [
            ("blocked", "approval_denied"),
            ("failed", "permission_required"),
            ("failed", "accessibility_disabled"),
            ("failed", "no_key"),
            ("unverified", "cancelled"),
        ] {
            assert_eq!(cause(status, error, Some("model")), ("blocked", "".into()));
        }
        // A phone task that gave up failed, though it had acted; the operator says why.
        let gave_up = |why| cause("unverified", "incomplete", Some(why));
        assert_eq!(gave_up("model"), ("failed", "model".into()));
        assert_eq!(gave_up("screen"), ("failed", "screen".into()));
        assert_eq!(gave_up(""), ("failed", "".into()));
        assert_eq!(gave_up("the user"), ("failed", "tool".into()));
        assert_eq!(
            cause("unverified", "unverified", Some("model")),
            ("unconfirmed", "".into())
        );
    }

    #[test]
    fn only_a_code_is_kept_of_an_error() {
        let code = |error: &str| outcome("failed", error, None).unwrap().code;
        assert_eq!(code("no_match"), "no_match");
        assert_eq!(code("HTTP 500 for Papa"), "");
    }

    #[test]
    fn attachment_is_not_a_delivery_receipt() {
        let r = agent_result(facts(json!({
            "tool": "send_message", "task": "Send file", "summary": "Attached. Tap Send.",
            "data": {"attached":"a.html","sent":false}
        })));
        assert_eq!(r.status, ResultStatus::Unverified);
        assert!(!r.ok);
        assert!(r.completed.is_empty());
        assert_eq!(r.summary.as_deref(), Some("Attached. Tap Send."));
    }

    #[test]
    fn a_plain_success_is_evidenced_by_its_summary() {
        let r = agent_result(facts(json!({"task": "tell time"})));
        assert_eq!(r.status, ResultStatus::Succeeded);
        assert!(r.ok);
        assert_eq!(r.completed, vec!["tell time"]);
        assert!(r.remaining.is_empty());
        assert_eq!(
            r.evidence,
            vec![Evidence {
                id: "e1".into(),
                kind: "tool_result".into(),
                source: "get_time".into(),
                detail: Some("Done".into())
            }]
        );
        assert_eq!(r.result_id, "r1");
    }

    #[test]
    fn delegated_success_needs_a_receipt() {
        let none = agent_result(facts(json!({"tool": "phone_task", "task": "t"})));
        assert_eq!(none.status, ResultStatus::Unverified);
        assert!(!none.ok);
        assert_eq!(
            none.summary.as_deref(),
            Some("Completion could not be verified. Check before retrying.")
        );
        assert_eq!(none.remaining, vec!["t"]);
        assert!(none.evidence.is_empty());

        let receipt = format!("aura.verify.v1:model:{}", "a".repeat(64));
        let native = agent_result(facts(json!({
            "tool": "phone_task",
            "data": {"verificationReceipt": receipt}
        })));
        assert_eq!(native.status, ResultStatus::Succeeded);
        assert_eq!(
            native.evidence.first().map(|e| e.id.as_str()),
            Some(receipt.as_str())
        );
        assert_eq!(
            native.evidence.first().map(|e| e.kind.as_str()),
            Some("completion_check")
        );

        let remote = agent_result(facts(json!({
            "tool": "pc_task",
            "data": {"proofPassed": true, "proofEvidenceIds": ["", "ev-1"]}
        })));
        assert_eq!(remote.status, ResultStatus::Succeeded);
        assert_eq!(remote.evidence.first().map(|e| e.id.as_str()), Some("ev-1"));
    }

    #[test]
    fn parked_contact_question_is_blocked_until_answered() {
        let r = agent_result(facts(json!({"ok":false,"error":"question_parked"})));
        assert_eq!(r.status, ResultStatus::Blocked);
        assert!(!r.ok);
    }

    #[test]
    fn failures_are_sorted_into_blocked_unverified_and_failed() {
        let status = |v: Value| agent_result(facts(json!({"ok": false})).with(v)).status;
        assert_eq!(
            status(json!({"error": "approval_denied"})),
            ResultStatus::Blocked
        );
        assert_eq!(
            status(json!({"needsApproval": true})),
            ResultStatus::Blocked
        );
        assert_eq!(
            status(json!({"error": "operator_lost"})),
            ResultStatus::Unverified
        );
        assert_eq!(
            status(json!({"data": {"acted": true}})),
            ResultStatus::Unverified
        );
        assert_eq!(status(json!({"error": "boom"})), ResultStatus::Failed);
    }

    impl ResultFacts {
        fn with(mut self, v: Value) -> Self {
            let Value::Object(m) = v else { return self };
            if let Some(Value::String(e)) = m.get("error") {
                self.error = Some(e.clone());
            }
            if let Some(Value::Bool(b)) = m.get("needsApproval") {
                self.needs_approval = *b;
            }
            if let Some(d) = m.get("data") {
                self.data = serde_json::from_value(d.clone()).unwrap();
            }
            self
        }
    }

    #[test]
    fn readback_must_match_every_expected_key() {
        let check = |observed: &str| {
            json!({"verification": {
                "verified": true, "unverified": false, "method": "volume_readback",
                "methodText": "volume_readback", "hasExpectation": true,
                "pairs": [{"defined": true, "observedHasKey": true,
                           "expected": "40", "observed": observed}],
                "observedJson": "{\"level\":40}"
            }})
        };
        let good = agent_result(facts(check("40")));
        assert_eq!(good.status, ResultStatus::Succeeded);
        assert_eq!(
            good.evidence.first().and_then(|e| e.detail.as_deref()),
            Some("volume_readback: {\"level\":40}")
        );
        let bad = agent_result(facts(check("41")));
        assert_eq!(bad.status, ResultStatus::Unverified);
    }

    #[test]
    fn findings_collect_content_and_sources_and_artifacts() {
        let r = agent_result(facts(json!({"data": {
            "findings": ["a", " "],
            "sources": [{"title": "T", "uri": "https://x"}, {"uri": "https://y"}, {"title": "no uri"}],
            "content": "body", "text": "", "answer": 5,
            "artifacts": [{"uri": "file:///a"}, {"uri": "file:///b", "kind": "pdf"}, {"kind": "x"}]
        }})));
        assert_eq!(r.findings, vec!["a", "T https://x", "https://y", "body"]);
        assert_eq!(
            r.artifacts,
            vec![
                Artifact {
                    uri: "file:///a".into(),
                    kind: "file".into()
                },
                Artifact {
                    uri: "file:///b".into(),
                    kind: "pdf".into()
                },
            ]
        );
    }
}
