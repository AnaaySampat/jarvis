//! What the chat says when a request ends on an error instead of an answer, and the
//! one thing that fixes it (MASTERPLAN quick win 8). Every such request used to end
//! on "The request ended without a confirmed result", even when the route ladder had
//! a plain sentence ready ("I've used up the free quota … It should free up in about
//! 20 minutes") or the fix was one tap away (a refused key).
//!
//! The error arrives as [`Failure`]; the screen turns [`Fix`] into its one button.
//! Only messages written for the user are shown as they are: a `StoppedError`'s
//! (`errorClass.ts`) and the ladder's own (`ExhaustedError`, `ask.ts`). Anything else
//! is described, never quoted, since a raw error can carry a response body.

use super::errors::{
    is_fatal_for_route, is_model_gone, is_rate_limit_signal, is_retryable, ErrorFacts,
};
use super::quota::says_not_answering;
use serde::{Deserialize, Serialize};

/// A request's error, as `chatFailure.ts` reads it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    /// `"stopped"` (a `StoppedError`), `"exhausted"` (the route ladder ran out), or
    /// anything else.
    pub kind: String,
    /// A `StoppedError`'s code.
    #[serde(default)]
    pub code: Option<String>,
    /// The error's message: shown only for the two kinds above.
    #[serde(default)]
    pub message: String,
    /// The ladder's last route failure (`ExhaustedError.lastError`), if it had one.
    #[serde(default)]
    pub last: Option<ErrorFacts>,
    /// `navigator.onLine`.
    pub online: bool,
    /// Some step of the request started (its reply has a tool activity row): trying
    /// again could do it twice, so that is never the fix.
    pub acted: bool,
}

/// The one button under the reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Fix {
    /// Settings ▸ Models and keys.
    Keys,
    /// Settings ▸ Models and keys ▸ Model.
    Routing,
    /// The Tasks sheet, where the request's saved steps are.
    Tasks,
    /// Send the same request again.
    Retry,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Reply {
    pub text: String,
    pub fix: Option<Fix>,
}

const MAY_HAVE_RUN: &str = " Part of it may have run: check Tasks before trying again.";

/// The reply for a request that ended on `f`, and its fix.
pub fn chat_failure(f: &Failure) -> Reply {
    let (text, fix) = match f.kind.as_str() {
        "stopped" => {
            let fix = match f.code.as_deref() {
                Some("no_provider") => Some(Fix::Keys),
                Some("task_state_changed") => Some(Fix::Tasks),
                _ => None,
            };
            return Reply {
                text: f.message.clone(),
                fix,
            };
        }
        _ if !f.online => (
            "You're offline, so I couldn't reach an AI model. Try again once you're connected."
                .to_owned(),
            Some(Fix::Retry),
        ),
        "exhausted" => exhausted(f),
        _ if f.acted => (
            "Something went wrong before I could confirm this finished.".to_owned(),
            Some(Fix::Tasks),
        ),
        _ => (
            "Something went wrong before I could answer.".to_owned(),
            Some(Fix::Retry),
        ),
    };
    if !f.acted {
        return Reply { text, fix };
    }
    // Trying again could repeat what ran: Tasks first, whatever else would fix it.
    let fix = if fix == Some(Fix::Retry) {
        Some(Fix::Tasks)
    } else {
        fix
    };
    Reply {
        text: format!("{text}{MAY_HAVE_RUN}"),
        fix,
    }
}

/// The route ladder ran out: why, by its last route's failure.
fn exhausted(f: &Failure) -> (String, Option<Fix>) {
    match &f.last {
        Some(last) if is_model_gone(last) => (
            "The AI model I'd use is no longer offered, so I couldn't answer. Pick another in \
             Settings ▸ Models and keys."
                .to_owned(),
            Some(Fix::Routing),
        ),
        Some(last) if is_fatal_for_route(last) => (
            "An API key was refused, so no AI model could answer. Check your keys.".to_owned(),
            Some(Fix::Keys),
        ),
        // Spent, or every route was already resting: the ladder's own sentence, which
        // says when one frees up. Another provider's key is what helps now, unless they
        // were resting because they failed.
        Some(last) if is_rate_limit_signal(last) => (f.message.clone(), Some(Fix::Keys)),
        None if says_not_answering(&f.message) => (f.message.clone(), Some(Fix::Retry)),
        None => (f.message.clone(), Some(Fix::Keys)),
        Some(last) if is_retryable(last) => (
            "The AI models didn't answer just now. Try again in a moment.".to_owned(),
            Some(Fix::Retry),
        ),
        // A request they all refused (a 400 after the unforced retry): asking the same
        // way again won't help.
        Some(_) => (
            "The AI models couldn't take this request. Try saying it another way.".to_owned(),
            None,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routing::wire::JsNum;

    const QUOTA: &str =
        "I've used up the free quota on every model I can reach, sir. It should free up in about 20 minutes.";

    fn last(status: f64, message: &str) -> Option<ErrorFacts> {
        Some(ErrorFacts {
            status: JsNum(status),
            message: message.into(),
            detail: Some(message.into()),
            name: Some("ProviderError".into()),
        })
    }

    fn failure(kind: &str, last: Option<ErrorFacts>) -> Failure {
        Failure {
            kind: kind.into(),
            code: None,
            message: QUOTA.into(),
            last,
            online: true,
            acted: false,
        }
    }

    fn reply(text: &str, fix: Option<Fix>) -> Reply {
        Reply {
            text: text.into(),
            fix,
        }
    }

    #[test]
    fn a_stopped_request_says_its_own_words() {
        let mut f = failure("stopped", None);
        f.code = Some("no_provider".into());
        f.message = "Set up an AI provider before continuing.".into();
        assert_eq!(
            chat_failure(&f),
            reply("Set up an AI provider before continuing.", Some(Fix::Keys))
        );
        f.code = Some("task_state_changed".into());
        assert_eq!(chat_failure(&f).fix, Some(Fix::Tasks));
    }

    #[test]
    fn an_exhausted_ladder_says_why_by_its_last_failure() {
        assert_eq!(
            chat_failure(&failure("exhausted", last(429.0, "groq 429"))),
            reply(QUOTA, Some(Fix::Keys))
        );
        assert_eq!(
            chat_failure(&failure("exhausted", None)),
            reply(QUOTA, Some(Fix::Keys))
        );
        // Every model was resting after failing: more keys aren't the fix.
        let mut resting = failure("exhausted", None);
        resting.message =
            "The AI models aren't answering just now, sir. I can try one again shortly.".into();
        assert_eq!(
            chat_failure(&resting),
            reply(&resting.message, Some(Fix::Retry))
        );
        assert_eq!(
            chat_failure(&failure("exhausted", last(401.0, "gemini 401"))).fix,
            Some(Fix::Keys)
        );
        // Google refuses an expired key with a 400.
        assert_eq!(
            chat_failure(&failure("exhausted", last(400.0, "API key expired."))),
            chat_failure(&failure("exhausted", last(401.0, "gemini 401")))
        );
        assert_eq!(
            chat_failure(&failure("exhausted", last(404.0, "gemini 404"))).fix,
            Some(Fix::Routing)
        );
        assert_eq!(
            chat_failure(&failure("exhausted", last(503.0, "groq 503"))),
            reply(
                "The AI models didn't answer just now. Try again in a moment.",
                Some(Fix::Retry)
            )
        );
        assert_eq!(
            chat_failure(&failure("exhausted", last(0.0, "network timeout"))).fix,
            Some(Fix::Retry)
        );
        assert_eq!(
            chat_failure(&failure("exhausted", last(400.0, "gemini 400"))).fix,
            None
        );
    }

    #[test]
    fn offline_comes_first_and_a_raw_error_is_never_quoted() {
        let mut f = failure("exhausted", last(429.0, "groq 429"));
        f.online = false;
        assert_eq!(chat_failure(&f).fix, Some(Fix::Retry));
        assert!(chat_failure(&f).text.starts_with("You're offline"));
        let mut other = failure("other", None);
        other.message = "TypeError: cannot read properties of undefined (token sk-123)".into();
        assert_eq!(
            chat_failure(&other),
            reply(
                "Something went wrong before I could answer.",
                Some(Fix::Retry)
            )
        );
    }

    #[test]
    fn never_offers_to_try_again_once_a_step_started() {
        let mut f = failure("exhausted", last(503.0, "groq 503"));
        f.acted = true;
        assert_eq!(
            chat_failure(&f),
            reply(
                "The AI models didn't answer just now. Try again in a moment. Part of it may \
                 have run: check Tasks before trying again.",
                Some(Fix::Tasks)
            )
        );
        f.last = last(401.0, "gemini 401");
        let keys = chat_failure(&f);
        assert_eq!(keys.fix, Some(Fix::Keys));
        assert!(keys.text.ends_with(MAY_HAVE_RUN));
        let mut other = failure("other", None);
        other.acted = true;
        assert_eq!(
            chat_failure(&other),
            reply(
                "Something went wrong before I could confirm this finished. Part of it may \
                 have run: check Tasks before trying again.",
                Some(Fix::Tasks)
            )
        );
        other.online = false;
        assert_eq!(chat_failure(&other).fix, Some(Fix::Tasks));
    }
}
