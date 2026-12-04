//! A request as words, for [`super::intents`]: lowercased, punctuation off, number words as
//! digits ("twenty five" → "25"), each word also kept as said (an app's name). And the
//! words that change nothing ("please", "the", "can you", "on my phone"): a command is
//! its own words plus these, and any other word sends the request to the model.

use crate::js;

/// One word of a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Word {
    /// Lowercase; a number word as its digits.
    pub text: String,
    /// As said ("WhatsApp").
    pub said: String,
}

/// A request as words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Said {
    pub words: Vec<Word>,
    /// It ended on "?".
    pub question: bool,
    /// Asked politely: "can you …", "could you …", "would you …", "will you …".
    pub polite: bool,
}

impl Said {
    /// A question rather than a request: "is the torch on?", but not "can you turn on the
    /// torch?". Only the time and the date answer a question directly.
    pub fn asks(&self) -> bool {
        self.question && !self.polite
    }

    /// The words, lowercase.
    pub fn texts(&self) -> Vec<&str> {
        self.words.iter().map(|w| w.text.as_str()).collect()
    }

    /// Nothing but filler ("thanks", "please"): a part of a chain that asks nothing.
    pub fn only_filler(&self) -> bool {
        let words = self.texts();
        let mut i = 0;
        while i < words.len() {
            match filler_at(&words, i) {
                Some(len) => i += len,
                None => return false,
            }
        }
        true
    }
}

/// Words that never change what a command does.
const FILLER: &[&str] = &[
    "please", "pls", "plz", "kindly", "now", "just", "quickly", "quick", "jarvis", "hey", "hi",
    "ok", "okay", "thanks", "thank", "you", "can", "could", "would", "will", "sir", "the", "a",
    "an", "my", "me", "for", "to", "up", "again",
];

/// Runs of words that never change what a command does. "On my phone" would otherwise read
/// as a switch's "on".
const FILLER_PHRASES: &[&str] = &[
    "go ahead and",
    "go ahead",
    "right now",
    "real quick",
    "i want",
    "i need",
    "i'd like",
    "i would like",
    "on my phone",
    "on the phone",
    "on this phone",
    "on phone",
    "on my device",
    "on the device",
];

/// How many words of filler start at `i`, if any.
pub fn filler_at(words: &[&str], i: usize) -> Option<usize> {
    let phrase = FILLER_PHRASES
        .iter()
        .map(|p| p.split(' ').collect::<Vec<_>>())
        .filter(|p| words.get(i..i + p.len()) == Some(p.as_slice()))
        .map(|p| p.len())
        .max();
    phrase.or_else(|| words.get(i).filter(|w| FILLER.contains(w)).map(|_| 1))
}

/// Read `words` (`skip`: those a value already took) as one command: every word is one of
/// `lexicon`'s (the longest run wins) or filler. The lexicon's entries found, each with
/// where it starts and how many words it took, in order; `None` when some word is
/// neither, which leaves the request to the model.
pub fn scan<T: Copy>(
    words: &[&str],
    skip: &[bool],
    lexicon: &[(&str, T)],
) -> Option<Vec<(usize, usize, T)>> {
    let free = |from: usize, len: usize| {
        (from..from + len).all(|j| !skip.get(j).copied().unwrap_or(false))
    };
    let mut found = Vec::new();
    let mut i = 0;
    while i < words.len() {
        if skip.get(i).copied().unwrap_or(false) {
            i += 1;
            continue;
        }
        let entry = lexicon
            .iter()
            .map(|(phrase, tag)| (phrase.split(' ').count(), phrase, *tag))
            .filter(|(len, phrase, _)| {
                free(i, *len)
                    && words
                        .get(i..i + len)
                        .is_some_and(|run| run.iter().copied().eq(phrase.split(' ')))
            })
            .max_by_key(|(len, _, _)| *len);
        let filler = filler_at(words, i).filter(|len| free(i, *len));
        match (entry, filler) {
            (Some((len, _, tag)), Some(f)) if f <= len => {
                found.push((i, len, tag));
                i += len;
            }
            (_, Some(f)) => i += f,
            (Some((len, _, tag)), None) => {
                found.push((i, len, tag));
                i += len;
            }
            (None, None) => return None,
        }
    }
    Some(found)
}

/// `text` as words, or `None` for a negative number ("set volume to -5"), which no
/// command takes.
pub fn said(text: &str) -> Option<Said> {
    let text = js::trim(text).replace(['’', '‘'], "'");
    if js::test(r"(?:^|\s)-\s?\d", "", &text) {
        return None;
    }
    let question = js::test(r"\?[\s.!?]*$", "", &text);
    // "7am" → "7 am", "5min" → "5 min", "40%" → "40 percent", "a.m." → "am".
    let text = js::re(r"(\d)(\p{L})", "u").replace_all(&text, "$1 $2");
    let text = js::re(r"\b([ap])\.\s?m\b\.?", "i").replace_all(&text, " ${1}m ");
    let text = js::re(r"\bo'\s?clock\b|\bo clock\b", "i").replace_all(&text, " oclock ");
    let text = text.replace('%', " percent ");
    let text: String = text
        .chars()
        .map(|c| match c {
            ',' | ';' | '!' | '?' | '"' | '(' | ')' | '-' | '–' | '—' => ' ',
            c => c,
        })
        .collect();
    let raw: Vec<&str> = text
        .split(js::is_js_space)
        .map(|w| w.trim_matches(['.', ':', '\'']))
        .filter(|w| !w.is_empty())
        .collect();
    let words = numbers(&raw);
    let texts: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
    let polite = texts
        .windows(2)
        .any(|w| matches!(w, ["can" | "could" | "would" | "will", "you"]));
    Some(Said {
        words,
        question,
        polite,
    })
}

const UNITS: [&str; 20] = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
];
const TENS: [&str; 8] = [
    "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
];

fn unit_word(w: &str) -> Option<u32> {
    UNITS
        .iter()
        .position(|u| *u == w)
        .and_then(|n| u32::try_from(n).ok())
}

fn tens_word(w: &str) -> Option<u32> {
    TENS.iter()
        .position(|t| *t == w)
        .and_then(|n| u32::try_from(n).ok())
        .map(|n| (n + 2) * 10)
}

/// The words, with number words as digits: "five" → "5", "twenty five" → "25", "a
/// hundred" → "100". "Seven thirty" stays two numbers (a time).
fn numbers(raw: &[&str]) -> Vec<Word> {
    let mut out: Vec<Word> = Vec::with_capacity(raw.len());
    let mut i = 0;
    while let Some(said) = raw.get(i) {
        let lower = said.to_lowercase();
        let next = raw.get(i + 1).map(|w| w.to_lowercase());
        let (text, used) = if let Some(tens) = tens_word(&lower) {
            match next
                .as_deref()
                .and_then(unit_word)
                .filter(|u| (1..10).contains(u))
            {
                Some(unit) => ((tens + unit).to_string(), 2),
                None => (tens.to_string(), 1),
            }
        } else if let Some(unit) = unit_word(&lower) {
            (unit.to_string(), 1)
        } else if lower == "hundred" {
            // "a hundred", "one hundred": the word before was the count.
            if out.last().is_some_and(|w| w.text == "1" || w.text == "a") {
                out.pop();
            }
            ("100".to_owned(), 1)
        } else {
            (lower, 1)
        };
        let said = raw.get(i..i + used).unwrap_or_default().join(" ");
        out.push(Word { text, said });
        i += used;
    }
    out
}

/// A number word or numeral: "5", "1.5".
pub fn number(w: &str) -> Option<f64> {
    if !js::test(r"^\d{1,7}(?:\.\d{1,3})?$", "", w) {
        return None;
    }
    w.parse().ok()
}

/// Any word with a number in it ("5", "7:30", "1.5"): what a learned phrasing leaves open.
pub fn has_digits(w: &str) -> bool {
    w.chars().next().is_some_and(|c| c.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(text: &str) -> Vec<String> {
        said(text)
            .unwrap()
            .words
            .into_iter()
            .map(|w| w.text)
            .collect()
    }

    #[test]
    fn reads_a_request_as_plain_words() {
        assert_eq!(
            texts("Hey Jarvis, set an alarm for 7:30 a.m.!"),
            ["hey", "jarvis", "set", "an", "alarm", "for", "7:30", "am"]
        );
        assert_eq!(
            texts("set a 5-minute timer"),
            ["set", "a", "5", "minute", "timer"]
        );
        assert_eq!(texts("volume to 40%"), ["volume", "to", "40", "percent"]);
        assert_eq!(texts("wake me at 7am"), ["wake", "me", "at", "7", "am"]);
        assert_eq!(texts("seven o'clock"), ["7", "oclock"]);
        assert_eq!(texts("open youtube.com"), ["open", "youtube.com"]);
        assert_eq!(texts("what’s the time?"), ["what's", "the", "time"]);
        assert_eq!(texts("disable auto-rotate."), ["disable", "auto", "rotate"]);
        assert_eq!(said("set volume to -5"), None);
    }

    #[test]
    fn number_words_are_digits() {
        assert_eq!(
            texts("set a timer for twenty five minutes"),
            ["set", "a", "timer", "for", "25", "minutes"]
        );
        assert_eq!(texts("seven thirty pm"), ["7", "30", "pm"]);
        assert_eq!(texts("volume to a hundred"), ["volume", "to", "100"]);
        assert_eq!(texts("ninety"), ["90"]);
        let w = said("open YouTube Music").unwrap();
        assert_eq!(w.words[1].said, "YouTube");
    }

    #[test]
    fn a_question_mark_asks_unless_asked_politely() {
        assert!(said("is the torch on?").unwrap().asks());
        assert!(!said("can you turn on the torch?").unwrap().asks());
        assert!(!said("turn on the torch").unwrap().asks());
    }

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum T {
        On,
        Torch,
    }

    #[test]
    fn scans_a_lexicon_and_filler() {
        let lex = [("on", T::On), ("torch", T::Torch)];
        let scan_of = |text: &str| {
            let s = said(text).unwrap();
            let w = s.texts();
            scan(&w, &vec![false; w.len()], &lex)
                .map(|f| f.into_iter().map(|(_, _, t)| t).collect::<Vec<_>>())
        };
        assert_eq!(scan_of("please torch on now"), Some(vec![T::Torch, T::On]));
        assert_eq!(scan_of("torch on later"), None);
        // "on my phone" is filler, not the switch's "on".
        assert_eq!(scan_of("torch on my phone"), Some(vec![T::Torch]));
        assert!(said("thanks, please").unwrap().only_filler());
        assert!(!said("thanks, torch").unwrap().only_filler());
    }
}
