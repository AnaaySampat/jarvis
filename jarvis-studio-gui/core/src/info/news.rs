//! News: the Google News RSS URL, and the feed → spoken headlines.

use super::fmt::encode_uri_component;
use super::ToolResult;
use crate::js;
use serde::Serialize;
use serde_json::json;

/// Topic → Google News RSS section (port of `news.py:_SECTIONS`).
fn section(topic: &str) -> Option<&'static str> {
    Some(match topic {
        "world" => "WORLD",
        "business" => "BUSINESS",
        "tech" | "technology" => "TECHNOLOGY",
        "science" => "SCIENCE",
        "sport" | "sports" => "SPORTS",
        "health" => "HEALTH",
        "entertainment" => "ENTERTAINMENT",
        _ => return None,
    })
}

/// Google News English editions: the phone's region when it has one, else the US.
const REGIONS: &[&str] = &[
    "US", "GB", "IN", "AU", "CA", "IE", "NZ", "SG", "ZA", "PH", "PK", "NG", "KE", "MY",
];

fn edition(region: Option<&str>) -> String {
    let r = region.filter(|r| REGIONS.contains(r)).unwrap_or("US");
    format!("hl=en-{r}&gl={r}&ceid={r}:en")
}

/// The feed URL for `topic`. `region` is the phone locale's region code (`"IN"`), if
/// it has one — the shell reads it with `Intl.Locale`.
pub fn news_feed_url(topic: &str, region: Option<&str>) -> String {
    let t = js::trim(&topic.to_lowercase()).to_string();
    let base = "https://news.google.com/rss";
    let params = format!("?{}", edition(region));
    if t.is_empty() || ["news", "top", "headlines", "latest"].contains(&t.as_str()) {
        return format!("{base}{params}");
    }
    if let Some(section) = section(&t) {
        return format!("{base}/headlines/section/topic/{section}{params}");
    }
    format!(
        "{base}/search?q={}&{}",
        encode_uri_component(&t),
        edition(region)
    )
}

/// One headline: the title without its trailing " - Source", and that source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Headline {
    pub title: String,
    pub source: String,
}

fn xml_unescape(s: &str) -> String {
    js::re(r"&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);", "gi")
        .replace_all(s, |c: &regex::Captures| {
            let whole = c.get(0).map_or("", |m| m.as_str());
            let body = c.get(1).map_or("", |m| m.as_str());
            let code = if let Some(hex) = body.strip_prefix("#x").or(body.strip_prefix("#X")) {
                u32::from_str_radix(hex, 16).ok()
            } else if let Some(dec) = body.strip_prefix('#') {
                dec.parse::<u32>().ok()
            } else {
                None
            };
            if let Some(ch) = code.and_then(char::from_u32) {
                return ch.to_string();
            }
            match body.to_ascii_lowercase().as_str() {
                "amp" => "&",
                "lt" => "<",
                "gt" => ">",
                "quot" => "\"",
                "apos" => "'",
                _ => whole,
            }
            .to_string()
        })
        .into_owned()
}

/// `element.textContent` for the inner XML of one element: CDATA kept verbatim,
/// nested tags and comments dropped, entities decoded.
fn text_content(inner: &str) -> String {
    let mut out = String::new();
    let mut rest = inner;
    while !rest.is_empty() {
        if let Some(cdata) = rest.strip_prefix("<![CDATA[") {
            let (text, after) = cdata.split_once("]]>").unwrap_or((cdata, ""));
            out.push_str(text);
            rest = after;
        } else if let Some(comment) = rest.strip_prefix("<!--") {
            rest = comment.split_once("-->").map_or("", |(_, after)| after);
        } else if rest.starts_with('<') {
            rest = rest.split_once('>').map_or("", |(_, after)| after);
        } else {
            let end = rest.find('<').unwrap_or(rest.len());
            out.push_str(&xml_unescape(rest.get(..end).unwrap_or("")));
            rest = rest.get(end..).unwrap_or("");
        }
    }
    out
}

/// The inner XML of the first `<name …>…</name>` in `xml` (`None` if absent). The
/// opening tag must be exactly `name` (not `names`).
fn first_element<'a>(xml: &'a str, name: &str) -> Option<(&'a str, usize)> {
    let open = js::re(&format!(r"<{}(?:\s[^>]*)?(/?)>", regex::escape(name)), "");
    let caps = open.captures(xml)?;
    let tag = caps.get(0)?;
    if caps.get(1).is_some_and(|m| !m.as_str().is_empty()) {
        return Some(("", tag.end()));
    }
    let rest = xml.get(tag.end()..)?;
    let close = format!("</{name}>");
    let end = rest.find(&close)?;
    Some((rest.get(..end)?, tag.end() + end + close.len()))
}

/// Up to five headlines from a Google News RSS document. The titles end with
/// " - Source"; that is split out (as `news.py` does). A lenient scanner rather than
/// a strict XML parser: a malformed feed yields whatever items are readable.
pub fn parse_headlines(xml: &str) -> Vec<Headline> {
    let mut items = Vec::new();
    let mut rest = xml;
    while items.len() < 5 {
        let Some((item, after)) = first_element(rest, "item") else {
            break;
        };
        rest = rest.get(after..).unwrap_or("");
        let raw = first_element(item, "title").map_or(String::new(), |(t, _)| text_content(t));
        let mut title = js::trim(&raw).to_string();
        if title.is_empty() {
            continue;
        }
        let mut source = String::new();
        if let Some(cut) = title.rfind(" - ").filter(|c| *c > 0) {
            source = js::trim(title.get(cut + 3..).unwrap_or("")).to_string();
            title = js::trim(title.get(..cut).unwrap_or("")).to_string();
        }
        items.push(Headline { title, source });
    }
    items
}

/// The spoken headlines for `topic` from the fetched feed `xml`.
pub fn news_result(topic: &str, xml: &str) -> ToolResult {
    let items = parse_headlines(xml);
    if items.is_empty() {
        return ToolResult::ok("I couldn't find any headlines right now, sir.", None);
    }
    let t = js::trim(topic);
    let label = if !t.is_empty() && !["news", "top", "latest"].contains(&t.to_lowercase().as_str())
    {
        format!(" on {t}")
    } else {
        String::new()
    };
    let numbered: Vec<String> = items
        .iter()
        .enumerate()
        .map(|(i, h)| format!("{}. {}.", i + 1, h.title))
        .collect();
    ToolResult::ok(
        format!(
            "Here are the top headlines{label}, sir: {}",
            numbered.join(" ")
        ),
        Some(json!({ "items": items })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_edition_follows_the_region_and_defaults_to_the_us() {
        assert_eq!(
            news_feed_url("", Some("IN")),
            "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en"
        );
        assert!(news_feed_url("tech", Some("GB")).contains("/TECHNOLOGY?hl=en-GB&gl=GB&ceid=GB:en"));
        assert!(
            news_feed_url("cricket", Some("IN")).contains("q=cricket&hl=en-IN&gl=IN&ceid=IN:en")
        );
        assert!(news_feed_url("", Some("DE")).contains("gl=US"));
        assert!(news_feed_url("", None).contains("gl=US"));
        assert!(news_feed_url(" Top ", None).starts_with("https://news.google.com/rss?hl"));
        assert!(news_feed_url("a b&c", None).contains("q=a%20b%26c&"));
    }

    const FEED: &str = r#"<?xml version="1.0"?><rss><channel><title>Top stories</title>
        <item><title>Rates held steady - Reuters</title><link>x</link><source url="y">Reuters</source></item>
        <item><title><![CDATA[Tea &amp; biscuits - A - The Times]]></title></item>
        <item><title>No source here</title></item>
        <item><title>   </title></item>
        <item><title>Fish &amp; chips &#8211; a history - BBC</title></item>
        <item/>
        <item><title>Six</title></item><item><title>Seven</title></item></channel></rss>"#;

    #[test]
    fn headlines_split_the_source_off_the_title() {
        let items = parse_headlines(FEED);
        let got: Vec<(&str, &str)> = items
            .iter()
            .map(|h| (h.title.as_str(), h.source.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("Rates held steady", "Reuters"),
                ("Tea &amp; biscuits - A", "The Times"),
                ("No source here", ""),
                ("Fish & chips – a history", "BBC"),
                ("Six", ""),
            ]
        );
    }

    #[test]
    fn the_spoken_summary_numbers_the_headlines() {
        let r = news_result("tech", FEED);
        assert!(r.ok);
        assert!(r
            .summary
            .starts_with("Here are the top headlines on tech, sir: 1. Rates held steady. 2. Tea"));
        assert_eq!(
            r.data.as_ref().map(|d| d["items"][0]["source"].clone()),
            Some(serde_json::json!("Reuters"))
        );
        assert!(news_result("news", FEED)
            .summary
            .contains("headlines, sir:"));
        assert!(news_result("", FEED).summary.contains("headlines, sir:"));
    }

    #[test]
    fn an_empty_or_unreadable_feed_is_not_a_failure() {
        let r = news_result("x", "<rss></rss>");
        assert!(r.ok);
        assert_eq!(r.summary, "I couldn't find any headlines right now, sir.");
        assert!(news_result("x", "not xml at all").ok);
    }

    #[test]
    fn a_title_prefix_element_is_not_mistaken_for_title() {
        let items = parse_headlines("<item><titles>no</titles><title>yes</title></item>");
        assert_eq!(items.first().map(|h| h.title.as_str()), Some("yes"));
    }
}
