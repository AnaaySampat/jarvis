//! The `info` domain: the pure half of the information tools (`tools/http.ts`,
//! `tools/location.ts`) — weather, news, web search, page reading, places, directions,
//! geocoding, QR codes and image-generation replies.
//!
//! Everything here is "facts in, answer out": response bodies that the TypeScript shell
//! fetched arrive as JSON, and what comes back is the spoken/written answer, a URL built
//! from validated inputs, or a refusal. Network, timeouts, keys, quota, the clock and
//! locale/`Date` work stay in TypeScript (the shell passes the facts they produce, such
//! as the local weekday names, in).
//!
//! Foreign JSON is read with [`soft::Soft`], which gives a field the JavaScript meaning
//! of "wrong type or missing → `undefined`" instead of failing the whole parse.
//! Operations are called as `"info.<name>"` (see `bridge::call`).

mod fmt;
mod geo;
mod host;
mod html;
mod image;
mod news;
mod places;
mod search;
mod soft;
mod weather;

pub use fmt::{encode_uri_component, js_num, js_round, to_fixed};
pub use geo::{
    geocode_params, geocode_query, geocode_rows, haversine_m, ip_geo_ipapi, ip_geo_ipwho,
    pretty_dist, GeoResult, IpGeoResult,
};
pub use host::{is_private_host, is_public_url};
pub use html::{page_reading, page_text, PageText};
pub use image::{extract_image, image_gen_failure, image_reply};
pub use news::{news_feed_url, news_result, parse_headlines, Headline};
pub use places::{
    directions_summary, overpass_query, place_category, places_summary, qr_result, rank_places,
    route_url, strip_geo_question, PlaceItem,
};
pub use search::{grounded_answer, grounded_system_prompt, keenable_result, tavily_result};
pub use weather::{weather_summary, WeatherFacts};

use crate::bridge::{run, unknown, CoreError};
use serde::Serialize;
use serde_json::Value;
use soft::Soft;

/// The tool-result shape the TypeScript side uses (`ToolResult` in `brain/types.ts`).
/// `data`, `error` and `note` vanish from the JSON when absent, as `undefined` would.
/// `summary` is the user's: a reply composed from results quotes it word for word.
/// `note` is the model's alone ("don't run it again without asking"), never shown.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ToolResult {
    pub ok: bool,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl ToolResult {
    pub(crate) fn ok(summary: impl Into<String>, data: Option<Value>) -> Self {
        Self {
            ok: true,
            summary: summary.into(),
            data,
            error: None,
            note: None,
        }
    }

    pub(crate) fn fail(summary: impl Into<String>) -> Self {
        Self {
            ok: false,
            summary: summary.into(),
            data: None,
            error: None,
            note: None,
        }
    }
}

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "is_private_host" => run(args, |(host,): (String,)| is_private_host(&host)),
        "is_public_url" => run(
            args,
            |(protocol, hostname, username, password, port): (
                String,
                String,
                String,
                String,
                String,
            )| is_public_url(&protocol, &hostname, &username, &password, &port),
        ),
        "page_text" => run(args, |(html,): (String,)| page_text(&html)),
        "page_reading" => run(
            args,
            |(title, text, hostname, href): (String, String, String, String)| {
                page_reading(&title, &text, &hostname, &href)
            },
        ),
        "weather_summary" => run(args, |(data, facts): (Soft<Value>, WeatherFacts)| {
            weather_summary(data.or_default(), &facts)
        }),
        "news_feed_url" => run(args, |(topic, region): (Option<String>, Option<String>)| {
            news_feed_url(topic.as_deref().unwrap_or(""), region.as_deref())
        }),
        "news_result" => run(args, |(topic, xml): (Option<String>, String)| {
            news_result(topic.as_deref().unwrap_or(""), &xml)
        }),
        "grounded_system_prompt" => run(args, |(today, place): (String, String)| {
            grounded_system_prompt(&today, &place)
        }),
        "grounded_answer" => run(args, |(json,): (Value,)| grounded_answer(json)),
        "tavily_result" => run(args, |(json,): (Value,)| tavily_result(json)),
        "keenable_result" => run(args, |(json,): (Value,)| keenable_result(json)),
        "place_category" => run(args, |(query,): (Option<String>,)| {
            place_category(query.as_deref().unwrap_or(""))
        }),
        "overpass_query" => run(
            args,
            |(filter, radius, lat, lon): (String, f64, f64, f64)| {
                overpass_query(&filter, radius, lat, lon)
            },
        ),
        "rank_places" => run(args, |(data, lat, lon): (Value, f64, f64)| {
            rank_places(data, lat, lon)
        }),
        "places_summary" => run(args, |(label, items): (String, Vec<PlaceItem>)| {
            places_summary(&label, &items)
        }),
        "strip_geo_question" => run(args, |(text,): (Option<String>,)| {
            strip_geo_question(text.as_deref().unwrap_or(""))
        }),
        "route_url" => run(args, |(lat, lon, to_lat, to_lon): (f64, f64, f64, f64)| {
            route_url(lat, lon, to_lat, to_lon)
        }),
        "directions_summary" => run(
            args,
            |(destination, name, route): (Option<String>, String, Value)| {
                directions_summary(destination.as_deref().unwrap_or(""), &name, route)
            },
        ),
        "qr_result" => run(args, |(text,): (Option<String>,)| {
            qr_result(text.as_deref().unwrap_or(""))
        }),
        "geocode_query" => run(args, |(query,): (Option<String>,)| {
            geocode_query(query.as_deref().unwrap_or(""))
        }),
        "geocode_params" => run(
            args,
            |(q, lat, lon, bounded): (String, Option<f64>, Option<f64>, bool)| {
                geocode_params(&q, lat.zip(lon), bounded)
            },
        ),
        "geocode_rows" => run(
            args,
            |(data, q, lat, lon): (Value, String, Option<f64>, Option<f64>)| {
                geocode_rows(data, &q, lat.zip(lon))
            },
        ),
        "ip_geo_ipwho" => run(args, |(json,): (Value,)| ip_geo_ipwho(json)),
        "ip_geo_ipapi" => run(args, |(json,): (Value,)| ip_geo_ipapi(json)),
        "haversine_m" => run(args, |(a, b, c, d): (f64, f64, f64, f64)| {
            haversine_m(a, b, c, d)
        }),
        "pretty_dist" => run(args, |(m,): (f64,)| pretty_dist(m)),
        "image_gen_failure" => run(args, |(status, body): (f64, String)| {
            image_gen_failure(status, &body)
        }),
        "image_reply" => run(args, |(json, prompt): (Value, String)| {
            image_reply(json, &prompt)
        }),
        _ => unknown(name),
    }
}

#[cfg(test)]
mod tests {
    use crate::call;
    use serde_json::{json, Value};

    fn ask(op: &str, args: Value) -> Value {
        call(op, args).unwrap_or_else(|e| json!({ "error": e.0 }))
    }

    /// Every operation, called the way `coreCall` encodes the TypeScript arguments
    /// (`undefined` becomes `null` inside an array).
    #[test]
    fn every_operation_accepts_its_wire_arguments() {
        assert_eq!(ask("info.is_private_host", json!(["[::1]"])), json!(true));
        assert_eq!(
            ask(
                "info.is_public_url",
                json!(["https:", "example.org", "", "", ""])
            ),
            json!(true)
        );
        assert_eq!(
            ask("info.page_text", json!(["<p>hi</p>"])),
            json!({"title": "", "text": "hi"})
        );
        assert_eq!(
            ask("info.page_reading", json!(["", "x", "h", "u"]))["ok"],
            json!(false)
        );
        let facts = json!({"place": null, "tempLabel": "°C", "windLabel": "km/h",
            "currentCondition": "clear", "dailyConditions": [], "weekdays": [], "days": 3});
        assert_eq!(
            ask(
                "info.weather_summary",
                json!([{"current": {"temperature_2m": 20}}, facts])
            ),
            json!("Right now it's 20°C and clear, humidity —%, wind 0 km/h.")
        );
        assert_eq!(
            ask("info.news_feed_url", json!([null, null])),
            json!("https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en")
        );
        assert_eq!(
            ask("info.news_result", json!(["", "<rss/>"]))["ok"],
            json!(true)
        );
        assert!(ask("info.grounded_system_prompt", json!(["today", ""])).is_string());
        assert_eq!(ask("info.grounded_answer", json!([{}]))["ok"], json!(false));
        assert_eq!(
            ask("info.tavily_result", json!([{}]))["summary"],
            json!("no results")
        );
        assert_eq!(
            ask("info.keenable_result", json!([{}]))["summary"],
            json!("no results")
        );
        assert_eq!(
            ask("info.place_category", json!([null])),
            json!(["[\"amenity\"=\"restaurant\"]", "restaurants"])
        );
        assert!(ask("info.overpass_query", json!(["[x]", 2000, 1.5, 2.5]))
            .as_str()
            .is_some_and(|q| q.contains("(around:2000,1.5,2.5)")));
        assert_eq!(
            ask("info.rank_places", json!([{"elements": []}, 0, 0])),
            json!([])
        );
        assert_eq!(
            ask("info.places_summary", json!(["cafés", []])),
            json!("The nearest cafés: .")
        );
        assert_eq!(
            ask("info.strip_geo_question", json!(["where is Pune"])),
            json!("Pune")
        );
        assert!(ask("info.route_url", json!([1, 2, 3, 4]))
            .as_str()
            .is_some_and(|u| u.contains("/2,1;4,3?")));
        assert_eq!(
            ask("info.directions_summary", json!([null, "x", {}]))["ok"],
            json!(false)
        );
        assert_eq!(ask("info.qr_result", json!([null]))["ok"], json!(false));
        assert_eq!(
            ask("info.geocode_query", json!(["the nearest Pune?"])),
            json!("Pune")
        );
        assert_eq!(
            ask("info.geocode_params", json!(["x", null, null, true])),
            json!("q=x&format=json&limit=5&addressdetails=1")
        );
        assert_eq!(
            ask("info.geocode_rows", json!([null, "x", null, null])),
            json!([])
        );
        assert_eq!(ask("info.ip_geo_ipwho", json!([null])), json!(null));
        assert_eq!(
            ask(
                "info.ip_geo_ipapi",
                json!([{"latitude": 1, "longitude": 2}])
            ),
            json!({"lat": 1.0, "lon": 2.0, "place": "", "ip": ""})
        );
        assert_eq!(ask("info.haversine_m", json!([0, 0, 0, 0])), json!(0.0));
        assert_eq!(ask("info.pretty_dist", json!([420])), json!("420 m"));
        assert!(ask("info.image_gen_failure", json!([429, ""])).is_string());
        assert_eq!(
            ask("info.image_reply", json!([{}, "p"]))["error"],
            json!("no_image")
        );
        assert!(call("info.nope", json!([])).is_err());
    }

    #[test]
    fn tool_results_omit_what_javascript_left_undefined() {
        assert_eq!(
            ask("info.qr_result", json!([" "])),
            json!({"ok": false, "summary": "What should I put in the QR code, sir?"})
        );
    }
}
