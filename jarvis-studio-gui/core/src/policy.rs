//! Model strength labels and the request classifier Auto mode uses.
//! Port of `src/brain/modelPolicy.ts` (its tests run against this module).
//!
//! Deliberately conservative: a weak model only receives greetings and other
//! throwaway turns; anything useful remains smart.

use crate::bridge::{run, unknown, CoreError};
use crate::js;
use crate::language::{joiners, next_words};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub mod intent;

/// Strength of a model, or what a request needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModelClass {
    Dumb,
    Smart,
    VerySmart,
    Image,
}

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "model_class_for" => run(args, |(id,): (String,)| model_class_for(&id)),
        "task_model_class" => run(args, |(text,): (String,)| task_model_class(&text)),
        "is_complex_task" => run(args, |(text,): (String,)| is_complex_task(&text)),
        "is_image_generation_request" => run(args, |(text,): (String,)| {
            is_image_generation_request(&text)
        }),
        "is_direct_weather_request" => {
            run(args, |(text,): (String,)| is_direct_weather_request(&text))
        }
        "is_direct_notification_request" => run(args, |(text,): (String,)| {
            is_direct_notification_request(&text)
        }),
        "chat_thinking" => run(args, |(class,): (ModelClass,)| chat_thinking(class)),
        "intent_diff" => run(args, |(facts,): (intent::IntentFacts,)| {
            intent::intent_diff(&facts)
        }),
        "intent_summary" => run(args, |(entries,): (Vec<intent::LoggedIntent>,)| {
            intent::intent_summary(&entries)
        }),
        _ => unknown(name),
    }
}

/// How much a chat round lets the model think before it answers: less than the model's
/// own default, which is the longest wait in a turn. Each provider turns a level into the
/// knob its model takes (`providers::gemini`, `providers::openai`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Thinking {
    /// As little as the model allows: a greeting or thanks needs none.
    Minimal,
    /// A short think: Google's "low" level (simple instruction following and chat).
    Low,
}

/// The thinking a chat round gets for its request class. A very-smart request (analysis,
/// comparison, planning, a long message) keeps the model's own default; every other
/// round is capped, since a voice turn waits for all of it before a word is said.
pub fn chat_thinking(class: ModelClass) -> Option<Thinking> {
    match class {
        ModelClass::Dumb => Some(Thinking::Minimal),
        ModelClass::Smart => Some(Thinking::Low),
        ModelClass::VerySmart | ModelClass::Image => None,
    }
}

/// Classify a model id without relying on provider-specific display names.
pub fn model_class_for(model_id: &str) -> ModelClass {
    let id = js::trim(model_id).to_lowercase();
    if js::test(r"(?:^|[-_/])(?:image|imagen)(?:$|[-_/])", "", &id) {
        return ModelClass::Image;
    }
    if js::test(
        r"(?:^|[-_/])(?:lite|mini|small|1b|2b|3b|4b|7b|8b|20b)(?:$|[-_/])",
        "",
        &id,
    ) {
        return ModelClass::Dumb;
    }
    if js::test(
        r"(?:^|[-_/])(?:pro|120b|70b|72b|405b|235b|r1)(?:$|[-_/])",
        "",
        &id,
    ) || js::test(r"gemini[-_.]?3(?:[._-]|$)", "", &id)
    {
        return ModelClass::VerySmart;
    }
    ModelClass::Smart
}

/// Pick an Auto strength for the user's actual request, not merely its length.
/// Never answers [`ModelClass::Image`].
pub fn task_model_class(text: &str) -> ModelClass {
    let request = js::trim(text).to_lowercase();
    if request.is_empty() {
        return ModelClass::Smart;
    }
    if js::utf16_len(&request) > 700
        || js::test(
            r"\b(?:analy[sz]e|analysis|compare|evaluate|debug|diagnos|architect|strategy|research|plan|design|implement|build|refactor|prove|derive|solve|review|long[- ]form|step[- ]by[- ]step)\b",
            "",
            &request,
        )
    {
        return ModelClass::VerySmart;
    }
    if js::test(
        r"^(?:hi|hello|hey|thanks|thank you|good (?:morning|afternoon|evening)|who are you|are you there|bye)[!?.\s]*$",
        "",
        &request,
    ) {
        return ModelClass::Dumb;
    }
    ModelClass::Smart
}

const ACTION: &str = "(?:open|close|launch|start|stop|play|pause|resume|set|turn|mute|unmute|\
search|find|read|check|inspect|return|go|send|email|share|forward|save|\
write|create|make|delete|move|copy|download|upload|install|\
summarize|summarise|translate|remind|schedule|call|text|message|add|remove)";

/// A second completion model is useful for synthesis or several requirements, not
/// for checking a single tool's receipt. Actual multi-tool turns also qualify in the
/// turn loop, even if their original wording looked simple.
pub fn is_complex_task(text: &str) -> bool {
    if task_model_class(text) == ModelClass::VerySmart {
        return true;
    }
    let pattern = format!(
        r"(?:\b(?:{}|{}|next|plus)\s+|[;&+\n]\s*|[.!?]\s+)(?:please\s+)?{ACTION}\b|\b(?:first|second|finally)\s+{ACTION}\b",
        joiners!(),
        next_words!()
    );
    // Two things to act on ("torch on & dnd", "a logo for my cafe, torch on") or one
    // asked for more than once ("volume up twice") is more than one step, joined by a
    // verb or not (2026-12-04).
    js::test(&pattern, "i", text)
        || named_subjects(text).len() > 1
        || joined_subject(text)
        || asks_repeat(text)
}

/// A join followed by something to act on, with at most a few filler words between:
/// "a logo for my cafe, torch on", "…and the torch". "Rock and roll music" isn't.
fn joined_subject(text: &str) -> bool {
    let said = text.to_lowercase();
    let join = concat!(
        r"(?:[,;&+]|\b(?:",
        joiners!(),
        "|",
        next_words!(),
        r"|plus|with)\b)\s*(?:(?:please|turn|switch|put|set|start|the|my|a|an|on|off|up|down)\s+){0,3}"
    );
    SUBJECTS.iter().any(|(_, words)| {
        let words = words.trim_start_matches(r"\b");
        js::test(&format!("{join}{words}"), "", &said)
    })
}

/// Things a request can act on, each with the words that name it. Two of them in one
/// request make it more than one step.
const SUBJECTS: [(&str, &str); 22] = [
    ("torch", r"\b(flash ?light|torch)\b"),
    ("dnd", r"\b(do not disturb|dnd)\b"),
    ("ringer", r"\b(silent|vibrat\w*|ringer)\b"),
    ("volume", r"\b(volume|louder|quieter)\b"),
    ("media", r"\b(music|songs?|tracks?|playlist)\b"),
    ("brightness", r"\b(brightness|brighter|dimmer)\b"),
    ("rotate", r"\b(auto[- ]?rotat\w*|rotation)\b"),
    ("lock", r"\block (?:the |my )?(?:phone|screen)\b"),
    ("alarm", r"\b(alarms?|wake me)\b"),
    ("timer", r"\b(timers?|countdown)\b"),
    ("reminder", r"\bremind\w*"),
    ("wifi", r"\bwi-?fi\b"),
    ("bluetooth", r"\bbluetooth\b"),
    ("hotspot", r"\bhotspot\b"),
    ("data", r"\bmobile data\b"),
    ("airplane", r"\b(airplane|aeroplane|flight) mode\b"),
    ("weather", r"\b(weather|forecast)\b"),
    ("news", r"\b(news|headlines)\b"),
    ("navigate", r"\b(navigate|directions)\b"),
    ("notifications", r"\bnotifications?\b"),
    ("battery", r"\bbattery saver\b"),
    ("dark", r"\bdark (mode|theme)\b"),
];

/// The subjects (`SUBJECTS` ids) a request names, in table order.
pub(crate) fn named_subjects(text: &str) -> Vec<&'static str> {
    let said = text.to_lowercase();
    SUBJECTS
        .iter()
        .filter(|(_, words)| js::test(words, "", &said))
        .map(|(id, _)| *id)
        .collect()
}

/// "Twice", "three times", "skip two songs": one thing asked for more than once.
pub(crate) fn asks_repeat(text: &str) -> bool {
    js::test(
        r"\b(twice|thrice|(?:two|three|four|five|six|\d+) (?:more )?(?:times|songs|tracks|notches|steps|levels|clicks))\b",
        "i",
        text,
    )
}

/// True only for a request to CREATE or show a new image. Questions about image
/// technology, editing tutorials, or a description of an existing image remain
/// normal chat turns.
pub fn is_image_generation_request(text: &str) -> bool {
    let request = js::trim(text).to_lowercase();
    if request.is_empty() {
        return false;
    }
    // "How do I create a logo in Photoshop?" needs an explanation, not an image.
    if js::test(
        r"^(?:how|what|why|when|where|which|who)\b|\b(?:tutorial|instructions|prompt engineering)\b",
        "",
        &request,
    ) {
        return false;
    }
    let noun = "(?:image|picture|photo|drawing|illustration|wallpaper|logo|avatar|portrait|artwork|sketch|icon|meme|sticker)";
    let verb = "(?:generate|create|make|draw|paint|illustrate|render|design|produce|craft)";
    js::test(
        &format!(r"\b{verb}\b[\s\S]{{0,80}}\b{noun}\b"),
        "i",
        &request,
    ) || js::test(
        &format!(
            r"\b(?:i want|i would like|i'd like|give me|show me|need)\b[\s\S]{{0,40}}\b{noun}\b"
        ),
        "i",
        &request,
    ) || js::test(
        r"^(?:please\s+)?(?:draw|paint|illustrate|render)\b",
        "i",
        &request,
    ) || js::test(
        r"\bshow\s+(?:me\s+)?(?:what\s+)?[\s\S]{1,80}\slooks?\s+like\b",
        "i",
        &request,
    )
}

/// Strip a leading "hey jarvis," and trailing punctuation, as the direct matchers do.
fn bare_request(text: &str, strip_please: bool) -> String {
    let mut request = js::re(r"^(?:hey\s+)?jarvis[,.:]?\s+", "i")
        .replace(js::trim(text), "")
        .into_owned();
    if strip_please {
        request = js::re(r"^please\s+", "i")
            .replace(&request, "")
            .into_owned();
    }
    js::re(r"[?!.,\s]+$", "g")
        .replace_all(&request, "")
        .into_owned()
}

/// A single local-weather lookup can use the tool's complete, readable answer.
/// Deliberately excludes other cities, advice, comparisons and combined actions.
pub fn is_direct_weather_request(text: &str) -> bool {
    js::test(
        r"^(?:(?:what(?:'s|’s| is)|how(?:'s|’s| is))\s+(?:the\s+)?(?:current\s+|local\s+)?weather(?:\s+like)?|(?:(?:can|could|would)\s+you\s+)?(?:tell|show|give)(?:\s+me)?\s+(?:the\s+)?(?:current\s+|local\s+)?weather(?:\s+forecast)?|(?:current\s+|local\s+)?weather(?:\s+forecast)?)(?:\s+(?:here|outside|today|tomorrow|now|right now|for today|for tomorrow|in my area|near me)){0,3}$",
        "i",
        &bare_request(text, true),
    )
}

/// A plain request to read the local notification list needs the reader, not a
/// model deciding whether it has access. Filters/compound actions keep full routing.
pub fn is_direct_notification_request(text: &str) -> bool {
    js::test(
        r"^(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:read|show|list|check)(?:\s+(?:out loud|aloud))?(?:\s+me)?\s+(?:(?:all(?:\s+of)?\s+)?(?:my|the)\s+)?(?:(?:new|unread|current)\s+)?notifications?(?:\s+(?:aloud|out loud|for me|please))?(?:\s+and\s+tell\s+me\s+(?:what\s+they\s+are|what\s+they\s+say|their\s+contents?))?$",
        "i",
        &bare_request(text, false),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classes_models_by_their_id() {
        assert_eq!(model_class_for("imagen-3.0"), ModelClass::Image);
        assert_eq!(model_class_for("gemini-2.5-flash-lite"), ModelClass::Dumb);
        assert_eq!(model_class_for("llama-3.1-8b-instant"), ModelClass::Dumb);
        assert_eq!(model_class_for("gemini-2.5-pro"), ModelClass::VerySmart);
        assert_eq!(model_class_for("gemini-3-flash"), ModelClass::VerySmart);
        assert_eq!(
            model_class_for("openai/gpt-oss-120b"),
            ModelClass::VerySmart
        );
        assert_eq!(model_class_for("gemini-2.5-flash"), ModelClass::Smart);
    }

    #[test]
    fn classes_requests() {
        assert_eq!(task_model_class("hi!"), ModelClass::Dumb);
        assert_eq!(
            task_model_class("Compare these two phones"),
            ModelClass::VerySmart
        );
        assert_eq!(task_model_class("open settings"), ModelClass::Smart);
        assert_eq!(task_model_class(&"a".repeat(701)), ModelClass::VerySmart);
        assert_eq!(task_model_class("   "), ModelClass::Smart);
    }

    #[test]
    fn caps_thinking_below_very_smart() {
        assert_eq!(chat_thinking(ModelClass::Dumb), Some(Thinking::Minimal));
        assert_eq!(chat_thinking(ModelClass::Smart), Some(Thinking::Low));
        assert_eq!(chat_thinking(ModelClass::VerySmart), None);
        assert_eq!(chat_thinking(ModelClass::Image), None);
        assert_eq!(
            crate::bridge::call("policy.chat_thinking", serde_json::json!(["smart"])),
            Ok(serde_json::json!("low"))
        );
        assert_eq!(
            crate::bridge::call("policy.chat_thinking", serde_json::json!(["very-smart"])),
            Ok(serde_json::json!(null))
        );
    }

    #[test]
    fn spots_compound_requests() {
        assert!(is_complex_task("Open Settings and then turn on wifi"));
        assert!(is_complex_task("Open Settings. Turn on wifi"));
        assert!(!is_complex_task("Open Settings"));
        // Chains with no verb after the join, or none at all (2026-12-04).
        for chain in [
            "turn on do not disturb, set an alarm for 7",
            "torch on & dnd",
            "turn on the torch with do not disturb",
            "torch on dnd on",
            "torch on karo aur dnd bhi",
            "volume up twice",
            "skip two songs",
            "make me a logo for my cafe, torch on",
            "generate a wallpaper of a sunset & turn on dnd",
            "turn on wifi and bluetooth",
            // Every shared joiner, not just the ones a list here happened to hold.
            "open Settings after that turn on wifi",
            "take a screenshot afterwards share it",
            "reply to Priya, after that the torch",
        ] {
            assert!(is_complex_task(chain), "{chain}");
        }
        for single in [
            "turn on the torch",
            "set a timer for two minutes",
            "draw a cat and a dog",
            "message mum saying I'm late and hungry",
            "turn the torch off please, it's too bright",
            "set an alarm for 7 to wake me up",
            "I have a flight, make sure an alarm wakes me at 7",
        ] {
            assert!(!is_complex_task(single), "{single}");
        }
    }

    #[test]
    fn direct_requests() {
        assert!(is_direct_weather_request(
            "Hey Jarvis, what's the weather like today?"
        ));
        assert!(!is_direct_weather_request("what's the weather in Paris"));
        assert!(is_direct_notification_request(
            "Jarvis, read my notifications aloud."
        ));
        assert!(!is_direct_notification_request(
            "Read my WhatsApp notifications"
        ));
        assert!(is_image_generation_request("draw a cat"));
        assert!(!is_image_generation_request(
            "How do I create a logo in Photoshop?"
        ));
    }
}
