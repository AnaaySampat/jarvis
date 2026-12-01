//! Locations: geocoding (Nominatim), IP geolocation, great-circle distance.

use super::fmt::{form_encode, js_num, js_round, to_fixed};
use super::soft::{read, truthy, Soft};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Great-circle distance in metres. Port of `places.py:_haversine_m`.
pub fn haversine_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let r = 6_371_000.0_f64;
    let p1 = lat1.to_radians();
    let p2 = lat2.to_radians();
    let dp = (lat2 - lat1).to_radians();
    let dl = (lon2 - lon1).to_radians();
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * r * a.sqrt().asin()
}

/// "420 m" / "1.8 km". Port of `places.py:_pretty_dist`.
pub fn pretty_dist(m: f64) -> String {
    if m < 950.0 {
        format!("{} m", js_num(js_round(m / 10.0) * 10.0))
    } else {
        format!("{} km", to_fixed(m / 1000.0, 1))
    }
}

/// A place name/address resolved to coordinates.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GeoResult {
    pub name: String,
    pub lat: f64,
    pub lon: f64,
}

/// Leading filler that breaks geocoding ("nearest Starbucks" finds nothing; the place
/// is just "Starbucks"). Port of `places.py:_GEO_FILLER_RE`; also drops a trailing
/// `?`/`.` run. `""` means there is nothing to look up.
pub fn geocode_query(query: &str) -> String {
    let filler = js::re(
        r"^(the\s+)?(nearest|closest|nearby|local|a|an|some|any|my\s+local)\s+",
        "i",
    );
    let q = filler.replace(query, "");
    let q = js::trim(&q);
    let q = js::re(r"[?.]+$", "").replace(q, "");
    js::trim(&q).to_string()
}

/// The Nominatim `search` query string. With the user's `(lat, lon)` known the search
/// is biased to a ~60 km box around them, so a brand with branches everywhere resolves
/// to the nearest one; `bounded` restricts results to that box.
pub fn geocode_params(q: &str, near: Option<(f64, f64)>, bounded: bool) -> String {
    let mut pairs: Vec<(&str, String)> = vec![
        ("q", q.to_string()),
        ("format", "json".into()),
        ("limit", "5".into()),
        ("addressdetails", "1".into()),
    ];
    if let Some((lat, lon)) = near {
        let d = 0.6; // west,north,east,south
        pairs.push((
            "viewbox",
            format!(
                "{},{},{},{}",
                js_num(lon - d),
                js_num(lat + d),
                js_num(lon + d),
                js_num(lat - d)
            ),
        ));
        if bounded {
            pairs.push(("bounded", "1".into()));
        }
    }
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", form_encode(k), form_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

#[derive(Default, Deserialize)]
struct Row {
    #[serde(default)]
    display_name: Soft<String>,
    #[serde(default)]
    lat: Soft<Value>,
    #[serde(default)]
    lon: Soft<Value>,
}

/// `Number(x)` for a JSON string or number; non-finite results are `None`.
fn number_of(v: &Soft<Value>) -> Option<f64> {
    let n = match v.get()? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => {
            let t = js::trim(s);
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().ok()?
            }
        }
        // `Number(null)` is 0 and `Number(true)` is 1 — both finite, so JS keeps the row.
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        _ => return None,
    };
    n.is_finite().then_some(n)
}

/// Usable rows of a Nominatim reply, nearest to `near` first when it is known.
/// `q` names a row that carries no display name.
pub fn geocode_rows(data: Value, q: &str, near: Option<(f64, f64)>) -> Vec<GeoResult> {
    let rows: Vec<Soft<Row>> = read(data);
    let mut out: Vec<GeoResult> = rows
        .iter()
        .filter_map(Soft::get)
        .filter_map(|row| {
            Some(GeoResult {
                name: row
                    .display_name
                    .get()
                    .cloned()
                    .unwrap_or_else(|| q.to_string()),
                lat: number_of(&row.lat)?,
                lon: number_of(&row.lon)?,
            })
        })
        .collect();
    if let Some((lat, lon)) = near {
        out.sort_by(|a, b| {
            haversine_m(lat, lon, a.lat, a.lon).total_cmp(&haversine_m(lat, lon, b.lat, b.lon))
        });
    }
    out
}

/// Approximate location plus public IP from an IP-geolocation provider.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IpGeoResult {
    pub lat: f64,
    pub lon: f64,
    pub place: String,
    pub ip: String,
}

#[derive(Default, Deserialize)]
struct IpReply {
    #[serde(default)]
    success: Option<Value>,
    #[serde(default)]
    error: Option<Value>,
    #[serde(default)]
    ip: Soft<String>,
    #[serde(default)]
    latitude: Soft<f64>,
    #[serde(default)]
    longitude: Soft<f64>,
    #[serde(default)]
    city: Soft<String>,
    #[serde(default)]
    region: Soft<String>,
}

/// "Bandra, Mumbai": the non-blank parts joined.
fn place_label(city: &Soft<String>, region: &Soft<String>) -> String {
    [city, region]
        .iter()
        .filter_map(|p| p.get())
        .filter(|p| !js::trim(p).is_empty())
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(", ")
}

fn ip_result(d: &IpReply) -> Option<IpGeoResult> {
    Some(IpGeoResult {
        lat: *d.latitude.get()?,
        lon: *d.longitude.get()?,
        place: place_label(&d.city, &d.region),
        ip: d.ip.or_empty().to_string(),
    })
}

/// A reply from `ipwho.is`: usable unless `success` is `false`.
pub fn ip_geo_ipwho(json: Value) -> Option<IpGeoResult> {
    let d: IpReply = read(json);
    if d.success == Some(Value::Bool(false)) {
        return None;
    }
    ip_result(&d)
}

/// A reply from `ipapi.co`: usable unless it carries a truthy `error`.
pub fn ip_geo_ipapi(json: Value) -> Option<IpGeoResult> {
    let d: IpReply = read(json);
    if d.error.as_ref().is_some_and(truthy) {
        return None;
    }
    ip_result(&d)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn distances_read_naturally() {
        assert_eq!(pretty_dist(0.0), "0 m");
        assert_eq!(pretty_dist(423.0), "420 m");
        assert_eq!(pretty_dist(425.0), "430 m");
        assert_eq!(pretty_dist(949.0), "950 m");
        assert_eq!(pretty_dist(950.0), "0.9 km"); // 0.95 is 0.9499… in binary
        assert_eq!(pretty_dist(960.0), "1.0 km");
        assert_eq!(pretty_dist(1849.0), "1.8 km");
        assert_eq!(pretty_dist(1250.0), "1.3 km");
    }

    #[test]
    fn haversine_known_distances() {
        assert!(haversine_m(10.0, 10.0, 10.0, 10.0).abs() < 1e-9);
        // One degree of latitude is ~111.19 km.
        let d = haversine_m(0.0, 0.0, 1.0, 0.0);
        assert!((d - 111_194.9).abs() < 1.0, "{d}");
        // London → Paris, roughly 344 km.
        let d = haversine_m(51.5074, -0.1278, 48.8566, 2.3522);
        assert!((d / 1000.0 - 343.5).abs() < 2.0, "{d}");
    }

    #[test]
    fn the_filler_before_a_place_is_dropped() {
        assert_eq!(geocode_query("the nearest Starbucks?"), "Starbucks");
        assert_eq!(geocode_query("my local pub.. "), "pub");
        assert_eq!(geocode_query("an Apple Store"), "Apple Store");
        assert_eq!(geocode_query("Anand Bhavan"), "Anand Bhavan");
        assert_eq!(geocode_query("nearest"), "nearest");
        assert_eq!(geocode_query("  "), "");
    }

    #[test]
    fn nominatim_params_match_url_search_params() {
        assert_eq!(
            geocode_params("blue tokai", None, false),
            "q=blue+tokai&format=json&limit=5&addressdetails=1"
        );
        assert_eq!(
            geocode_params("café", Some((19.2, 72.8)), true),
            "q=caf%C3%A9&format=json&limit=5&addressdetails=1\
             &viewbox=72.2%2C19.8%2C73.39999999999999%2C18.599999999999998&bounded=1"
        );
        assert!(!geocode_params("x", Some((0.0, 0.0)), false).contains("bounded"));
    }

    #[test]
    fn rows_are_parsed_and_sorted_by_distance() {
        let data = json!([
            {"display_name": "Far, X", "lat": "20.0", "lon": "73.0"},
            {"display_name": "Near, X", "lat": "19.21", "lon": 72.81},
            {"display_name": "Broken", "lat": "north", "lon": "1"},
            {"lat": "19.3", "lon": "72.9"},
            null
        ]);
        let rows = geocode_rows(data.clone(), "q", Some((19.2, 72.8)));
        let names: Vec<&str> = rows.iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, vec!["Near, X", "q", "Far, X"]);
        let unsorted = geocode_rows(data, "q", None);
        assert_eq!(unsorted.first().map(|r| r.name.as_str()), Some("Far, X"));
        assert!(geocode_rows(json!({"not": "a list"}), "q", None).is_empty());
    }

    #[test]
    fn ip_replies_need_coordinates_and_no_error() {
        let ok = json!({"success": true, "ip": "1.2.3.4", "latitude": 19.1, "longitude": 72.9,
                        "city": "Mumbai", "region": " "});
        assert_eq!(
            ip_geo_ipwho(ok.clone()),
            Some(IpGeoResult {
                lat: 19.1,
                lon: 72.9,
                place: "Mumbai".into(),
                ip: "1.2.3.4".into()
            })
        );
        assert_eq!(
            ip_geo_ipwho(json!({"success": false, "latitude": 1, "longitude": 2})),
            None
        );
        assert_eq!(ip_geo_ipwho(json!({"latitude": "1", "longitude": 2})), None);
        assert_eq!(ip_geo_ipwho(json!(null)), None);
        assert_eq!(
            ip_geo_ipapi(json!({"error": true, "latitude": 1, "longitude": 2})),
            None
        );
        let r = ip_geo_ipapi(
            json!({"error": false, "latitude": 1, "longitude": 2, "city": "A", "region": "B"}),
        );
        assert_eq!(
            r.map(|r| (r.place, r.ip)),
            Some(("A, B".to_string(), String::new()))
        );
    }
}
