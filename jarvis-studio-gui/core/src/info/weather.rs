//! Open-Meteo forecast JSON → the spoken weather answer.

use super::fmt::{js_num, round_str};
use super::soft::{read, Soft};
use serde::Deserialize;
use serde_json::Value;

#[derive(Default, Deserialize)]
struct OpenMeteo {
    #[serde(default)]
    current: Soft<Current>,
    #[serde(default)]
    daily: Soft<Daily>,
}

#[derive(Default, Deserialize)]
struct Current {
    #[serde(default)]
    temperature_2m: Soft<f64>,
    #[serde(default)]
    relative_humidity_2m: Soft<f64>,
    #[serde(default)]
    wind_speed_10m: Soft<f64>,
    #[serde(default)]
    apparent_temperature: Soft<f64>,
}

#[derive(Default, Deserialize)]
struct Daily {
    #[serde(default)]
    time: Soft<Vec<Soft<String>>>,
    #[serde(default)]
    temperature_2m_max: Soft<Vec<Soft<f64>>>,
    #[serde(default)]
    temperature_2m_min: Soft<Vec<Soft<f64>>>,
    #[serde(default)]
    precipitation_probability_max: Soft<Vec<Soft<f64>>>,
}

/// What the shell knows that the forecast JSON doesn't. The weekday names are computed
/// by the shell (they need `Date` and the phone's locale) from the forecast's own
/// dates read at *local noon* — a bare `2026-12-03` parses as UTC midnight, which west
/// of UTC is the day before, so the third day used to be named a day early.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherFacts {
    /// The user's place label; `—` or empty means "unknown".
    #[serde(default)]
    pub place: Option<String>,
    /// `°C` or `°F`.
    pub temp_label: String,
    /// `km/h` or `mph`.
    pub wind_label: String,
    /// Spoken condition for the current weather code.
    pub current_condition: String,
    /// Spoken condition for each forecast day's code.
    #[serde(default)]
    pub daily_conditions: Vec<String>,
    /// The weekday name of each forecast day (used from the third day on).
    #[serde(default)]
    pub weekdays: Vec<String>,
    /// How many forecast days to speak.
    pub days: usize,
}

fn at(list: &Soft<Vec<Soft<f64>>>, i: usize) -> Option<f64> {
    list.get()?.get(i)?.0
}

fn current_line(cur: &Current, facts: &WeatherFacts) -> Option<String> {
    let temp = *cur.temperature_2m.get()?;
    let place = facts.place.as_deref().unwrap_or("");
    let place = if place.is_empty() || place == "—" {
        String::new()
    } else {
        format!(" in {place}")
    };
    let deg = &facts.temp_label;
    let feels = cur.apparent_temperature.get().map_or(String::new(), |f| {
        format!(" (feels like {}{deg})", round_str(*f))
    });
    let humidity = cur
        .relative_humidity_2m
        .get()
        .map_or_else(|| "—".to_string(), |h| js_num(*h));
    let wind = round_str(cur.wind_speed_10m.get().copied().unwrap_or(0.0));
    Some(format!(
        "Right now{place} it's {}{deg}{feels} and {}, humidity {humidity}%, wind {wind} {}.",
        round_str(temp),
        facts.current_condition,
        facts.wind_label,
    ))
}

fn day_label(i: usize, facts: &WeatherFacts) -> String {
    match i {
        0 => "Today".to_string(),
        1 => "Tomorrow".to_string(),
        _ => facts.weekdays.get(i).cloned().unwrap_or_default(),
    }
}

/// The spoken forecast: the current conditions, then up to `facts.days` day lines
/// ("Today: 18–26°C, clear, 10% chance of rain."). `None` when the data held nothing
/// readable (the caller says "I couldn't read the forecast").
pub fn weather_summary(data: Value, facts: &WeatherFacts) -> Option<String> {
    let data: OpenMeteo = read(data);
    let cur = data.current.or_default();
    let daily = data.daily.or_default();
    let mut parts: Vec<String> = current_line(&cur, facts).into_iter().collect();
    let dates = daily.time.get().map_or(0, Vec::len);
    for i in 0..facts.days.min(dates) {
        let cond = facts.daily_conditions.get(i).map_or("", String::as_str);
        let lo = round_str(at(&daily.temperature_2m_min, i).unwrap_or(0.0));
        let hi = round_str(at(&daily.temperature_2m_max, i).unwrap_or(0.0));
        let rain = at(&daily.precipitation_probability_max, i).map_or(String::new(), |p| {
            format!(", {}% chance of rain", js_num(p))
        });
        parts.push(format!(
            "{}: {lo}–{hi}{}, {cond}{rain}.",
            day_label(i, facts),
            facts.temp_label
        ));
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn facts() -> WeatherFacts {
        WeatherFacts {
            place: Some("Mumbai".into()),
            temp_label: "°C".into(),
            wind_label: "km/h".into(),
            current_condition: "clear".into(),
            daily_conditions: vec!["clear".into(), "rain".into(), "overcast".into()],
            weekdays: vec!["Thursday".into(), "Friday".into(), "Saturday".into()],
            days: 3,
        }
    }

    fn forecast() -> Value {
        json!({
            "current": {"temperature_2m": 24.5, "relative_humidity_2m": 60, "weather_code": 0,
                        "wind_speed_10m": 11.4, "apparent_temperature": 26.2},
            "daily": {
                "time": ["2026-12-03", "2026-12-04", "2026-12-05"],
                "temperature_2m_max": [28.4, 27.6, 25.0],
                "temperature_2m_min": [19.5, 18.0, 17.2],
                "precipitation_probability_max": [10, 70, null],
            }
        })
    }

    #[test]
    fn speaks_current_conditions_and_the_named_days() {
        assert_eq!(
            weather_summary(forecast(), &facts()).unwrap(),
            "Right now in Mumbai it's 25°C (feels like 26°C) and clear, humidity 60%, wind 11 km/h. \
             Today: 20–28°C, clear, 10% chance of rain. \
             Tomorrow: 18–28°C, rain, 70% chance of rain. \
             Saturday: 17–25°C, overcast."
        );
    }

    #[test]
    fn omits_what_the_forecast_does_not_say() {
        let data = json!({"current": {"temperature_2m": -2.5}});
        let mut f = facts();
        f.place = Some("—".into());
        assert_eq!(
            weather_summary(data, &f).unwrap(),
            "Right now it's -2°C and clear, humidity —%, wind 0 km/h."
        );
    }

    #[test]
    fn nothing_readable_is_none() {
        assert_eq!(weather_summary(json!({}), &facts()), None);
        assert_eq!(weather_summary(json!("garbage"), &facts()), None);
        assert_eq!(
            weather_summary(json!({"current": {"temperature_2m": "hot"}}), &facts()),
            None
        );
    }

    #[test]
    fn a_wrongly_typed_field_costs_only_that_field() {
        let data = json!({"current": {"temperature_2m": 20, "relative_humidity_2m": "n/a",
                                       "apparent_temperature": "x"}});
        let got = weather_summary(data, &facts()).unwrap();
        assert!(got.contains("humidity —%"));
        assert!(!got.contains("feels like"));
    }

    #[test]
    fn fahrenheit_and_missing_daily_values() {
        let mut f = facts();
        f.temp_label = "°F".into();
        f.days = 1;
        let data = json!({"daily": {"time": ["2026-12-03"]}});
        assert_eq!(weather_summary(data, &f).unwrap(), "Today: 0–0°F, clear.");
    }
}
