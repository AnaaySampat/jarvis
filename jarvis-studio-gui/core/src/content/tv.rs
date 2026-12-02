//! The pure helpers of `src/brain/remote/tv.ts`: quoting text for the TV's shell,
//! reading saved addresses and MACs, and picking an installed package. The `Tv` class,
//! the ADB calls and `runTvControl` stay in TypeScript.
//!
//! **[`shell_quote`] is security-critical** (docs/ARCHITECTURE.md §6a, "The model never
//! writes shell"): text the model chose reaches an ADB shell only through it.
//!
//! Left in TypeScript on purpose: `parseLink` (it leans on the WHATWG `URL` parser:
//! percent-decoding, dot-segments, `\` as `/`, IDNA, which `std` doesn't have and a
//! bundled copy would cost far more than this function) with the helpers that only
//! serve it (`linkSeconds`, `linkUrl`, `clock`: their numbers can be `Infinity`, which
//! JSON can't carry); the Netflix page readers (`titleNameIn`, `netflixTitleIn`,
//! `findEpisode` read a ~1 MB page, which would cross the bridge whole for one regex);
//! `sameTitle` (needs Unicode NFKD normalisation); and the `APP_NAMES` label table (also
//! read directly by the `Tv` class).

use crate::js;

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
            "line one\nline two\r\n",
            "ünï©ode 😀 \u{202e} \u{2028}",
            "''''' '",
            r"\\'\",
            "%s %d %n",
            "</script><img src=x onerror=alert(1)>",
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
}
