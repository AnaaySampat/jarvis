//! The pure helpers of `src/brain/remote/tv.ts`: quoting text for the TV's shell,
//! reading addresses, MACs and share links, and picking titles and episodes out of
//! Netflix's page data. The `Tv` class, the ADB calls and `runTvControl` stay in
//! TypeScript.
//!
//! **[`shell_quote`] is security-critical** (docs/ARCHITECTURE.md §6a, "The model never
//! writes shell"): text the model chose reaches an ADB shell only through it.
//!
//! Left in TypeScript on purpose: `parseLink` (it leans on the WHATWG `URL` parser:
//! percent-decoding, dot-segments, `\` as `/`, IDNA, which `std` doesn't have and a
//! bundled copy would cost far more than this function), `sameTitle` (needs Unicode
//! NFKD normalisation, likewise) and the `APP_NAMES` label table (also read directly by
//! the `Tv` class).

use crate::js;
use regex::Captures;
use serde::{Deserialize, Serialize};

/// POSIX single-quoting: the only safe way to put any text into a TV shell command.
///
/// Inside single quotes the shell interprets nothing (no `$()`, backticks, `\`, `;`,
/// newlines or globs), so the one character that needs handling is `'` itself: close
/// the quote, add an escaped quote, reopen (`'\''`). A NUL byte is passed through like
/// any other byte; the TV's `sh` would truncate its command line there, which can only
/// shorten the command, never add one.
pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The TV's addresses in a saved host (`"192.168.1.20, 100.101.1.2"`), in order.
pub fn tv_addresses(host: &str) -> Vec<String> {
    let valid = js::re(r"^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$", "");
    let mut out: Vec<String> = Vec::new();
    for part in js::re(r"[,;\s]+", "").split(host) {
        if valid.is_match(part) && !out.iter().any(|o| o == part) {
            out.push(part.to_owned());
        }
    }
    out
}

/// `"AA-BB-CC-DD-EE-FF"` / `"aabbccddeeff"` → `"aa:bb:cc:dd:ee:ff"`; `""` if it isn't
/// one (or is the all-zero or broadcast address).
pub fn norm_mac(raw: &str) -> String {
    let hex = js::trim(raw).to_lowercase();
    let pair = "([0-9a-f]{2})";
    let sep = "[:-]?";
    let pattern = format!("^{pair}{sep}{pair}{sep}{pair}{sep}{pair}{sep}{pair}{sep}{pair}$");
    let mac = js::re(&pattern, "")
        .captures(&hex)
        .map(|c| {
            (1..=6)
                .filter_map(|i| c.get(i).map(|m| m.as_str()))
                .collect::<Vec<_>>()
                .join(":")
        })
        .unwrap_or_default();
    if mac == "00:00:00:00:00:00" || mac == "ff:ff:ff:ff:ff:ff" {
        String::new()
    } else {
        mac
    }
}

/// The MAC of the TV's connected interface, from its `ip -o link`: Ethernet if it's
/// plugged in, else Wi-Fi. `""` if none is up.
pub fn mac_from_ip_link(text: &str) -> String {
    let line_re = js::re(
        r"^\d+:\s*([\w.@-]+):\s*<([^>]*)>.*?link\/ether\s+([0-9a-f:]{17})",
        "",
    );
    // Insertion-ordered, a repeated interface keeping its first place (a JS Map).
    let mut up: Vec<(String, String)> = Vec::new();
    for line in text.split('\n') {
        let Some(m) = line_re.captures(js::trim(line)) else {
            continue;
        };
        let (Some(name), Some(flags), Some(raw_mac)) = (m.get(1), m.get(2), m.get(3)) else {
            continue;
        };
        let flags: Vec<&str> = flags.as_str().split(',').collect();
        let mac = norm_mac(raw_mac.as_str());
        if flags.contains(&"UP") && flags.contains(&"LOWER_UP") && !mac.is_empty() {
            let name = name.as_str().split('@').next().unwrap_or("").to_owned();
            match up.iter_mut().find(|(n, _)| *n == name) {
                Some(entry) => entry.1 = mac,
                None => up.push((name, mac)),
            }
        }
    }
    for prefix in ["eth", "wlan"] {
        if let Some((_, mac)) = up.iter().find(|(name, _)| name.starts_with(prefix)) {
            return mac.clone();
        }
    }
    up.first().map(|(_, mac)| mac.clone()).unwrap_or_default()
}

/// `"90"`, `"90s"`, `"1m30s"`, `"1h2m3s"` → seconds (YouTube's `t=` / `start=`).
pub fn link_seconds(raw: &str) -> f64 {
    let t = js::trim(raw).to_lowercase();
    if js::test(r"^\d+$", "", &t) {
        return t.parse().unwrap_or(0.0);
    }
    let Some(m) = js::re(r"^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$", "").captures(&t) else {
        return 0.0;
    };
    let part = |i: usize| m.get(i).map(|g| g.as_str());
    if part(1).is_none() && part(2).is_none() && part(3).is_none() {
        return 0.0;
    }
    let n = |i: usize| part(i).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
    n(1) * 3600.0 + n(2) * 60.0 + n(3)
}

/// A link `parseLink` accepted (TypeScript's `MediaLink`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "service", rename_all = "lowercase")]
pub enum MediaLink {
    Youtube { id: String, t: f64 },
    Netflix { kind: String, id: String },
}

/// A number the way JavaScript prints it, for the whole numbers this module handles.
fn js_number(n: f64) -> String {
    if n.is_finite() && n.fract() == 0.0 && n.abs() < 1e21 {
        // Whole and below 1e21, which i128 holds exactly.
        format!("{}", n as i128)
    } else {
        format!("{n}")
    }
}

/// The link rebuilt from what `parseLink` accepted, so nothing else in a shared text
/// survives.
pub fn link_url(link: &MediaLink) -> String {
    match link {
        MediaLink::Youtube { id, t } => {
            let start = if *t != 0.0 && !t.is_nan() {
                format!("?t={}", js_number(*t))
            } else {
                String::new()
            };
            format!("https://youtu.be/{id}{start}")
        }
        MediaLink::Netflix { kind, id } => format!("https://www.netflix.com/{kind}/{id}"),
    }
}

/// `m:ss`, or `h:mm:ss` from an hour up: a position as the TV's answer reads it.
pub fn clock(seconds: f64) -> String {
    let h = (seconds / 3600.0).floor();
    let m = ((seconds % 3600.0) / 60.0).floor();
    let s = (seconds % 60.0).floor();
    let minutes = if h != 0.0 {
        format!("{:0>2}", js_number(m))
    } else {
        js_number(m)
    };
    let hours = if h != 0.0 {
        format!("{}:", js_number(h))
    } else {
        String::new()
    };
    format!("{hours}{minutes}:{:0>2}", js_number(s))
}

/// An Android package name: letters, digits, `_` and `.`.
pub fn is_package(s: &str) -> bool {
    js::test(r"^[A-Za-z0-9_.]+$", "", s)
}

/// Lower-case letters and digits only.
fn alnum(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        .collect()
}

/// The installed package whose name best matches an app name: from `pm list packages`
/// output, the valid package names that contain `key` (an `alnum`-ed app name), the
/// shortest first. One call for the whole list instead of one per line.
pub fn resolve_package(listing: &str, key: &str) -> Option<String> {
    let mut matches: Vec<&str> = listing
        .split('\n')
        .map(|l| js::trim(l.strip_prefix("package:").unwrap_or(l)))
        .filter(|p| is_package(p) && alnum(p).contains(key))
        .collect();
    // Stable, like Array.prototype.sort: equal lengths keep the TV's order.
    matches.sort_by_key(|p| p.len());
    matches.first().map(|p| (*p).to_owned())
}

/// A JSON string literal's body: no unescaped quote.
const JS_STR: &str = r#""((?:[^"\\]|\\.)*)""#;

/// The page's data is a JS literal: `\x20`-style escapes, then `\"` and friends.
pub fn js_unescape(s: &str) -> String {
    let hexed = js::re(r"\\x([0-9A-Fa-f]{2})", "g").replace_all(s, |c: &Captures| {
        c.get(1)
            .and_then(|h| u8::from_str_radix(h.as_str(), 16).ok())
            .map(char::from)
            .map(String::from)
            .unwrap_or_default()
    });
    js::re(r"\\(.)", "g")
        .replace_all(&hexed, "${1}")
        .into_owned()
}

/// A Netflix title found in a page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Title {
    pub id: String,
    pub name: String,
}

/// Run `anchored` (a pattern starting with `^`) at each place `literal` occurs in
/// `html`, in order. The page is ~1 MB: searching for the literal first, as a regex
/// engine with a literal prefix does, keeps a scan to a few milliseconds.
fn at_literal<'a>(
    html: &'a str,
    literal: &'a str,
    anchored: &regex::Regex,
) -> impl Iterator<Item = (usize, Captures<'a>)> {
    let anchored = anchored.clone();
    html.match_indices(literal).filter_map(move |(at, _)| {
        let caps = anchored.captures(html.get(at..)?)?;
        Some((at, caps))
    })
}

/// Search may return a season ID. Netflix's page identifies its parent series;
/// require one unambiguous parent and its own Show/Movie title evidence.
pub fn netflix_title_in(html: &str, id: &str) -> Option<Title> {
    if let Some(name) = title_name_in(html, id) {
        return Some(Title {
            id: id.to_owned(),
            name,
        });
    }
    let anchored = js::re(r#"^"topLevelVideoId":(\d{5,10})\b"#, "");
    let mut parents: Vec<String> = Vec::new();
    for (_, caps) in at_literal(html, "\"topLevelVideoId\":", &anchored) {
        let parent = caps.get(1)?.as_str().to_owned();
        if !parents.contains(&parent) {
            parents.push(parent);
        }
    }
    let [parent] = parents.as_slice() else {
        return None;
    };
    let name = title_name_in(html, parent)?;
    Some(Title {
        id: parent.clone(),
        name,
    })
}

/// Measured 2026-10-11 (from the PC, same native HTTP client kind as the phone's):
/// `<title>` is just "Netflix" and the name sits in the embedded data near the END of
/// the page, as `"__typename":"Show"/"Movie","title":…,"videoId":<id>`. The Sept 2026
/// shape, "Watch X | Netflix" in `<title>`, is kept as the fallback.
pub fn title_name_in(html: &str, id: &str) -> Option<String> {
    // The id is matched literally (TypeScript spliced it into the pattern as written;
    // Netflix ids are digits, where the two agree).
    let pattern = format!(
        r#"^"__typename":"(?:Show|Movie)","title":{JS_STR},"videoId":{}\b"#,
        regex::escape(id)
    );
    if let Ok(anchored) = js::try_re(&pattern, "") {
        if let Some((_, caps)) = at_literal(html, "\"__typename\":\"", &anchored).next() {
            let name = js_unescape(caps.get(1).map_or("", |m| m.as_str()));
            let name = js::trim(&name);
            return (!name.is_empty()).then(|| name.to_owned());
        }
    }
    let raw = first_title_tag(html);
    let named = raw
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#x27;", "'")
        .replace("&#39;", "'");
    let named = js::re(r"^Watch\s+", "i").replace(&named, "");
    let named = js::re(r"\s*\|\s*Netflix.*$", "i").replace(&named, "");
    let name = js::trim(&named);
    (!name.is_empty() && name.to_lowercase() != "netflix").then(|| name.to_owned())
}

/// The text of the page's first `<title>` element, `""` if it has none.
fn first_title_tag(html: &str) -> String {
    // ASCII lower-casing keeps every byte offset, so positions found in the copy index
    // the original.
    let lower = html.to_ascii_lowercase();
    let anchored = js::re(r"^<title[^>]*>([^<]*)<\/title>", "i");
    lower
        .match_indices("<title")
        .find_map(|(at, _)| anchored.captures(html.get(at..)?))
        .and_then(|c| c.get(1).map(|m| m.as_str().to_owned()))
        .unwrap_or_default()
}

/// An episode found in a page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Episode {
    pub id: String,
    pub title: String,
}

/// `n - 1` as an array index (`arr[n - 1]` in JavaScript): none for a fraction,
/// negative or non-finite number.
fn index_before(n: f64) -> Option<usize> {
    let i = n - 1.0;
    (i.is_finite() && i >= 0.0 && i.fract() == 0.0).then_some(i as usize)
}

/// The first `units` UTF-16 units of `s` (a character that would straddle the end is
/// left out).
fn take_utf16(s: &str, units: usize) -> &str {
    let mut used = 0;
    for (at, c) in s.char_indices() {
        used += c.len_utf16();
        if used > units {
            return s.get(..at).unwrap_or("");
        }
    }
    s
}

/// Page shape measured 2026-10-11: `"__typename":"SeasonsConnection"` → each
/// `{"node":{"__typename":"Season","episodes":{…[{"node":{"__typename":"Episode",
/// "videoId":N,"number":1,…,"title":…}}…]}}}` in page order, with no season number
/// label. A recommendations tail follows the last season, so a list ends where
/// `number` breaks the 1, 2, 3… run.
fn find_episode_nested(html: &str, season: f64, episode: f64) -> Option<Episode> {
    let start = html.find("\"__typename\":\"SeasonsConnection\"")?;
    let tail = html.get(start..)?;
    let part = *tail
        .split("\"__typename\":\"Season\",\"episodes\"")
        .skip(1)
        .collect::<Vec<_>>()
        .get(index_before(season)?)?;
    if part.is_empty() {
        return None;
    }
    let anchored = js::re(
        r#"^"__typename":"Episode","videoId":(\d+),"number":(\d+)"#,
        "",
    );
    let mut expected = 1.0;
    for (at, caps) in at_literal(part, "\"__typename\":\"Episode\",\"videoId\":", &anchored) {
        let number: f64 = caps.get(2)?.as_str().parse().ok()?;
        if number != expected {
            break;
        }
        if expected == episode {
            let after = at + caps.get(0)?.end();
            let window = take_utf16(part.get(after..)?, 6000);
            let title = js::re(&format!(r#""title":{JS_STR}"#), "")
                .captures(window)
                .map(|t| js_unescape(t.get(1).map_or("", |m| m.as_str())))
                .unwrap_or_default();
            return Some(Episode {
                id: caps.get(1)?.as_str().to_owned(),
                title,
            });
        }
        expected += 1.0;
    }
    None
}

/// A season of the Sept 2026 page shape.
struct LabelledSeason {
    /// The number in its `"Season N"` label, if it has one.
    label: Option<f64>,
    episodes: Vec<String>,
}

fn labelled_seasons(html: &str) -> Vec<LabelledSeason> {
    let literal = "\"__typename\":\"Season\",\"videoId\":";
    let anchored = js::re(
        r#"^"__typename":"Season","videoId":\d+([\s\S]*?)"edges":\[([^\]]*)\]"#,
        "",
    );
    let label_re = js::re(r#""Season (\d+)""#, "");
    let episode_re = js::re(r#"Episode:\{\\*"videoId\\*":(\d+)\}"#, "g");
    let mut seasons = Vec::new();
    let mut pos = 0;
    while let Some(found) = html.get(pos..).and_then(|rest| rest.find(literal)) {
        let at = pos + found;
        let Some(caps) = html.get(at..).and_then(|rest| anchored.captures(rest)) else {
            pos = at + 1;
            continue;
        };
        let (Some(whole), Some(between), Some(edges)) = (caps.get(0), caps.get(1), caps.get(2))
        else {
            break;
        };
        seasons.push(LabelledSeason {
            label: label_re
                .captures(between.as_str())
                .and_then(|l| l.get(1))
                .and_then(|l| l.as_str().parse().ok()),
            episodes: episode_re
                .captures_iter(edges.as_str())
                .filter_map(|e| e.get(1).map(|m| m.as_str().to_owned()))
                .collect(),
        });
        pos = at + whole.end();
    }
    seasons
}

/// A show's season/episode → the episode's Netflix id and title, from the show's
/// public page. The current page shape first ([`find_episode_nested`]); then the
/// Sept 2026 one, where each Season is labelled "Season N" and lists its episodes' ids
/// in order. `None` for a season or episode that isn't there (or isn't a number).
pub fn find_episode(html: &str, season: Option<f64>, episode: Option<f64>) -> Option<Episode> {
    let (season, episode) = (season?, episode?);
    if let Some(nested) = find_episode_nested(html, season, episode) {
        return Some(nested);
    }
    let seasons = labelled_seasons(html);
    // Shows labelled "Part"/"Volume" instead of "Season" fall back to page order.
    let chosen = seasons
        .iter()
        .find(|s| s.label == Some(season))
        .or_else(|| {
            let any_label = seasons.iter().any(|s| s.label.is_some_and(|l| l != 0.0));
            if any_label {
                None
            } else {
                index_before(season).and_then(|i| seasons.get(i))
            }
        });
    let id = chosen?.episodes.get(index_before(episode)?)?;
    let literal = format!("\"__typename\":\"Episode\",\"videoId\":{id},\"title\":\"");
    let title_re = js::re(r#"^((?:[^"\\]|\\.)*)""#, "");
    let title = html
        .match_indices(&literal)
        .find_map(|(at, _)| {
            let rest = html.get(at + literal.len()..)?;
            title_re.captures(rest)
        })
        .and_then(|c| c.get(1).map(|m| m.as_str().to_owned()))
        .unwrap_or_default();
    Some(Episode {
        id: id.clone(),
        title: js::re(r"\\(.)", "g")
            .replace_all(&title, "${1}")
            .into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_neutralises_every_shell_metacharacter() {
        assert_eq!(shell_quote("it's"), r"'it'\''s'");
        assert_eq!(shell_quote(""), "''");
        // Everything below stays inside one single-quoted word: the only quote
        // characters in the output are the outer pair and the '\'' joins.
        let hostile = [
            "'; rm -rf / #",
            "$(reboot)",
            "`reboot`",
            "a\nb; reboot",
            "a\r\nb",
            "\"; reboot; \"",
            "\\'; reboot; '",
            "''''",
            "$HOME ${IFS} *?[]{}<>|&;()!~",
            "tab\there",
            "nul\0byte",
            "ünï©ode 😀",
        ];
        for text in hostile {
            let quoted = shell_quote(text);
            assert!(
                quoted.starts_with('\'') && quoted.ends_with('\''),
                "{text:?}"
            );
            // Undo the quoting the way sh reads it: no unquoted character survives.
            let inner = quoted.get(1..quoted.len() - 1).unwrap_or("");
            let unquoted = inner.replace(r"'\''", "'");
            assert_eq!(unquoted, text, "{text:?} did not round-trip");
            // After removing the join sequences, no quote may be left inside.
            assert!(
                !inner.replace(r"'\''", "").contains('\''),
                "{text:?} leaks a quote"
            );
        }
    }

    /// The real thing: what `sh` makes of the quoted text is exactly the text.
    #[cfg(unix)]
    #[test]
    fn a_real_shell_reads_back_exactly_the_text() {
        let texts = [
            "plain",
            "it's",
            "$(echo pwned)",
            "`echo pwned`",
            "a\nb; echo pwned",
            "\"; echo pwned; \"",
            "\\'; echo pwned; '",
            "$HOME ${IFS} * ? [a] {b,c} <x >y |z &w ;v (u) !t ~",
            "  leading and trailing  ",
            "-n",
        ];
        for text in texts {
            let script = format!("printf %s {}", shell_quote(text));
            let out = std::process::Command::new("sh")
                .arg("-c")
                .arg(&script)
                .output();
            assert_eq!(
                out.map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
                    .ok()
                    .as_deref(),
                Some(text),
                "{script}"
            );
        }
    }

    #[test]
    fn addresses_are_split_validated_and_unique() {
        assert_eq!(
            tv_addresses("192.168.1.20, 100.101.1.2;tv.local:5555 192.168.1.20"),
            ["192.168.1.20", "100.101.1.2", "tv.local:5555"]
        );
        assert!(tv_addresses("").is_empty());
        assert!(tv_addresses("host!, $(x), ;").is_empty());
        assert_eq!(tv_addresses(" 10.0.0.2 "), ["10.0.0.2"]);
        assert!(tv_addresses("10.0.0.2:123456").is_empty());
    }

    #[test]
    fn macs_are_normalised() {
        assert_eq!(norm_mac("AA-BB-CC-DD-EE-FF"), "aa:bb:cc:dd:ee:ff");
        assert_eq!(norm_mac(" aabbccddeeff "), "aa:bb:cc:dd:ee:ff");
        assert_eq!(norm_mac("ff:ff:ff:ff:ff:ff"), "");
        assert_eq!(norm_mac("00:00:00:00:00:00"), "");
        assert_eq!(norm_mac("zz:bb:cc:dd:ee:ff"), "");
        assert_eq!(norm_mac("aa:bb:cc:dd:ee"), "");
    }

    #[test]
    fn the_connected_interface_wins() {
        let link = [
            "1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 link/loopback 00:00:00:00:00:00",
            "3: wlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 link/ether 11:22:33:44:55:66 brd ff:ff:ff:ff:ff:ff",
            "4: eth0: <NO-CARRIER,BROADCAST,MULTICAST,UP> mtu 1500 link/ether aa:bb:cc:dd:ee:ff brd ff:ff:ff:ff:ff:ff",
        ]
        .join("\n");
        assert_eq!(mac_from_ip_link(&link), "11:22:33:44:55:66");
        let plugged = link.replace("<NO-CARRIER,BROADCAST,MULTICAST,UP>", "<UP,LOWER_UP>");
        assert_eq!(mac_from_ip_link(&plugged), "aa:bb:cc:dd:ee:ff");
        assert_eq!(mac_from_ip_link(""), "");
        let other = "5: usb0@if2: <UP,LOWER_UP> mtu 1 link/ether 01:02:03:04:05:06 brd x";
        assert_eq!(mac_from_ip_link(other), "01:02:03:04:05:06");
    }

    #[test]
    fn link_times_and_urls() {
        assert_eq!(link_seconds("90"), 90.0);
        assert_eq!(link_seconds("90s"), 90.0);
        assert_eq!(link_seconds("1m30s"), 90.0);
        assert_eq!(link_seconds("1H2m3S"), 3723.0);
        assert_eq!(link_seconds(""), 0.0);
        assert_eq!(link_seconds("soon"), 0.0);
        let yt = MediaLink::Youtube {
            id: "dQw4w9WgXcQ".into(),
            t: 90.0,
        };
        assert_eq!(link_url(&yt), "https://youtu.be/dQw4w9WgXcQ?t=90");
        let plain = MediaLink::Youtube {
            id: "dQw4w9WgXcQ".into(),
            t: 0.0,
        };
        assert_eq!(link_url(&plain), "https://youtu.be/dQw4w9WgXcQ");
        let nf = MediaLink::Netflix {
            kind: "watch".into(),
            id: "80100172".into(),
        };
        assert_eq!(link_url(&nf), "https://www.netflix.com/watch/80100172");
    }

    #[test]
    fn clocks() {
        assert_eq!(clock(0.0), "0:00");
        assert_eq!(clock(65.0), "1:05");
        assert_eq!(clock(600.0), "10:00");
        assert_eq!(clock(3600.0), "1:00:00");
        assert_eq!(clock(3723.0), "1:02:03");
        assert_eq!(clock(59.9), "0:59");
    }

    #[test]
    fn packages_resolve_to_the_shortest_match() {
        let listing = "package:com.netflix.ninja\r\npackage:com.netflix.mediaclient.x\npackage:bad name\npackage:com.spotify.tv.android\n";
        assert_eq!(
            resolve_package(listing, "netflix").as_deref(),
            Some("com.netflix.ninja")
        );
        assert_eq!(resolve_package(listing, "nothing"), None);
        assert!(is_package("com.a_b.C1"));
        assert!(!is_package("a b"));
        assert!(!is_package("a;b"));
        assert!(!is_package(""));
    }

    #[test]
    fn netflix_titles_need_unambiguous_evidence() {
        let series = r#""__typename":"Show","title":"A\x20Series","videoId":80057281"#;
        let page = format!(r#""metadata":{{"topLevelVideoId":80057281}},{series}"#);
        let a_series = Some(Title {
            id: "80057281".into(),
            name: "A Series".into(),
        });
        assert_eq!(netflix_title_in(&page, "81297917"), a_series);
        assert_eq!(netflix_title_in(series, "80057281"), a_series);
        assert_eq!(netflix_title_in(series, "81297917"), None);
        let two = format!(r#"{page},"topLevelVideoId":80123456"#);
        assert_eq!(netflix_title_in(&two, "81297917"), None);
        let no_name = r#""topLevelVideoId":80057281,<title>Netflix</title>"#;
        assert_eq!(netflix_title_in(no_name, "81297917"), None);
    }

    #[test]
    fn title_names_from_data_or_the_title_tag() {
        let page = r#""__typename":"Show","title":"Stranger\x20Things","videoId":80057281,"x":1"#;
        assert_eq!(
            title_name_in(page, "80057281").as_deref(),
            Some("Stranger Things")
        );
        assert_eq!(title_name_in(page, "8005728"), None);
        assert_eq!(
            title_name_in("<title>Watch Dark | Netflix Official Site</title>", "1").as_deref(),
            Some("Dark")
        );
        assert_eq!(
            title_name_in("<TITLE>Watch Tom &amp; Jerry | Netflix</TITLE>", "1").as_deref(),
            Some("Tom & Jerry")
        );
        assert_eq!(title_name_in("<title>Netflix</title>", "1"), None);
        // An empty name in the data is final: the title tag isn't consulted.
        let empty = r#""__typename":"Movie","title":"","videoId":7<title>Watch X</title>"#;
        assert_eq!(title_name_in(empty, "7"), None);
    }

    #[test]
    fn escapes_in_page_data() {
        assert_eq!(
            js_unescape(r#"Two\x21 \"quoted\" a\\b"#),
            r#"Two! "quoted" a\b"#
        );
        assert_eq!(js_unescape(r"\x5cx41"), "x41");
    }

    #[test]
    fn episodes_in_the_sept_2026_shape() {
        let page = r#""Season:{\\"videoId\\":1}":{"__typename":"Season","videoId":1,"numberLabelV2({\\"label\\":\\"LONG\\"})":"Season 1","episodes":{"__typename":"EpisodesConnection","edges":[{"node":{"__ref":"Episode:{\\"videoId\\":11}"}},{"node":{"__ref":"Episode:{\\"videoId\\":12}"}}]}},"Season:{\\"videoId\\":2}":{"__typename":"Season","videoId":2,"numberLabelV2({\\"label\\":\\"LONG\\"})":"Season 2","episodes":{"__typename":"EpisodesConnection","edges":[{"node":{"__ref":"Episode:{\\"videoId\\":21}"}}]}},"Episode:{\\"videoId\\":12}":{"__typename":"Episode","videoId":12,"title":"Chapter Two: The Weirdo on Maple Street","number":2}"#;
        let ep = |id: &str, title: &str| {
            Some(Episode {
                id: id.into(),
                title: title.into(),
            })
        };
        assert_eq!(
            find_episode(page, Some(1.0), Some(2.0)),
            ep("12", "Chapter Two: The Weirdo on Maple Street")
        );
        assert_eq!(find_episode(page, Some(2.0), Some(1.0)), ep("21", ""));
        assert_eq!(find_episode(page, Some(2.0), Some(2.0)), None);
        assert_eq!(find_episode(page, Some(3.0), Some(1.0)), None);
        assert_eq!(find_episode(page, None, Some(1.0)), None);
        assert_eq!(find_episode(page, Some(1.5), Some(1.0)), None);
    }

    #[test]
    fn episodes_in_the_oct_2026_shape() {
        let ep = |vid: u32, n: u32, title: &str| {
            format!(
                r#"{{"__typename":"EpisodeEdge","node":{{"__typename":"Episode","videoId":{vid},"number":{n},"runtimeSec":1,"shortSynopsis":"x","title":"{title}"}}}}"#
            )
        };
        let season = |eps: String, title: &str| {
            format!(
                r#"{{"node":{{"__typename":"Season","episodes":{{"edges":[{eps}]}},"title":"{title}"}}}}"#
            )
        };
        let page = format!(
            r#""__typename":"Show","title":"Stranger\x20Things","videoId":80057281,"seasons":{{"__typename":"SeasonsConnection","edges":[{},{}]}},"more":[{}]"#,
            season(
                format!("{},{}", ep(11, 1, "One"), ep(12, 2, r"Two\x21")),
                r"Stranger\x20Things"
            ),
            season(ep(21, 1, "Uno"), r"Stranger\x20Things\x202"),
            ep(99, 7, "Other show"),
        );
        let found = |season: f64, episode: f64| find_episode(&page, Some(season), Some(episode));
        assert_eq!(
            found(1.0, 2.0),
            Some(Episode {
                id: "12".into(),
                title: "Two!".into()
            })
        );
        assert_eq!(
            found(2.0, 1.0),
            Some(Episode {
                id: "21".into(),
                title: "Uno".into()
            })
        );
        assert_eq!(found(2.0, 2.0), None);
        assert_eq!(found(3.0, 1.0), None);
        assert_eq!(found(0.0, 1.0), None);
    }
}
