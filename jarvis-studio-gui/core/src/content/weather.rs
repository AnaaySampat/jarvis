//! WMO weather-code → (text, glyph), and which unit a region reads. Port of
//! `src/brain/wmoCodes.ts` (itself a port of weather.py's `_WMO` table).

use serde::Serialize;

/// `(text, glyph)` for the codes Open-Meteo reports.
const WMO: &[(i64, &str, &str)] = &[
    (0, "clear", "☀"),
    (1, "mainly clear", "🌤"),
    (2, "partly cloudy", "⛅"),
    (3, "overcast", "☁"),
    (45, "fog", "🌫"),
    (48, "rime fog", "🌫"),
    (51, "light drizzle", "🌦"),
    (53, "drizzle", "🌦"),
    (55, "dense drizzle", "🌧"),
    (61, "light rain", "🌦"),
    (63, "rain", "🌧"),
    (65, "heavy rain", "🌧"),
    (66, "freezing rain", "🌧"),
    (67, "freezing rain", "🌧"),
    (71, "light snow", "🌨"),
    (73, "snow", "🌨"),
    (75, "heavy snow", "❄"),
    (77, "snow grains", "🌨"),
    (80, "showers", "🌦"),
    (81, "showers", "🌧"),
    (82, "violent showers", "⛈"),
    (85, "snow showers", "🌨"),
    (86, "snow showers", "🌨"),
    (95, "thunderstorm", "⛈"),
    (96, "thunderstorm", "⛈"),
    (99, "thunderstorm", "⛈"),
];

/// `(text, glyph)` for a WMO weather code, or a placeholder pair if unknown. `code` is
/// the caller's `Number(code)`: `None` for NaN or infinity, which JSON cannot carry.
pub fn wmo(code: Option<f64>) -> (&'static str, &'static str) {
    let known = code
        .filter(|n| n.is_finite() && n.fract() == 0.0)
        // Exactly integral and far inside i64, so the cast loses nothing.
        .map(|n| n as i64)
        .and_then(|n| WMO.iter().find(|(c, _, _)| *c == n));
    known.map_or(("—", "•"), |(_, text, glyph)| (text, glyph))
}

/// Regions whose road signs are in mph (plus US territories and the Crown dependencies).
/// Everywhere else reads wind in km/h.
const MPH_REGIONS: &[&str] = &[
    "US", "GB", "LR", "MM", "PR", "GU", "VI", "AS", "MP", "IM", "JE", "GG",
];

/// Regions that read temperatures in Fahrenheit.
const FAHRENHEIT_REGIONS: &[&str] = &[
    "US", "PR", "GU", "VI", "AS", "MP", "LR", "BS", "BZ", "KY", "PW", "FM", "MH",
];

/// Open-Meteo's `temperature_unit` and the label to print.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TempUnit {
    pub param: &'static str,
    pub label: &'static str,
}

/// Open-Meteo's `wind_speed_unit` and the label to print.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WindUnit {
    pub param: &'static str,
    pub label: &'static str,
}

fn in_region(list: &[&str], region: Option<&str>) -> bool {
    region.is_some_and(|r| list.contains(&r))
}

/// The temperature unit for a locale's region (`None`: no or malformed locale).
pub fn temp_unit(region: Option<&str>) -> TempUnit {
    if in_region(FAHRENHEIT_REGIONS, region) {
        TempUnit {
            param: "fahrenheit",
            label: "°F",
        }
    } else {
        TempUnit {
            param: "celsius",
            label: "°C",
        }
    }
}

/// The wind unit for a locale's region. A locale without a region ("en") gets km/h:
/// most of the world, and the phone's own locale (en-IN) always carries one.
pub fn wind_unit(region: Option<&str>) -> WindUnit {
    if in_region(MPH_REGIONS, region) {
        WindUnit {
            param: "mph",
            label: "mph",
        }
    } else {
        WindUnit {
            param: "kmh",
            label: "km/h",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_map_and_unknowns_get_a_placeholder() {
        assert_eq!(wmo(Some(0.0)), ("clear", "☀"));
        assert_eq!(wmo(Some(63.0)), ("rain", "🌧"));
        assert_eq!(wmo(Some(-0.0)), ("clear", "☀"));
        assert_eq!(wmo(Some(4.0)), ("—", "•"));
        assert_eq!(wmo(Some(63.5)), ("—", "•"));
        assert_eq!(wmo(Some(-1.0)), ("—", "•"));
        assert_eq!(wmo(None), ("—", "•"));
    }

    #[test]
    fn units_follow_the_region() {
        assert_eq!(wind_unit(Some("US")).param, "mph");
        assert_eq!(wind_unit(Some("GB")).label, "mph");
        assert_eq!(wind_unit(Some("IN")).label, "km/h");
        assert_eq!(wind_unit(None).param, "kmh");
        assert_eq!(temp_unit(Some("US")).label, "°F");
        assert_eq!(temp_unit(Some("MH")).param, "fahrenheit");
        assert_eq!(temp_unit(Some("GB")).param, "celsius");
        assert_eq!(temp_unit(None).label, "°C");
    }
}
