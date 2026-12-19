//! The private-host refusal for `read_webpage` (ARCHITECTURE §3, docs/SECURITY.md).
//!
//! `read_webpage` fetches URLs a model chose, possibly because a page told it to. A host
//! on this phone or its network must never be fetched: the answer would pull a router's
//! admin page, a local service or a cloud metadata endpoint into the conversation.
//!
//! It is fed `URL.hostname` from the WHATWG parser, which has already normalised IPv4
//! spellings (`127.1`, `0x7f.0.0.1`, `2130706433`, `0177.0.0.1` all arrive as
//! `127.0.0.1`) and compresses IPv6 (`[::ffff:127.0.0.1]` → `[::ffff:7f00:1]`). Literal
//! addresses are parsed with `std::net` and judged by range, so every spelling of an
//! address gets the same verdict; names are judged by their suffix.
//!
//! Ported from TypeScript on 2026-12-01, then widened: the TS prefix patterns let
//! through IPv4-mapped IPv6 (`[::ffff:7f00:1]`, `[::ffff:a9fe:a9fe]` = 169.254.169.254),
//! `[::]`, most of `fe80::/10`, `fec0::/10`, trailing-dot names (`localhost.`),
//! carrier-grade NAT `100.64.0.0/10` (Tailscale), `198.18.0.0/15`, `192.0.0.0/24`,
//! multicast and broadcast.
//!
//! Not covered, by design of this layer: a public *name* that resolves to a private
//! address (`192-168-1-1.nip.io`, DNS rebinding). Nothing here resolves names. So
//! [`is_public_url`] also takes only the scheme's own port: the phone's HTTP scope allows
//! any port since 2026-12-17 (MCP servers), and the services worth reaching that way (a
//! router's admin page, Home Assistant) mostly sit on one.

use crate::js;
use std::net::{Ipv4Addr, Ipv6Addr};

/// Hosts on this phone or its network: never fetched. `host` is a URL hostname, with
/// or without IPv6 brackets.
pub fn is_private_host(host: &str) -> bool {
    let lowered = host.to_lowercase();
    // A leading `[` and a trailing `]`, independently (as the TS `.replace` did).
    let h = lowered.strip_prefix('[').unwrap_or(&lowered);
    let h = h.strip_suffix(']').unwrap_or(h);
    // `localhost.` and `printer.local.` are the same hosts as without the root dot.
    let h = h.strip_suffix('.').unwrap_or(h);
    if let Ok(v4) = h.parse::<Ipv4Addr>() {
        return private_v4(v4);
    }
    if let Ok(v6) = h.parse::<Ipv6Addr>() {
        return private_v6(v6);
    }
    h.is_empty()
        || h == "localhost"
        || js::test(r"\.(local|localhost|internal|lan|home)$", "", h)
        // Not a literal std accepts, but shaped like a private one (e.g. a short form
        // such as `127.1` that reached here un-normalised): refuse, as before.
        || js::test(
            r"^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)",
            "",
            h,
        )
        || js::test(r"^(fc|fd|fe[89ab])[0-9a-f]*:", "", h)
}

/// Every IPv4 range that isn't the public internet.
fn private_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    ip.is_private() // 10/8, 172.16/12, 192.168/16
        || ip.is_loopback() // 127/8
        || ip.is_link_local() // 169.254/16, incl. cloud metadata
        || ip.is_broadcast()
        || ip.is_multicast() // 224/4
        || a == 0 // "this network", incl. 0.0.0.0
        || (a == 100 && (64..=127).contains(&b)) // carrier-grade NAT, Tailscale
        || (a == 198 && (b == 18 || b == 19)) // benchmarking
        || (a == 192 && b == 0 && c == 0) // IETF protocol assignments
        || a >= 240 // reserved
}

/// Every IPv6 range that isn't the public internet, and any embedded IPv4 judged as IPv4.
fn private_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return private_v4(v4); // ::ffff:a.b.c.d
    }
    let seg = ip.segments();
    let first = seg[0];
    // ::a.b.c.d (deprecated IPv4-compatible) and NAT64 64:ff9b::a.b.c.d embed IPv4 too.
    let embedded =
        |hi: u16, lo: u16| Ipv4Addr::new((hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8);
    if seg[..6] == [0, 0, 0, 0, 0, 0] && !ip.is_loopback() && !ip.is_unspecified() {
        return private_v4(embedded(seg[6], seg[7]));
    }
    if seg[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        return private_v4(embedded(seg[6], seg[7]));
    }
    // 6to4 2002:AABB:CCDD:: carries an IPv4 address in its next 32 bits.
    if first == 0x2002 {
        return private_v4(embedded(seg[1], seg[2]));
    }
    ip.is_loopback() // ::1
        || ip.is_unspecified() // ::
        || ip.is_multicast() // ff00::/8
        || (first & 0xfe00) == 0xfc00 // unique local fc00::/7
        || (first & 0xffc0) == 0xfe80 // link-local fe80::/10
        || (first & 0xffc0) == 0xfec0 // site-local fec0::/10 (deprecated, still private)
}

/// May this URL be fetched? Only `http(s)`, no private host, no embedded credentials
/// (`user:pass@`) and no port of its own (`URL.port` is "" for the scheme's default).
/// Every redirect hop is checked with this again.
pub fn is_public_url(
    protocol: &str,
    hostname: &str,
    username: &str,
    password: &str,
    port: &str,
) -> bool {
    js::test(r"^https?:$", "", protocol)
        && !is_private_host(hostname)
        && username.is_empty()
        && password.is_empty()
        && port.is_empty()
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
    fn refuses_the_gaps_the_typescript_patterns_had() {
        for h in [
            "[::ffff:7f00:1]",    // ::ffff:127.0.0.1
            "[::ffff:127.0.0.1]", // the same, uncompressed
            "[::ffff:a9fe:a9fe]", // 169.254.169.254, cloud metadata
            "[::ffff:c0a8:101]",  // 192.168.1.1
            "[::]",
            "[fe90::1]",
            "[febf::1]",
            "[fec0::1]",
            "[ff02::1]",
            "[::7f00:1]",         // IPv4-compatible 127.0.0.1
            "[64:ff9b::a00:1]",   // NAT64 10.0.0.1
            "[2002:c0a8:101::1]", // 6to4 around 192.168.1.1
            "localhost.",
            "printer.local.",
            "100.64.0.1",
            "100.100.100.100", // Tailscale's resolver
            "198.18.0.1",
            "192.0.0.1",
            "224.0.0.251", // mDNS multicast
            "255.255.255.255",
            "240.0.0.1",
            "",
        ] {
            assert!(is_private_host(h), "{h:?} should be private");
        }
    }

    #[test]
    fn public_addresses_near_the_new_ranges_stay_public() {
        for h in [
            "100.63.255.255",
            "100.128.0.1",
            "198.17.0.1",
            "198.20.0.1",
            "192.0.1.1",
            "223.255.255.255",
            "[::ffff:808:808]",   // ::ffff:8.8.8.8
            "[64:ff9b::808:808]", // NAT64 8.8.8.8
            "[2002:808:808::1]",  // 6to4 around 8.8.8.8
            "[fec0::1].example.com",
            "example.com.",
        ] {
            assert!(!is_private_host(h), "{h:?} should be public");
        }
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
        assert!(is_public_url("https:", "example.org", "", "", ""));
        assert!(is_public_url("http:", "example.org", "", "", ""));
        assert!(!is_public_url("file:", "", "", "", ""));
        assert!(!is_public_url("ftp:", "example.org", "", "", ""));
        assert!(!is_public_url("https:", "192.168.0.1", "", "", ""));
        assert!(!is_public_url("https:", "example.org", "bob", "", ""));
        assert!(!is_public_url("https:", "example.org", "", "pw", ""));
        assert!(!is_public_url("HTTPS:", "example.org", "", "", ""));
        // Only the scheme's own port: a public name can resolve to a private address, and
        // a service there (a router, Home Assistant) sits on a port of its own.
        assert!(!is_public_url(
            "http:",
            "192-168-1-1.nip.io",
            "",
            "",
            "8080"
        ));
        assert!(!is_public_url("https:", "example.org", "", "", "8443"));
    }
}
