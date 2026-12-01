//! The private-host refusal for `read_webpage` (ARCHITECTURE §3).
//!
//! This is a security check, so it is a **byte-for-byte port** of the TypeScript
//! `isPrivateHost` — same patterns, same gaps. It is only ever fed `URL.hostname`
//! from the WHATWG parser, which has already normalised the address: `127.1`,
//! `0x7f.0.0.1`, `2130706433` and `0177.0.0.1` all arrive as `127.0.0.1`, and an IPv6
//! literal arrives bracketed and compressed (`[::ffff:127.0.0.1]` → `[::ffff:7f00:1]`).
//!
//! # Known gaps (kept for parity; reported as security findings)
//!
//! * IPv4-mapped IPv6 (`[::ffff:7f00:1]`, `[::ffff:a9fe:a9fe]` = 169.254.169.254) is
//!   **not** refused: the IPv6 rule only knows `::1` and the `fc`/`fd`/`fe80` prefixes.
//! * The unspecified address `[::]` and the rest of `fe80::/10` written `fe9…`/`fea…`/
//!   `feb…`, and site-local `fec0::/10`, are not refused.
//! * A trailing-dot FQDN (`localhost.`, `router.local.`) is not refused: the suffix and
//!   `localhost` tests don't strip the dot.
//! * Carrier-grade NAT `100.64.0.0/10`, benchmarking `198.18.0.0/15`, `192.0.0.0/24`,
//!   multicast and `255.255.255.255` are not refused.
//! * Names that merely *resolve* to a private address (`127.0.0.1.nip.io`, DNS
//!   rebinding) cannot be seen without resolving, which this layer does not do.

use crate::js;

/// Hosts on this phone or its network: never fetched (a page told to read them could
/// pull the router's admin page into the conversation). `host` is a URL hostname,
/// with or without IPv6 brackets.
pub fn is_private_host(host: &str) -> bool {
    let lowered = host.to_lowercase();
    // `.replace(/^\[|\]$/g, "")`: a leading `[` and a trailing `]`, independently.
    let h = lowered.strip_prefix('[').unwrap_or(&lowered);
    let h = h.strip_suffix(']').unwrap_or(h);
    h == "localhost"
        || js::test(r"\.(local|localhost|internal|lan|home)$", "", h)
        || js::test(
            r"^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)",
            "",
            h,
        )
        || h == "::1"
        || js::test(r"^(fc|fd|fe80)[0-9a-f]*:", "", h)
}

/// May this URL be fetched? Only `http(s)`, no private host, and no embedded
/// credentials (`user:pass@`). Every redirect hop is checked with this again.
pub fn is_public_url(protocol: &str, hostname: &str, username: &str, password: &str) -> bool {
    js::test(r"^https?:$", "", protocol)
        && !is_private_host(hostname)
        && username.is_empty()
        && password.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_the_usual_private_addresses() {
        for h in [
            "localhost",
            "LOCALHOST",
            "192.168.0.1",
            "10.2.3.4",
            "172.16.0.1",
            "172.20.0.1",
            "172.31.255.255",
            "127.0.0.1",
            "127.1",
            "0.0.0.0",
            "169.254.169.254",
            "printer.local",
            "router.home",
            "nas.lan",
            "metadata.google.internal",
            "a.localhost",
            "[::1]",
            "::1",
            "[fc00::1]",
            "[fd12:3456::1]",
            "[fe80::1]",
        ] {
            assert!(is_private_host(h), "{h} should be private");
        }
    }

    #[test]
    fn allows_public_hosts_and_the_edges_of_the_private_ranges() {
        for h in [
            "en.wikipedia.org",
            "example.com",
            "8.8.8.8",
            "172.15.0.1",
            "172.32.0.1",
            "11.0.0.1",
            "1.127.0.1",
            "128.0.0.1",
            "[2606:4700::1111]",
            "notlocal",
            "localhost.example.com",
            "local",
        ] {
            assert!(!is_private_host(h), "{h} should be public");
        }
    }

    #[test]
    fn the_url_parser_has_already_normalised_the_odd_spellings() {
        // What `new URL("http://0x7f.0.0.1/").hostname` etc. hand us.
        for h in ["127.0.0.1", "127.0.0.1", "127.0.0.1", "10.0.0.1"] {
            assert!(is_private_host(h));
        }
        // The raw spellings are NOT recognised if they ever reach this function
        // un-normalised; the caller must pass URL.hostname.
        assert!(!is_private_host("0x7f.0.0.1"));
        assert!(!is_private_host("2130706433"));
        assert!(!is_private_host("0177.0.0.1"));
        // …but the short form `127.1` still starts with `127.`.
        assert!(is_private_host("127.1"));
    }

    #[test]
    fn known_gaps_stay_exactly_as_the_typescript_had_them() {
        // Parity, not endorsement: each of these is a security finding (module docs).
        assert!(!is_private_host("[::ffff:7f00:1]")); // ::ffff:127.0.0.1
        assert!(!is_private_host("[::ffff:127.0.0.1]"));
        assert!(!is_private_host("[::ffff:a9fe:a9fe]")); // 169.254.169.254
        assert!(!is_private_host("[::]"));
        assert!(!is_private_host("[fe90::1]"));
        assert!(!is_private_host("[fec0::1]"));
        assert!(!is_private_host("localhost."));
        assert!(!is_private_host("printer.local."));
        assert!(!is_private_host("100.64.0.1"));
        assert!(!is_private_host("198.18.0.1"));
        assert!(!is_private_host("255.255.255.255"));
    }

    #[test]
    fn bracket_stripping_is_independent_at_each_end() {
        assert!(is_private_host("[::1"));
        assert!(is_private_host("::1]"));
        assert!(!is_private_host("[[::1]]"));
    }

    #[test]
    fn dollar_does_not_match_before_a_trailing_newline() {
        assert!(!is_private_host("printer.local\n"));
    }

    #[test]
    fn public_url_needs_web_protocol_public_host_and_no_credentials() {
        assert!(is_public_url("https:", "example.org", "", ""));
        assert!(is_public_url("http:", "example.org", "", ""));
        assert!(!is_public_url("file:", "", "", ""));
        assert!(!is_public_url("ftp:", "example.org", "", ""));
        assert!(!is_public_url("https:", "192.168.0.1", "", ""));
        assert!(!is_public_url("https:", "example.org", "bob", ""));
        assert!(!is_public_url("https:", "example.org", "", "pw"));
        assert!(!is_public_url("HTTPS:", "example.org", "", ""));
    }
}
