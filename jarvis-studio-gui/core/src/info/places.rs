//! Nearby places (OpenStreetMap Overpass), directions (OSRM) and QR codes.

use super::fmt::{encode_uri_component, js_num, round_str, to_fixed};
use super::geo::{haversine_m, pretty_dist};
use super::soft::{read, Soft};
use super::ToolResult;
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;

/// Plain-English category → Overpass tag filter + plural label. Port of
/// `places.py:_CATEGORIES`; the first match wins, and the catch-all is restaurants.
const CATEGORIES: &[(&[&str], &str, &str)] = &[
    (
        &[
            "restaurant",
            "food",
            "eat",
            "dinner",
            "lunch",
            "place to eat",
            "diner",
        ],
        r#"["amenity"="restaurant"]"#,
        "restaurants",
    ),
    (
        &["cafe", "coffee", "café", "tea"],
        r#"["amenity"="cafe"]"#,
        "cafés",
    ),
    (
        &[
            "bakery",
            "bakeries",
            "croissant",
            "pastry",
            "bread",
            "cake",
            "donut",
            "doughnut",
            "baked",
        ],
        r#"["shop"~"bakery|pastry|confectionery"]"#,
        "bakeries",
    ),
    (
        &[
            "fast food",
            "burger",
            "mcdonald",
            "pizza",
            "takeaway",
            "take out",
        ],
        r#"["amenity"="fast_food"]"#,
        "fast-food spots",
    ),
    (
        &["bar", "pub", "drink", "beer"],
        r#"["amenity"~"bar|pub"]"#,
        "bars & pubs",
    ),
    (
        &["pharmacy", "chemist", "drugstore", "medicine"],
        r#"["amenity"="pharmacy"]"#,
        "pharmacies",
    ),
    (
        &["hospital", "clinic", "doctor", "emergency", "urgent care"],
        r#"["amenity"~"hospital|clinic|doctors"]"#,
        "medical facilities",
    ),
    (&["atm", "cash machine"], r#"["amenity"="atm"]"#, "ATMs"),
    (&["bank"], r#"["amenity"="bank"]"#, "banks"),
    (
        &["fuel", "gas station", "petrol", "gas"],
        r#"["amenity"="fuel"]"#,
        "fuel stations",
    ),
    (
        &["supermarket", "grocery", "groceries", "store"],
        r#"["shop"~"supermarket|convenience"]"#,
        "shops",
    ),
    (
        &["hotel", "motel", "stay", "lodging"],
        r#"["tourism"~"hotel|motel|guest_house"]"#,
        "places to stay",
    ),
    (&["park", "garden"], r#"["leisure"="park"]"#, "parks"),
    (
        &["gym", "fitness"],
        r#"["leisure"~"fitness_centre|sports_centre"]"#,
        "gyms",
    ),
    (&["parking"], r#"["amenity"="parking"]"#, "parking"),
    (&["school"], r#"["amenity"="school"]"#, "schools"),
];

/// Specific venues OSM has no clean category for → a name search, not a loose
/// category match. Port of `places.py:_SPECIFIC_VENUE_HINTS`.
const SPECIFIC_VENUE_HINTS: &[&str] = &[
    "trampoline",
    "theme park",
    "water park",
    "amusement",
    "skate park",
    "go kart",
    "go-kart",
    "bowling",
    "arcade",
    "escape room",
    "laser tag",
    "aquarium",
    "zoo",
    "stadium",
    "cinema",
    "movie theat",
    "play area",
    "play centre",
    "play center",
];

/// What kind of place the user asked for: the Overpass tag filter and the plural label
/// to speak. Unknown phrases become a name search (`["name"~"…",i]`).
pub fn place_category(query: &str) -> (String, String) {
    let qx = js::trim(&query.to_lowercase()).to_string();
    let specific = SPECIFIC_VENUE_HINTS.iter().any(|h| qx.contains(h));
    if !specific {
        for (keys, filter, label) in CATEGORIES {
            if keys.iter().any(|k| qx.contains(k)) {
                return ((*filter).to_string(), (*label).to_string());
            }
        }
    }
    if qx.is_empty() {
        return (r#"["amenity"="restaurant"]"#.into(), "restaurants".into());
    }
    let safe = qx.replace('"', "");
    (
        format!(r#"["name"~"{safe}",i]"#),
        format!("places matching “{query}”"),
    )
}

/// The Overpass QL query for `filter` within `radius` metres of the user.
pub fn overpass_query(filter: &str, radius: f64, lat: f64, lon: f64) -> String {
    let (r, la, lo) = (js_num(radius), js_num(lat), js_num(lon));
    format!(
        "[out:json][timeout:12];\
         (node{filter}(around:{r},{la},{lo});\
         way{filter}(around:{r},{la},{lo}););\
         out center 24;"
    )
}

#[derive(Default, Deserialize)]
struct Overpass {
    #[serde(default)]
    elements: Soft<Vec<Soft<Element>>>,
}

#[derive(Default, Deserialize)]
struct Element {
    #[serde(default)]
    lat: Soft<f64>,
    #[serde(default)]
    lon: Soft<f64>,
    #[serde(default)]
    center: Soft<Center>,
    #[serde(default)]
    tags: Soft<HashMap<String, Soft<String>>>,
}

#[derive(Default, Deserialize)]
struct Center {
    #[serde(default)]
    lat: Soft<f64>,
    #[serde(default)]
    lon: Soft<f64>,
}

/// One nearby place as the tool returns it (`data.items`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlaceItem {
    pub name: String,
    pub distance: String,
    pub extra: String,
    pub dist: f64,
}

/// The six nearest named places in an Overpass reply: one per name (case-insensitive),
/// nearest first, with a spoken distance and a hint (cuisine, amenity or shop).
pub fn rank_places(data: Value, lat: f64, lon: f64) -> Vec<PlaceItem> {
    let reply: Overpass = read(data);
    let mut seen: Vec<String> = Vec::new();
    let mut rows: Vec<PlaceItem> = Vec::new();
    for element in reply.elements.get().into_iter().flatten() {
        let Some(el) = element.get() else { continue };
        let tags = el.tags.get();
        let tag = |key: &str| tags.and_then(|t| t.get(key)).and_then(Soft::get);
        let name = js::trim(tag("name").map_or("", String::as_str));
        if name.is_empty() || seen.contains(&name.to_lowercase()) {
            continue;
        }
        let center = el.center.get();
        let at_lat = el.lat.0.or_else(|| center.and_then(|c| c.lat.0));
        let at_lon = el.lon.0.or_else(|| center.and_then(|c| c.lon.0));
        let (Some(at_lat), Some(at_lon)) = (at_lat, at_lon) else {
            continue;
        };
        seen.push(name.to_lowercase());
        let dist = haversine_m(lat, lon, at_lat, at_lon);
        let extra = tag("cuisine")
            .or_else(|| tag("amenity"))
            .or_else(|| tag("shop"))
            .map_or(String::new(), |e| e.replace('_', " "));
        rows.push(PlaceItem {
            name: name.to_string(),
            distance: pretty_dist(dist),
            extra,
            dist,
        });
    }
    rows.sort_by(|a, b| a.dist.total_cmp(&b.dist));
    rows.truncate(6);
    rows
}

/// "The nearest cafés: Blue Tokai (420 m, cafe); …". `items` must be non-empty.
pub fn places_summary(label: &str, items: &[PlaceItem]) -> String {
    let rows: Vec<String> = items
        .iter()
        .map(|r| {
            let extra = if r.extra.is_empty() {
                String::new()
            } else {
                format!(", {}", r.extra)
            };
            format!("{} ({}{extra})", r.name, r.distance)
        })
        .collect();
    format!("The nearest {label}: {}.", rows.join("; "))
}

// ─────────────────────────── Directions (OSRM) ──────────────────────────────────

/// Leading question phrasing the model sometimes passes as the destination ("how far
/// is the nearest blue tokai"), removed. Port of `places.py:_GEO_QUESTION_RE`.
pub fn strip_geo_question(destination: &str) -> String {
    let re = js::re(
        r"^\s*(how\s+far(\s+away)?(\s+is|\s+are)?|how\s+long(\s+to|\s+does\s+it\s+take(\s+to\s+(get|reach))?)?|distance\s+(to|from\s+me\s+to)|where\s+is|how\s+do\s+i\s+(get|reach)(\s+to)?|directions?\s+to|navigate\s+to|route\s+to|get\s+to|take\s+me\s+to)\s+",
        "i",
    );
    js::trim(&re.replace(destination, "")).to_string()
}

/// The OSRM driving-route URL between two points (longitude first, as OSRM wants).
pub fn route_url(lat: f64, lon: f64, to_lat: f64, to_lon: f64) -> String {
    format!(
        "https://router.project-osrm.org/route/v1/driving/{},{};{},{}?overview=false",
        js_num(lon),
        js_num(lat),
        js_num(to_lon),
        js_num(to_lat)
    )
}

#[derive(Default, Deserialize)]
struct Osrm {
    #[serde(default)]
    routes: Soft<Vec<Soft<Route>>>,
}

#[derive(Default, Deserialize)]
struct Route {
    #[serde(default)]
    distance: Soft<f64>,
    #[serde(default)]
    duration: Soft<f64>,
}

/// "Blue Tokai is about 3.2 km away — roughly a 9 min drive, sir." from an OSRM reply.
/// `destination` is what the user asked for (quoted back if there is no route) and
/// `name` the geocoder's display name (only its first comma-part is spoken).
pub fn directions_summary(destination: &str, name: &str, osrm: Value) -> ToolResult {
    let reply: Osrm = read(osrm);
    let route = reply
        .routes
        .get()
        .and_then(|r| r.first())
        .and_then(Soft::get);
    let (Some(distance), Some(duration)) = (
        route.and_then(|r| r.distance.0),
        route.and_then(|r| r.duration.0),
    ) else {
        return ToolResult::fail(format!(
            "I couldn't find a driving route to “{destination}”, sir."
        ));
    };
    let km = distance / 1000.0;
    let mins = duration / 60.0;
    let dur = if mins >= 60.0 {
        format!(
            "{} h {} min",
            js_num((mins / 60.0).floor()),
            round_str(mins % 60.0)
        )
    } else {
        format!("{} min", round_str(mins))
    };
    let short = name.split(',').next().unwrap_or(name);
    ToolResult::ok(
        format!(
            "{short} is about {} km away — roughly a {dur} drive, sir.",
            to_fixed(km, 1)
        ),
        None,
    )
}

// ─────────────────────────────── QR code ────────────────────────────────────────

/// A QR image URL the HUD can render as an `<img>` (no fetch, so no CORS concern).
pub fn qr_result(text: &str) -> ToolResult {
    let t = js::trim(text);
    if t.is_empty() {
        return ToolResult::fail("What should I put in the QR code, sir?");
    }
    let image_url = format!(
        "https://api.qrserver.com/v1/create-qr-code/?size=320x320&data={}",
        encode_uri_component(t)
    );
    ToolResult::ok(
        format!("Here's a QR code for {t}."),
        Some(json!({ "imageUrl": image_url, "text": t })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn categories_first_match_wins() {
        assert_eq!(
            place_category("a good coffee shop"),
            (r#"["amenity"="cafe"]"#.into(), "cafés".into())
        );
        assert_eq!(place_category("Pharmacy").1, "pharmacies");
        assert_eq!(place_category("").1, "restaurants");
        assert_eq!(place_category("  ").1, "restaurants");
    }

    #[test]
    fn specific_venues_are_name_searches() {
        let (filter, label) = place_category("Bowling \"alley\"");
        assert_eq!(filter, r#"["name"~"bowling alley",i]"#);
        assert_eq!(label, "places matching “Bowling \"alley\"”");
        assert_eq!(place_category("blue tokai").0, r#"["name"~"blue tokai",i]"#);
    }

    #[test]
    fn the_overpass_query_covers_nodes_and_ways() {
        assert_eq!(
            overpass_query(r#"["amenity"="atm"]"#, 2000.0, 19.2, 72.8),
            "[out:json][timeout:12];(node[\"amenity\"=\"atm\"](around:2000,19.2,72.8);\
             way[\"amenity\"=\"atm\"](around:2000,19.2,72.8););out center 24;"
        );
    }

    #[test]
    fn ranks_named_places_nearest_first_without_duplicates() {
        let data = json!({"elements": [
            {"lat": 19.21, "lon": 72.8, "tags": {"name": "Far Cafe", "amenity": "cafe"}},
            {"center": {"lat": 19.2005, "lon": 72.8}, "tags": {"name": "Near Cafe", "cuisine": "coffee_shop"}},
            {"lat": 19.2001, "lon": 72.8, "tags": {"name": "near cafe"}},
            {"lat": 19.2, "lon": 72.8, "tags": {"amenity": "cafe"}},
            {"tags": {"name": "No position"}},
            {"lat": "x", "lon": 1, "tags": {"name": "Bad lat"}},
            "junk"
        ]});
        let items = rank_places(data, 19.2, 72.8);
        let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, vec!["Near Cafe", "Far Cafe"]);
        assert_eq!(items[0].extra, "coffee shop");
        assert_eq!(items[0].distance, "60 m");
        assert_eq!(items[1].extra, "cafe");
        assert_eq!(items[1].distance, "1.1 km");
        assert!(rank_places(json!({"elements": []}), 0.0, 0.0).is_empty());
        assert!(rank_places(json!(null), 0.0, 0.0).is_empty());
    }

    #[test]
    fn keeps_only_the_six_nearest() {
        let elements: Vec<Value> = (0..10)
            .map(|i| json!({"lat": 10.0 + f64::from(i) * 0.001, "lon": 10.0, "tags": {"name": format!("P{i}")}}))
            .collect();
        let items = rank_places(json!({ "elements": elements }), 10.0, 10.0);
        assert_eq!(items.len(), 6);
        assert_eq!(items[0].name, "P0");
    }

    #[test]
    fn the_spoken_summary_lists_name_distance_and_hint() {
        let items = vec![
            PlaceItem {
                name: "A".into(),
                distance: "420 m".into(),
                extra: "cafe".into(),
                dist: 420.0,
            },
            PlaceItem {
                name: "B".into(),
                distance: "1.8 km".into(),
                extra: String::new(),
                dist: 1800.0,
            },
        ];
        assert_eq!(
            places_summary("cafés", &items),
            "The nearest cafés: A (420 m, cafe); B (1.8 km)."
        );
    }

    #[test]
    fn question_phrasing_is_stripped_from_a_destination() {
        assert_eq!(
            strip_geo_question("how far is the nearest blue tokai"),
            "the nearest blue tokai"
        );
        assert_eq!(
            strip_geo_question("  Directions to Pune station "),
            "Pune station"
        );
        assert_eq!(
            strip_geo_question("how long does it take to get to Goa"),
            "to Goa" // parity: `take(\s+to\s+(get|reach))?` eats " to get" only
        );
        assert_eq!(strip_geo_question("Pune"), "Pune");
    }

    #[test]
    fn the_route_url_puts_longitude_first() {
        assert_eq!(
            route_url(19.2, 72.8, 18.5, 73.9),
            "https://router.project-osrm.org/route/v1/driving/72.8,19.2;73.9,18.5?overview=false"
        );
    }

    #[test]
    fn directions_speak_distance_and_duration() {
        let osrm = json!({"routes": [{"distance": 3250.0, "duration": 540.0}]});
        assert_eq!(
            directions_summary("blue tokai", "Blue Tokai, Bandra, Mumbai", osrm).summary,
            "Blue Tokai is about 3.3 km away — roughly a 9 min drive, sir."
        );
        let long = json!({"routes": [{"distance": 150000.0, "duration": 9000.0}]});
        assert_eq!(
            directions_summary("x", "Goa", long).summary,
            "Goa is about 150.0 km away — roughly a 2 h 30 min drive, sir."
        );
        let r = directions_summary("Narnia", "x", json!({"routes": []}));
        assert!(!r.ok);
        assert_eq!(
            r.summary,
            "I couldn't find a driving route to “Narnia”, sir."
        );
        assert!(!directions_summary("x", "y", json!({"routes": [{"distance": 1}]})).ok);
    }

    #[test]
    fn qr_codes_encode_the_text() {
        let r = qr_result("  hello world & more ");
        assert!(r.ok);
        assert_eq!(r.summary, "Here's a QR code for hello world & more.");
        assert_eq!(
            r.data,
            Some(json!({
                "imageUrl": "https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=hello%20world%20%26%20more",
                "text": "hello world & more"
            }))
        );
        assert_eq!(
            qr_result(" ").summary,
            "What should I put in the QR code, sir?"
        );
    }
}
