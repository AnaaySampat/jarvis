//! The `pet` domain: Blip, the small drone that keeps JARVIS company on the home
//! screen. Every decision about it is here — what this install's Blip looks like, what
//! mood it is in, what it does next and how it answers a tap — so the React side only
//! draws it and runs the timers (`src/pet/`).
//!
//! Nothing here keeps state or reads the clock. The look comes from a per-install seed
//! the shell stores; idle acts come from a mulberry32 generator whose state is passed in
//! and handed back. The mood follows only what JARVIS actually observed: a reply is
//! celebrated only when a tool reported success, and a failure earns sympathy, never a
//! cheer (the brain's rule that nothing claims a success its result doesn't show).

use crate::bridge::{run, unknown, CoreError};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "identity" => run(args, |(seed, month, day): (u32, u32, u32)| {
            identity(seed, month, day)
        }),
        "reply_outcome" => run(args, |(states, oks): (Vec<String>, Vec<Value>)| {
            reply_outcome(&states, &oks)
        }),
        "mood" => run(args, |(facts,): (MoodFacts,)| mood(&facts)),
        "next_act" => run(
            args,
            |(personality, mood, rng): (Personality, Mood, u32)| next_act(personality, mood, rng),
        ),
        "react" => run(
            args,
            |(gesture, personality, mood, taps): (Gesture, Personality, Mood, u32)| {
                react(gesture, personality, mood, taps)
            },
        ),
        _ => unknown(name),
    }
}

// ── randomness ──────────────────────────────────────────────────────────────────

/// One step of mulberry32: `(next state, value in [0, 1))`. Small, fast and the same
/// on every platform, so a seed always draws the same Blip.
pub fn mulberry32(state: u32) -> (u32, f64) {
    let t = state.wrapping_add(0x6D2B_79F5);
    let mut r = (t ^ (t >> 15)).wrapping_mul(t | 1);
    r ^= r.wrapping_add((r ^ (r >> 7)).wrapping_mul(r | 61));
    let out = r ^ (r >> 14);
    (t, f64::from(out) / 4_294_967_296.0)
}

/// A generator over [`mulberry32`] for the draws one decision needs.
struct Draw(u32);

impl Draw {
    fn next(&mut self) -> f64 {
        let (state, value) = mulberry32(self.0);
        self.0 = state;
        value
    }

    /// An index into `weights`, chosen in proportion to them.
    fn weighted<T: Copy>(&mut self, weights: &[(T, u32)]) -> Option<T> {
        let total: u32 = weights.iter().map(|(_, w)| w).sum();
        let mut at = self.next() * f64::from(total);
        for &(item, w) in weights {
            if at < f64::from(w) {
                return Some(item);
            }
            at -= f64::from(w);
        }
        weights.last().map(|&(item, _)| item)
    }

    /// A whole number in `lo..=hi`.
    fn between(&mut self, lo: u32, hi: u32) -> u32 {
        let span = f64::from(hi.saturating_sub(lo) + 1);
        // `next` is below 1, so the product is below `span`; `as` saturates anyway.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let step = (self.next() * span).floor() as u32;
        lo + step.min(hi.saturating_sub(lo))
    }
}

// ── identity ────────────────────────────────────────────────────────────────────

/// How a Blip behaves when nothing is going on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Personality {
    /// Looks around, scans, tilts its head.
    Curious,
    /// Blinks slowly, yawns, dozes off early.
    Sleepy,
    /// Spins and hops; can't sit still.
    Zippy,
    /// Waves and beeps at you.
    Cheerful,
}

/// What this install's Blip looks like and how it behaves. The colours themselves are
/// the stylesheet's (`src/pet/pet.css`); these are the names it styles.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Identity {
    pub name: &'static str,
    /// The shell colour: one of [`SHELLS`], or `"prism"` for a shiny one.
    pub shell: &'static str,
    pub antenna: &'static str,
    /// What it wears: `"none"`, one of [`ACCESSORIES`], or a seasonal one on its days.
    pub accessory: &'static str,
    pub personality: Personality,
    /// One install in 256 gets an iridescent shell.
    pub shiny: bool,
    /// Size, as a factor (0.92 – 1.08), so two Blips side by side differ a little.
    pub scale: f64,
}

pub const SHELLS: [&str; 7] = [
    "pearl", "graphite", "titanium", "copper", "cobalt", "mint", "sunset",
];
const ANTENNAS: [(&str, u32); 4] = [("whip", 4), ("twin", 3), ("dish", 2), ("bulb", 2)];
pub const ACCESSORIES: [&str; 5] = ["scarf", "headset", "bowtie", "cap", "monocle"];
const PERSONALITIES: [(Personality, u32); 4] = [
    (Personality::Curious, 3),
    (Personality::Sleepy, 2),
    (Personality::Zippy, 2),
    (Personality::Cheerful, 3),
];

/// The accessory a date calls for, if any (month 1–12).
fn seasonal(month: u32, day: u32) -> Option<&'static str> {
    match (month, day) {
        (12, 24..=26) => Some("santa"),
        (12, 31) | (1, 1) => Some("party"),
        (10, 24..=31) => Some("witch"),
        (2, 14) => Some("heart"),
        _ => None,
    }
}

/// The Blip a seed draws, dressed for the date (`month` 1–12, `day` 1–31). The same
/// seed always draws the same Blip; only the seasonal accessory changes with the date.
pub fn identity(seed: u32, month: u32, day: u32) -> Identity {
    let mut d = Draw(seed);
    let shell_at = usize::try_from(d.between(0, 6)).unwrap_or(0);
    let shell = SHELLS.get(shell_at).copied().unwrap_or("pearl");
    let antenna = d.weighted(&ANTENNAS).unwrap_or("whip");
    // Four in ten wear nothing; the rest pick one of the five.
    let worn = d.between(0, 9);
    let accessory = match worn {
        0..=3 => "none",
        n => ACCESSORIES
            .get(usize::try_from(n - 4).unwrap_or(0) % ACCESSORIES.len())
            .copied()
            .unwrap_or("none"),
    };
    let personality = d.weighted(&PERSONALITIES).unwrap_or(Personality::Curious);
    let shiny = d.between(0, 255) == 0;
    let scale = f64::from(92 + d.between(0, 16)) / 100.0;
    Identity {
        name: "Blip",
        shell: if shiny { "prism" } else { shell },
        antenna,
        accessory: seasonal(month, day).unwrap_or(accessory),
        personality,
        shiny,
        scale,
    }
}

// ── mood ────────────────────────────────────────────────────────────────────────

/// How the last finished reply went, as far as its own results say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    /// A tool reported success and nothing failed or went unconfirmed.
    Succeeded,
    /// A tool reported failure.
    Failed,
    /// A tool ran but whether it worked couldn't be confirmed.
    Unsure,
    /// Nothing ran (a plain answer), or the user stopped it.
    None,
}

/// A finished reply's outcome from its tool rows' states (`toolActivity[].state`) and
/// its cards' `ok` flags. Failure wins, then doubt; success needs a positive report.
pub fn reply_outcome(states: &[String], card_oks: &[Value]) -> Outcome {
    let state = |s: &str| states.iter().any(|x| x == s);
    if state("failed") || card_oks.iter().any(|ok| *ok == Value::Bool(false)) {
        return Outcome::Failed;
    }
    if state("unconfirmed") {
        return Outcome::Unsure;
    }
    if state("completed") || card_oks.iter().any(|ok| *ok == Value::Bool(true)) {
        return Outcome::Succeeded;
    }
    Outcome::None
}

/// What the mood is decided from. Times are milliseconds; `hour` is local (0–23).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoodFacts {
    /// The HUD status: idle, listening, thinking, working or speaking.
    #[serde(default)]
    pub status: String,
    /// The app is still starting.
    #[serde(default)]
    pub booting: bool,
    /// The network is reachable (`navigator.onLine`).
    #[serde(default = "yes")]
    pub online: bool,
    /// How the last reply went, and how long ago it finished.
    #[serde(default)]
    pub outcome: Option<Outcome>,
    #[serde(default)]
    pub outcome_age_ms: f64,
    /// How long nothing has happened.
    #[serde(default)]
    pub idle_ms: f64,
    #[serde(default)]
    pub hour: u32,
}

const fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mood {
    Booting,
    Listening,
    Thinking,
    Working,
    Speaking,
    /// Offline: it paces and looks around for the signal.
    Worried,
    /// The last thing failed.
    Concerned,
    /// The last thing ran but couldn't be confirmed.
    Unsure,
    /// The last thing worked.
    Proud,
    /// Answered; a small nod.
    Content,
    Sleepy,
    Idle,
}

/// How long each reaction to a finished reply lasts.
const PROUD_MS: f64 = 6_000.0;
const CONCERNED_MS: f64 = 10_000.0;
const UNSURE_MS: f64 = 8_000.0;
const CONTENT_MS: f64 = 2_500.0;
/// Idle this long and it dozes off; at night, sooner.
const SLEEPY_IDLE_MS: f64 = 5.0 * 60_000.0;
const NIGHT_IDLE_MS: f64 = 60_000.0;

/// The mood right now. What the user is doing comes first, then the connection, then
/// how the last reply went, then the time of day.
pub fn mood(f: &MoodFacts) -> Mood {
    if f.booting {
        return Mood::Booting;
    }
    match f.status.as_str() {
        "listening" => return Mood::Listening,
        "thinking" => return Mood::Thinking,
        "working" => return Mood::Working,
        "speaking" => return Mood::Speaking,
        _ => {}
    }
    if !f.online {
        return Mood::Worried;
    }
    let recent = |ms: f64| f.outcome_age_ms >= 0.0 && f.outcome_age_ms < ms;
    match f.outcome {
        Some(Outcome::Failed) if recent(CONCERNED_MS) => return Mood::Concerned,
        Some(Outcome::Unsure) if recent(UNSURE_MS) => return Mood::Unsure,
        Some(Outcome::Succeeded) if recent(PROUD_MS) => return Mood::Proud,
        Some(Outcome::None) if recent(CONTENT_MS) => return Mood::Content,
        _ => {}
    }
    let night = f.hour >= 23 || f.hour < 6;
    if f.idle_ms >= SLEEPY_IDLE_MS || (night && f.idle_ms >= NIGHT_IDLE_MS) {
        return Mood::Sleepy;
    }
    Mood::Idle
}

// ── acts ────────────────────────────────────────────────────────────────────────

/// A short animation Blip plays (`.blip--act-<name>` in pet.css).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Act {
    Blink,
    Look,
    Scan,
    Tilt,
    Spin,
    Hop,
    Wave,
    Beep,
    Yawn,
    Doze,
    Stretch,
    Startle,
    Wake,
    Pet,
    Dizzy,
    Nod,
}

impl Act {
    /// How long the animation runs; the stylesheet's durations match.
    pub const fn duration_ms(self) -> u32 {
        match self {
            Act::Blink => 240,
            Act::Look => 1_400,
            Act::Scan => 1_600,
            Act::Tilt => 1_200,
            Act::Spin => 900,
            Act::Hop => 700,
            Act::Wave => 1_300,
            Act::Beep => 900,
            Act::Yawn => 1_800,
            Act::Doze => 3_000,
            Act::Stretch => 1_500,
            Act::Startle => 600,
            Act::Wake => 900,
            Act::Pet => 1_600,
            Act::Dizzy => 1_800,
            Act::Nod => 700,
        }
    }
}

/// The next idle act: play `act` after `delay_ms`, for `duration_ms`; draw the one
/// after that from `rng`. `act` is `None` while Blip has something better to do (the
/// user is talking, a reply just landed): the shell asks again after the delay.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActStep {
    pub act: Option<Act>,
    pub delay_ms: u32,
    pub duration_ms: u32,
    pub rng: u32,
}

fn idle_acts(p: Personality) -> &'static [(Act, u32)] {
    match p {
        Personality::Curious => &[
            (Act::Blink, 4),
            (Act::Look, 3),
            (Act::Scan, 3),
            (Act::Tilt, 3),
            (Act::Spin, 1),
            (Act::Hop, 1),
            (Act::Wave, 1),
            (Act::Beep, 1),
        ],
        Personality::Sleepy => &[
            (Act::Blink, 5),
            (Act::Yawn, 3),
            (Act::Stretch, 2),
            (Act::Look, 1),
            (Act::Tilt, 1),
            (Act::Scan, 1),
        ],
        Personality::Zippy => &[
            (Act::Spin, 3),
            (Act::Hop, 3),
            (Act::Blink, 3),
            (Act::Scan, 2),
            (Act::Look, 2),
            (Act::Beep, 2),
            (Act::Wave, 1),
        ],
        Personality::Cheerful => &[
            (Act::Blink, 4),
            (Act::Wave, 3),
            (Act::Beep, 3),
            (Act::Hop, 2),
            (Act::Look, 1),
            (Act::Spin, 1),
            (Act::Tilt, 1),
        ],
    }
}

const SLEEPY_ACTS: [(Act, u32); 4] = [
    (Act::Doze, 5),
    (Act::Blink, 2),
    (Act::Yawn, 2),
    (Act::Stretch, 1),
];

/// The idle delay range for a personality, in milliseconds.
const fn idle_delay(p: Personality) -> (u32, u32) {
    match p {
        Personality::Zippy => (2_500, 6_000),
        Personality::Cheerful => (3_000, 7_000),
        Personality::Curious => (3_500, 8_000),
        Personality::Sleepy => (5_000, 12_000),
    }
}

/// What Blip does next in `mood`, drawn from `rng`.
pub fn next_act(personality: Personality, mood: Mood, rng: u32) -> ActStep {
    let mut d = Draw(rng);
    let (act, (lo, hi)) = match mood {
        Mood::Idle => (d.weighted(idle_acts(personality)), idle_delay(personality)),
        Mood::Sleepy => (d.weighted(&SLEEPY_ACTS), (6_000, 14_000)),
        // Offline: it glances around now and then, looking for the signal.
        Mood::Worried => (Some(Act::Look), (4_000, 8_000)),
        _ => (None, (2_000, 2_000)),
    };
    let delay_ms = d.between(lo, hi);
    ActStep {
        act,
        delay_ms,
        duration_ms: act.map_or(0, Act::duration_ms),
        rng: d.0,
    }
}

/// A touch on Blip.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Gesture {
    Tap,
    Hold,
}

/// The act a touch gets. `taps` counts the taps in the last few seconds, this one
/// included: poke it enough and it gets dizzy.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reaction {
    pub act: Act,
    pub duration_ms: u32,
}

pub fn react(gesture: Gesture, personality: Personality, mood: Mood, taps: u32) -> Reaction {
    let act = match (gesture, mood) {
        (Gesture::Hold, _) => Act::Pet,
        (Gesture::Tap, _) if taps >= 5 => Act::Dizzy,
        (Gesture::Tap, Mood::Sleepy | Mood::Booting) => Act::Wake,
        // Busy: a nod, so a stray tap doesn't distract from the work.
        (
            Gesture::Tap,
            Mood::Listening | Mood::Thinking | Mood::Working | Mood::Speaking | Mood::Worried,
        ) => Act::Nod,
        (Gesture::Tap, _) => match personality {
            Personality::Curious => Act::Tilt,
            Personality::Sleepy => Act::Startle,
            Personality::Zippy => Act::Spin,
            Personality::Cheerful => Act::Wave,
        },
    };
    Reaction {
        act,
        duration_ms: act.duration_ms(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mulberry32_matches_the_reference_sequence() {
        // The JavaScript reference (`mulberry32(1)` from the original gist) gives
        // 0.6270739405881613, 0.002735721180215478, 0.5274470399599522.
        let (s1, a) = mulberry32(1);
        let (s2, b) = mulberry32(s1);
        let (_, c) = mulberry32(s2);
        assert!((a - 0.627_073_940_588_161_3).abs() < 1e-15);
        assert!((b - 0.002_735_721_180_215_478).abs() < 1e-15);
        assert!((c - 0.527_447_039_959_952_2).abs() < 1e-15);
    }

    #[test]
    fn a_seed_always_draws_the_same_blip() {
        assert_eq!(identity(42, 6, 1), identity(42, 6, 1));
        let all: Vec<Identity> = (0..2_000).map(|s| identity(s, 6, 1)).collect();
        for shell in SHELLS {
            assert!(all.iter().any(|b| b.shell == shell), "{shell} never drawn");
        }
        assert!(all.iter().any(|b| b.accessory == "none"));
        assert!(all.iter().all(|b| (0.92..=1.08).contains(&b.scale)));
        let shiny = all.iter().filter(|b| b.shiny).count();
        assert!((1..30).contains(&shiny), "{shiny} shiny in 2000");
        assert!(all.iter().filter(|b| b.shiny).all(|b| b.shell == "prism"));
    }

    #[test]
    fn the_date_dresses_it() {
        assert_eq!(identity(7, 12, 25).accessory, "santa");
        assert_eq!(identity(7, 1, 1).accessory, "party");
        assert_eq!(identity(7, 10, 31).accessory, "witch");
        assert_eq!(identity(7, 2, 14).accessory, "heart");
        // Everything else stays the same Blip.
        let (a, b) = (identity(7, 12, 25), identity(7, 6, 1));
        assert_eq!(
            (a.shell, a.personality, a.scale),
            (b.shell, b.personality, b.scale)
        );
    }

    #[test]
    fn only_a_reported_success_is_celebrated() {
        let s = |v: &[&str]| v.iter().map(|x| (*x).to_owned()).collect::<Vec<_>>();
        assert_eq!(reply_outcome(&s(&["completed"]), &[]), Outcome::Succeeded);
        assert_eq!(
            reply_outcome(&s(&["completed", "failed"]), &[]),
            Outcome::Failed
        );
        assert_eq!(
            reply_outcome(&s(&["completed", "unconfirmed"]), &[]),
            Outcome::Unsure
        );
        assert_eq!(reply_outcome(&s(&["stopped"]), &[]), Outcome::None);
        assert_eq!(reply_outcome(&[], &[]), Outcome::None);
        assert_eq!(
            reply_outcome(&[], &[Value::Bool(true), Value::Bool(false)]),
            Outcome::Failed
        );
        assert_eq!(reply_outcome(&[], &[Value::Bool(true)]), Outcome::Succeeded);
        // A card without an `ok` says nothing either way.
        assert_eq!(reply_outcome(&[], &[Value::Null]), Outcome::None);
    }

    fn facts() -> MoodFacts {
        MoodFacts {
            status: "idle".into(),
            booting: false,
            online: true,
            outcome: None,
            outcome_age_ms: 0.0,
            idle_ms: 0.0,
            hour: 14,
        }
    }

    #[test]
    fn the_mood_follows_what_is_happening() {
        assert_eq!(mood(&facts()), Mood::Idle);
        assert_eq!(
            mood(&MoodFacts {
                booting: true,
                ..facts()
            }),
            Mood::Booting
        );
        assert_eq!(
            mood(&MoodFacts {
                status: "listening".into(),
                online: false,
                ..facts()
            }),
            Mood::Listening
        );
        assert_eq!(
            mood(&MoodFacts {
                online: false,
                ..facts()
            }),
            Mood::Worried
        );
        let after = |outcome, age| MoodFacts {
            outcome: Some(outcome),
            outcome_age_ms: age,
            ..facts()
        };
        assert_eq!(mood(&after(Outcome::Succeeded, 1_000.0)), Mood::Proud);
        assert_eq!(mood(&after(Outcome::Succeeded, 7_000.0)), Mood::Idle);
        assert_eq!(mood(&after(Outcome::Failed, 7_000.0)), Mood::Concerned);
        assert_eq!(mood(&after(Outcome::Unsure, 1_000.0)), Mood::Unsure);
        assert_eq!(mood(&after(Outcome::None, 1_000.0)), Mood::Content);
    }

    #[test]
    fn it_dozes_off_when_left_alone_and_sooner_at_night() {
        let idle = |ms, hour| MoodFacts {
            idle_ms: ms,
            hour,
            ..facts()
        };
        assert_eq!(mood(&idle(120_000.0, 14)), Mood::Idle);
        assert_eq!(mood(&idle(300_000.0, 14)), Mood::Sleepy);
        assert_eq!(mood(&idle(120_000.0, 23)), Mood::Sleepy);
        assert_eq!(mood(&idle(120_000.0, 3)), Mood::Sleepy);
        assert_eq!(mood(&idle(30_000.0, 3)), Mood::Idle);
    }

    #[test]
    fn idle_acts_follow_the_personality_and_stop_while_busy() {
        let mut rng = 9;
        let mut seen = Vec::new();
        for _ in 0..400 {
            let step = next_act(Personality::Zippy, Mood::Idle, rng);
            assert!((2_500..=6_000).contains(&step.delay_ms));
            assert_eq!(step.duration_ms, step.act.map_or(0, Act::duration_ms));
            seen.extend(step.act);
            rng = step.rng;
        }
        assert!(seen.contains(&Act::Spin) && seen.contains(&Act::Hop));
        assert!(!seen.contains(&Act::Doze), "doze is for a sleepy mood");

        let busy = next_act(Personality::Zippy, Mood::Thinking, 9);
        assert_eq!(busy.act, None);
        assert_eq!(busy.duration_ms, 0);
        assert!(next_act(Personality::Cheerful, Mood::Sleepy, 3)
            .act
            .is_some());
    }

    #[test]
    fn a_touch_gets_an_answer() {
        let tap = |p, m, n| react(Gesture::Tap, p, m, n).act;
        assert_eq!(
            react(Gesture::Hold, Personality::Zippy, Mood::Idle, 0).act,
            Act::Pet
        );
        assert_eq!(tap(Personality::Zippy, Mood::Idle, 1), Act::Spin);
        assert_eq!(tap(Personality::Cheerful, Mood::Idle, 1), Act::Wave);
        assert_eq!(tap(Personality::Zippy, Mood::Sleepy, 1), Act::Wake);
        assert_eq!(tap(Personality::Zippy, Mood::Thinking, 1), Act::Nod);
        assert_eq!(tap(Personality::Curious, Mood::Idle, 5), Act::Dizzy);
    }
}
