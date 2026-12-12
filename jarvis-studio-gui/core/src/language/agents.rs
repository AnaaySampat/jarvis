//! Naming an agent in a request ("@files …", "tell the research agent to …").
//! Port of `mention()` in `src/brain/agents.ts`; the agent table itself stays there
//! (the UI reads it while modules load, before the core is up).

use crate::js;
use serde::{Serialize, Serializer};

/// The agents of the agent row (`AgentId`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentId {
    Auto,
    Phone,
    Research,
    Files,
    Scheduling,
    Content,
    Desktop,
    Browser,
}

/// The agent a name or handle (lowercase) means.
fn alias(name: &str) -> Option<AgentId> {
    use AgentId::*;
    Some(match name {
        "auto" => Auto,
        "phone" | "mobile" => Phone,
        "research" | "researcher" => Research,
        "files" | "file" => Files,
        "scheduler" | "scheduling" | "schedule" | "calendar" => Scheduling,
        "content" | "writer" | "writing" => Content,
        "desktop" | "computer" | "pc" => Desktop,
        "browser" | "web" | "chrome" => Browser,
        _ => return None,
    })
}

/// `{agent, rest}`: the agent a request names ("" when none) and the request without
/// the name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Mention {
    #[serde(serialize_with = "agent_or_empty")]
    pub agent: Option<AgentId>,
    pub rest: String,
}

fn agent_or_empty<S: Serializer>(agent: &Option<AgentId>, s: S) -> Result<S::Ok, S::Error> {
    match agent {
        Some(id) => id.serialize(s),
        None => s.serialize_str(""),
    }
}

/// "@handle", after whitespace or at the start: not inside an address.
const AT: &str = r"(?:^|\s)@([a-z]+)\b[,:]?";
/// "tell the research agent to …", "Research agent, …".
const SPOKEN: &str =
    r"^\s*(?:(?:ask|tell|use|get) (?:the |my |your )?)?([a-z]+) agent\b(?:\s*[,:]|\s+to\b)?\s*";

/// The agent a request names, and the request without the name. A bare handle with
/// nothing else to do, or an unknown name, names none.
pub fn mention(text: &str) -> Mention {
    let none = || Mention {
        agent: None,
        rest: text.to_owned(),
    };
    // Only the first "@word" counts, as in the JavaScript `exec`.
    if let Some(at) = js::re(AT, "i").captures(text) {
        let (Some(whole), Some(name)) = (at.get(0), at.get(1)) else {
            return none();
        };
        if let Some(agent) = alias(&name.as_str().to_lowercase()) {
            let joined = format!(
                "{} {}",
                text.get(..whole.start()).unwrap_or_default(),
                text.get(whole.end()..).unwrap_or_default()
            );
            let rest = js::re(r"\s+", "")
                .split(&joined)
                .filter(|w| !w.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            return if rest.is_empty() {
                none()
            } else {
                Mention {
                    agent: Some(agent),
                    rest,
                }
            };
        }
    }
    let Some(spoken) = js::re(SPOKEN, "i").captures(text) else {
        return none();
    };
    let agent = spoken
        .get(1)
        .and_then(|name| alias(&name.as_str().to_lowercase()));
    let after = spoken
        .get(0)
        .and_then(|whole| text.get(whole.end()..))
        .map(js::trim)
        .unwrap_or_default();
    match agent {
        Some(agent) if !after.is_empty() => Mention {
            agent: Some(agent),
            rest: after.to_owned(),
        },
        _ => none(),
    }
}

/// The request names the user's computer ("on my PC", "the laptop", "my computer"), so
/// it may be work for the PC even while that is off: `agents.ts` `namesPc`, which keeps
/// `pc_task` offered then, for "turn on my PC and open Notepad" in one turn.
pub fn names_pc(text: &str) -> bool {
    js::re(r"\b(?:pc|laptop|computer)s?\b", "i").is_match(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_pc_only_by_its_own_words() {
        for t in [
            "turn on my PC and open notepad",
            "search on my laptop for flights",
            "open youtube on the computer",
            "close the tabs on both PCs",
        ] {
            assert!(names_pc(t), "{t}");
        }
        for t in [
            "search on the browser what MrBeast's latest video was",
            "google the weather",
            "open chrome",
            "npcs in skyrim",
        ] {
            assert!(!names_pc(t), "{t}");
        }
    }

    fn named(agent: AgentId, rest: &str) -> Mention {
        Mention {
            agent: Some(agent),
            rest: rest.into(),
        }
    }

    #[test]
    fn picks_the_agent_a_handle_or_spoken_name_gives() {
        assert_eq!(
            mention("@files what's in my downloads"),
            named(AgentId::Files, "what's in my downloads")
        );
        assert_eq!(
            mention("open github @browser"),
            named(AgentId::Browser, "open github")
        );
        assert_eq!(
            mention("tell the desktop agent to open notepad"),
            named(AgentId::Desktop, "open notepad")
        );
        assert_eq!(
            mention("Research agent, budget phones"),
            named(AgentId::Research, "budget phones")
        );
    }

    #[test]
    fn ignores_addresses_unknown_names_and_a_bare_handle() {
        for t in [
            "mail me at a@b.com",
            "@nobody hi",
            "@files",
            "my travel agent called",
        ] {
            assert_eq!(
                mention(t),
                Mention {
                    agent: None,
                    rest: t.into()
                }
            );
        }
        assert_eq!(
            serde_json::to_value(mention("hi")).unwrap(),
            serde_json::json!({"agent": "", "rest": "hi"})
        );
    }
}
