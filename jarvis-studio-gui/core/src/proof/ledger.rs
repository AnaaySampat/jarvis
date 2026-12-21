use super::{cause, identifiers, rows, timestamp};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet};

const WINDOW: u64 = 90 * 86_400_000;
const LIMIT: usize = 2_000;

#[derive(Deserialize, Serialize)]
pub struct Outcome {
    at: u64,
    app: String,
    action: String,
    route: String,
    status: String,
    ms: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    cause: String,
}

pub fn note(ledger: Value, add: Value, now: Value) -> Vec<Outcome> {
    let Some(end) = timestamp(&now) else {
        return vec![];
    };
    let window = end.saturating_sub(WINDOW)..=end;
    let mut entries: Vec<_> = rows::<Outcome>(ledger)
        .chain(rows(add))
        .filter(|e| {
            window.contains(&e.at)
                && e.ms <= 9_007_199_254_740_991
                && matches!(
                    e.status.as_str(),
                    "verified" | "unconfirmed" | "failed" | "blocked"
                )
                && cause(&e.cause)
                && identifiers(&e.app, &e.action, &e.route)
        })
        .collect();
    entries.sort_by_key(|e| e.at);
    entries.drain(..entries.len().saturating_sub(LIMIT));
    entries
}

#[derive(Serialize)]
pub struct Row {
    app: String,
    action: String,
    tried: usize,
    verified: usize,
    unconfirmed: usize,
    failed: usize,
    median_ms: Option<u64>,
    last_at: u64,
    line: String,
}

#[derive(Serialize)]
pub struct Scorecard {
    rows: Vec<Row>,
    tried: usize,
    verified: usize,
}

#[derive(Serialize)]
pub struct Usual {
    ms: u64,
    n: usize,
}

fn median(times: &mut [u64]) -> Option<u64> {
    times.sort_unstable();
    let high = times.len() / 2;
    let low = times.len().saturating_sub(1) / 2;
    Some((times.get(low)? + times.get(high)?).div_ceil(2))
}

#[derive(Default)]
struct Runs {
    times: Vec<u64>,
    unconfirmed: usize,
    failed: usize,
    last_at: u64,
}

pub fn scorecard(ledger: Value, now: Value) -> Scorecard {
    let mut groups = BTreeMap::<_, Runs>::new();
    for e in note(ledger, Value::Null, now) {
        if e.status == "blocked" {
            continue;
        }
        let runs = groups.entry((e.app, e.action)).or_default();
        runs.last_at = e.at;
        match e.status.as_str() {
            "verified" => runs.times.push(e.ms),
            "unconfirmed" => runs.unconfirmed += 1,
            _ => runs.failed += 1,
        }
    }
    let mut rows = Vec::new();
    for (
        (app, action),
        Runs {
            mut times,
            unconfirmed,
            failed,
            last_at,
        },
    ) in groups
    {
        let verified = times.len();
        let tried = verified + unconfirmed + failed;
        let median_ms = median(&mut times);
        let unit = if tried == 1 { "time" } else { "times" };
        // "Worked 0 of 5" would say it failed; nothing did, it's an action nobody can check.
        let mut line = if verified + failed == 0 {
            format!("Ran {tried} {unit}")
        } else {
            format!("Worked {verified} of {tried} {unit}")
        };
        if let Some(ms) = median_ms.filter(|_| verified >= 3) {
            if ms < 1_000 {
                line.push_str(", usually under 1 s");
            } else {
                line.push_str(&format!(", usually {} s", (ms + 500) / 1000));
            }
        }
        line.push('.');
        rows.push(Row {
            app,
            action,
            tried,
            verified,
            unconfirmed,
            failed,
            median_ms,
            last_at,
            line,
        });
    }
    rows.sort_by_key(|r| Reverse((r.tried, r.last_at)));
    Scorecard {
        tried: rows.iter().map(|r| r.tried).sum(),
        verified: rows.iter().map(|r| r.verified).sum(),
        rows,
    }
}

pub fn usual_time(ledger: Value, app: String, action: String, now: Value) -> Option<Usual> {
    let mut times: Vec<_> = note(ledger, Value::Null, now)
        .into_iter()
        .filter(|e| e.status == "verified" && e.app == app && e.action == action)
        .map(|e| e.ms)
        .collect();
    let n = times.len();
    if n < 3 {
        return None;
    }
    Some(Usual {
        ms: median(&mut times)?,
        n,
    })
}

pub fn order_routes(
    routes: Vec<Value>,
    ledger: Value,
    action: String,
    avoid: Value,
    now: Value,
) -> Vec<usize> {
    let mut counts = BTreeMap::<_, (usize, usize)>::new();
    for e in note(ledger, Value::Null, now) {
        if e.action != action || e.route.is_empty() {
            continue;
        }
        let model_failure = e.status == "failed" && e.cause == "model";
        if model_failure || e.status == "verified" {
            let (tries, failures) = counts.entry(e.route).or_default();
            *tries += 1;
            *failures += usize::from(model_failure);
        }
    }
    let avoid: BTreeSet<_> = avoid
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    // Each key of a provider/model has its own slot. Only partition the prefix,
    // so even a repeated ranked id beyond a fallback stays exactly where it was.
    let slow: Vec<_> = routes
        .iter()
        .map_while(|route| {
            let id = route.get("id")?.as_str()?;
            if id.is_empty() || !route.get("ranked")?.as_bool()? {
                return None;
            }
            let (tries, failed) = counts.get(id).copied().unwrap_or_default();
            Some(tries >= 5 && failed > 0 && (failed * 2 >= tries || avoid.contains(id)))
        })
        .collect();
    let mut order = crate::routing::ladder::fast_first(&slow);
    order.extend(slow.len()..routes.len());
    order
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn outcome(at: u64, status: &str, ms: u64) -> Value {
        json!({"app":"Maps","action":"navigate_to","route":"p/a","at":at,"status":status,"ms":ms})
    }

    #[test]
    fn both_inputs_are_untrusted_and_retention_is_inclusive() {
        let now = WINDOW + 2;
        let good = outcome(2, "verified", 0);
        let mut old = vec![
            json!(null),
            json!({}),
            json!([]),
            good.clone(),
            outcome(1, "failed", 0),
            outcome(now + 1, "blocked", 1),
        ];
        for (field, bad) in [
            ("at", json!(u64::MAX)),
            ("at", json!(-1)),
            ("ms", json!(f64::NAN)),
            ("ms", json!(1e300)),
            ("ms", json!(u64::MAX)),
            ("cause", json!("unknown")),
            ("action", json!(" ")),
            ("route", json!("bad")),
            ("status", json!("success")),
            ("app", json!({})),
        ] {
            let mut row = good.clone();
            row[field] = bad;
            old.push(row);
        }
        let new = outcome(now, "blocked", 1);
        assert_eq!(
            crate::call("proof.note", json!([old, [null, new, {}], now])).unwrap(),
            json!([good, new])
        );
        let many: Vec<_> = (0..2010)
            .rev()
            .map(|at| outcome(at, "verified", 1))
            .collect();
        let kept = note(json!(many), json!([]), json!(2010));
        assert_eq!(kept.len(), 2000);
        assert_eq!(kept.first().unwrap().at, 10);
        assert_eq!(kept.last().unwrap().at, 2009);
    }

    #[test]
    fn blocked_runs_do_not_change_counts_or_recency() {
        let mut rows: Vec<_> = (1..=9).map(|i| outcome(i, "verified", 8000)).collect();
        let mut other = outcome(11, "unconfirmed", 1);
        other["app"] = json!("");
        rows.extend([
            outcome(10, "failed", 0),
            other,
            outcome(12, "blocked", 1),
            json!(null),
        ]);
        let card = crate::call("proof.scorecard", json!([rows, 12])).unwrap();
        assert_eq!(card["tried"], 11);
        assert_eq!(card["verified"], 9);
        assert_eq!(
            card["rows"][0],
            json!({"app":"Maps","action":"navigate_to","tried":10,"verified":9,
            "failed":1,"unconfirmed":0,"median_ms":8000,"last_at":10,"line":"Worked 9 of 10 times, usually 8 s."})
        );
        assert_eq!(card["rows"][1]["median_ms"], Value::Null);
        assert_eq!(card["rows"][1]["unconfirmed"], 1);
        assert_eq!(card["rows"][1]["line"], "Ran 1 time.");
    }

    #[test]
    fn usual_time_requires_three_matches_and_uses_only_verified_times() {
        let mut rows = vec![
            outcome(1, "verified", 9000),
            outcome(2, "verified", 1),
            outcome(3, "failed", 1),
        ];
        let time = |rows: &[Value]| {
            crate::call("proof.usual_time", json!([rows, "Maps", "navigate_to", 10])).unwrap()
        };
        assert_eq!(time(&rows), Value::Null);
        rows.push(outcome(4, "verified", 3000));
        assert_eq!(time(&rows), json!({"n":3,"ms":3000}));
        rows.push(outcome(5, "verified", 4001));
        assert_eq!(time(&rows), json!({"n":4,"ms":3501}));
        let huge = vec![outcome(1, "verified", 9_007_199_254_740_991); 4];
        assert_eq!(time(&huge)["ms"], 9_007_199_254_740_991u64);
    }

    fn failed(cause: &str) -> Value {
        let mut e = outcome(1, "failed", 100);
        e["cause"] = json!(cause);
        e
    }

    #[test]
    fn only_model_failures_can_move_a_route_even_with_an_avoid_lesson() {
        let routes = json!([{"id":"p/a","ranked":true},{"id":"p/b","ranked":true}]);
        let order = |ledger: &[Value], avoid: Value| {
            crate::call(
                "proof.order_routes",
                json!([routes, ledger, "navigate_to", avoid, 10]),
            )
            .unwrap()
        };
        let mut ledger = vec![failed("model"); 4];
        for cause in ["tool", "network", "screen", ""] {
            ledger.push(failed(cause));
        }
        for (key, value) in [
            ("status", json!("blocked")),
            ("status", json!("unconfirmed")),
            ("action", json!("other")),
            ("ms", json!(u64::MAX)),
        ] {
            let mut row = failed("model");
            row[key] = value;
            ledger.push(row);
        }
        assert_eq!(order(&ledger, json!(["p/a"])), json!([0, 1]));
        ledger.push(outcome(5, "verified", 1));
        assert_eq!(order(&ledger, json!([])), json!([1, 0]));
        let mut good = vec![outcome(1, "verified", 1); 5];
        assert_eq!(order(&good, json!(["p/a"])), json!([0, 1]));
        good.push(failed("model"));
        assert_eq!(order(&good, json!([])), json!([0, 1]));
        assert_eq!(order(&good, json!(["p/a"])), json!([1, 0]));
    }

    #[test]
    fn every_ranked_mask_preserves_indices_and_the_entire_tail() {
        let bad = vec![failed("model"); 5];
        for len in 0..=7 {
            for mask in 0..(1 << len) {
                let routes: Vec<_> = (0..len)
                    .map(|i| {
                        json!({
                            "id": if i%2==0 {"p/a"} else {"p/b"}, "ranked":mask & (1<<i)!=0
                        })
                    })
                    .collect();
                let head = routes.iter().take_while(|r| r["ranked"] == true).count();
                for (ledger, now) in [
                    (json!(bad), json!(5)),
                    (json!([{}, null, 1e300]), json!(5)),
                    (json!("bad"), json!(f64::NAN)),
                ] {
                    let moves = ledger == json!(bad);
                    let order = order_routes(
                        routes.clone(),
                        ledger,
                        "navigate_to".into(),
                        json!(["p/a", null]),
                        now,
                    );
                    assert!(order.iter().copied().skip(head).eq(head..len));
                    let mut sorted = order.clone();
                    sorted.sort_unstable();
                    assert!(sorted.into_iter().eq(0..len));
                    if !moves {
                        assert!(order.iter().copied().eq(0..len));
                    } else if head == len && len == 5 {
                        assert_eq!(order, [1, 3, 0, 2, 4]);
                    }
                }
            }
        }
    }
}
