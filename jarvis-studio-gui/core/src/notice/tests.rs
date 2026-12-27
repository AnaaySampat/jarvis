#![allow(clippy::indexing_slicing)]
use super::limits::{apply, counts, heard, look, Level, Look};
use super::*;
use crate::bridge::call;
use crate::schedule::mission::{date_of, day_number};
use crate::study::revise::{agenda_with_blocks, topic_key};
use crate::study::sheet::{Class, Week};
use crate::study::week::agenda_with;
use serde_json::json;

const H: i64 = 60;

/// A moment: `at("2027-02-03", 21, 0)`. 2027-02-01 is a Monday.
fn at(date: &str, h: i64, m: i64) -> i64 {
    day_number(date).unwrap() * DAY + h * H + m
}
const MON: &str = "2027-02-01";
const TUE: &str = "2027-02-02";
const WED: &str = "2027-02-03";

fn class(kind: &str, topic: &str, start: &str, end: &str) -> Class {
    Class {
        kind: kind.into(),
        topic: topic.into(),
        note: String::new(),
        start: start.into(),
        end: end.into(),
    }
}
fn day(date: &str, classes: Vec<Class>) -> Day {
    Day {
        date: date.into(),
        classes,
        off: String::new(),
        doubts: vec![],
    }
}
fn agenda_of(days: &[Day]) -> Agenda {
    let week = Week {
        batch: String::new(),
        from: days[0].date.clone(),
        to: days[days.len() - 1].date.clone(),
        days: days.to_vec(),
    };
    agenda_with(Agenda::new(), &week, "2000-01-01").data
}
fn answer(topic: &str, date: &str, answer: &str) -> Answer {
    Answer {
        id: format!("{date}|{}", topic_key(topic)),
        topic: topic.into(),
        date: date.into(),
        answer: answer.into(),
        at: 1.0,
    }
}
fn own(agenda: &mut Agenda, date: &str, time: &str, task: &str, end: Option<&str>) {
    let mut row = json!({"time": time, "task": task, "date": date});
    if let Some(e) = end {
        row["end"] = e.into();
    }
    agenda
        .entry("own".into())
        .or_default()
        .push(serde_json::from_value(row).unwrap());
}
fn facts(now: i64, days: Vec<Day>) -> Facts {
    Facts {
        now,
        can_ring: true,
        agenda: agenda_of(&days),
        days,
        answers: vec![],
        yes: vec![],
        calendar: vec![],
        alarm: None,
        alarm_changed: false,
        in_front: false,
        restarted: false,
        ask_at: None,
        asked: None,
        lead: 60,
        h24: true,
        off: vec![],
    }
}
/// Vectors early tomorrow, and a day after it so the timetable isn't over.
fn early() -> Vec<Day> {
    vec![
        day(MON, vec![class("lecture", "Heat", "10:00", "12:00")]),
        day(TUE, vec![class("lecture", "Vectors", "07:30", "09:00")]),
        day(WED, vec![class("lecture", "Optics", "12:00", "13:00")]),
        day("2027-02-08", vec![]),
    ]
}
fn first(f: &Facts) -> Look {
    look(f, History::default())
}
fn about(n: &Notice) -> About {
    About {
        key: n.key.clone(),
        kind: n.kind,
        parts: n.parts.clone(),
    }
}

// ── The alarm ───────────────────────────────────────────────────────────────

#[test]
fn a_class_before_the_first_alarm_is_said_in_the_evening() {
    let mut f = facts(at(MON, 21, 0), early());
    f.alarm = Some(at(TUE, 7, 15));
    let n = first(&f).ring.unwrap();
    assert_eq!(
        n.text,
        "Vectors starts at 7:30 tomorrow, but your first alarm is 7:15."
    );
    assert_eq!(n.button, "Add 6:30 alarm");
    assert_eq!(n.act, Act::Alarm { at: at(TUE, 6, 30) });
    f.h24 = false;
    assert_eq!(first(&f).ring.unwrap().button, "Add 6:30 AM alarm");
    // An alarm under the lead time that still leaves half an hour was the user's choice.
    f.alarm = Some(at(TUE, 7, 0));
    assert_eq!(first(&f).ring, None);
}

#[test]
fn before_nine_only_a_changed_alarm_makes_it_ring() {
    let mut f = facts(at(MON, 18, 30), early());
    f.alarm = Some(at(TUE, 8, 0));
    let l = first(&f);
    assert_eq!((l.ring, l.card.len(), l.next), (None, 1, at(MON, 21, 0)));
    f.alarm_changed = true;
    let l = first(&f);
    assert!(l.ring.is_some());
    // A look later that evening leaves it up.
    f.alarm_changed = false;
    f.now += 20;
    let l = look(&f, l.history);
    assert_eq!((l.ring, l.down), (None, vec![]));
}

#[test]
fn no_alarm_waits_until_half_past_ten() {
    let mut f = facts(at(MON, 21, 0), early());
    let l = first(&f);
    assert_eq!((l.ring, l.next), (None, at(MON, 22, 30)));
    f.now = at(MON, 22, 30);
    let n = first(&f).ring.unwrap();
    assert_eq!(
        n.text,
        "Vectors starts at 7:30 tomorrow, and you have no alarm."
    );
    // Not in the quiet hours; the card still has it.
    f.now = at(MON, 23, 0);
    let l = first(&f);
    assert_eq!((l.ring, l.card.len()), (None, 1));
    f.now = at(TUE, 0, 30);
    assert!(first(&f).card[0].text.contains("7:30 today"));
    // A late class needs none.
    f.now = at(TUE, 22, 30);
    assert_eq!(first(&f).card, vec![]);
}

#[test]
fn an_alarm_before_that_morning_hides_the_rest_so_nothing_is_claimed() {
    let mut f = facts(at(MON, 22, 30), early());
    f.alarm = Some(at(MON, 23, 30));
    assert_eq!(first(&f).card, vec![]);
}

#[test]
fn an_alarm_set_after_the_warning_takes_it_down_as_done() {
    let mut f = facts(at(MON, 22, 30), early());
    let l = first(&f);
    f.now += 5;
    f.alarm = Some(at(TUE, 6, 30));
    let key = l.ring.unwrap().key;
    let l = look(&f, l.history);
    assert_eq!(l.down, vec![key]);
    assert_eq!(l.history.told[0].end, "yes");
}

#[test]
fn the_calendar_counts_too_but_not_its_copy_of_an_agenda_row() {
    let mut f = facts(at(TUE, 21, 0), early());
    let event = |id: f64, start: i64| Event {
        id,
        title: " Mock test ".into(),
        start,
        end: start + 60,
        all_day: false,
        declined: false,
    };
    f.alarm = Some(at(WED, 7, 15));
    f.calendar = vec![event(5.0, at(WED, 7, 0))];
    assert_eq!(
        first(&f).ring.unwrap().text,
        "Mock test starts at 7:00 tomorrow, but your first alarm is 7:15."
    );
    f.calendar[0].declined = true;
    assert_eq!(first(&f).ring, None);
    f.calendar = vec![event(5.0, at(WED, 12, 30))];
    assert_eq!(first(&f).card.len(), 1);
    own(&mut f.agenda, WED, "12:30", "Mock test", None);
    let rows = f.agenda.get_mut("own").unwrap();
    rows[0].calendar_event_id = Some(5.0);
    assert_eq!(first(&f).card.len(), 1, "said once, from the agenda");
    // Its copy in the calendar is what the alarm goes by.
    f.calendar = vec![event(5.0, at(WED, 7, 0))];
    f.agenda.get_mut("own").unwrap()[0].time = "07:00".into();
    assert_eq!(first(&f).ring.unwrap().kind, Kind::Alarm);
}

// ── Revision ────────────────────────────────────────────────────────────────

fn before_a_test() -> Facts {
    let days = vec![
        day(MON, vec![class("lecture", "Heat", "10:00", "12:00")]),
        day("2027-02-04", vec![class("test", "UT-4", "11:00", "12:00")]),
        day("2027-02-12", vec![]),
    ];
    let mut f = facts(at(MON, 18, 45), days);
    f.answers = vec![answer("Heat", MON, "shaky")];
    f.ask_at = Some(18 * H);
    f
}

#[test]
fn a_shaky_topic_before_a_test_gets_a_free_hour() {
    let f = before_a_test();
    let n = first(&f).ring.unwrap();
    assert_eq!(n.title, "Test on Thursday");
    assert_eq!(
        n.text,
        "You called Heat shaky. You’re free today 19:15 to 19:55."
    );
    assert_eq!(n.button, "Put it in my days");
    assert_eq!(n.until, at(MON, 19, 15));
    assert!(n.why[1].contains("You said “Shaky”"), "{:?}", n.why);
}

#[test]
fn a_yes_the_app_has_not_taken_counts_as_planned() {
    let mut f = before_a_test();
    let l = first(&f);
    let n = l.ring.unwrap();
    let h = heard(l.history, about(&n), "yes", f.now);
    f.yes = vec![Yes {
        key: n.key,
        title: n.title,
        act: n.act,
    }];
    f.now = at(TUE, 9, 0);
    assert_eq!(look(&f, h).card, vec![]);
}

#[test]
fn a_yes_whose_hour_was_taken_is_offered_again_and_says_so() {
    let mut f = before_a_test();
    let l = first(&f);
    let n = l.ring.unwrap();
    let h = heard(l.history, about(&n), "yes", f.now);
    let h = heard(h, about(&n), "taken", f.now);
    f.now = at(TUE, 9, 0);
    let l = look(&f, h);
    assert_eq!(l.ring, None);
    let text = &l.card[0].text;
    assert!(
        text.starts_with("A time you said yes to was taken. You called Heat"),
        "{text}"
    );
}

#[test]
fn a_new_shaky_topic_rings_again_and_an_old_one_does_not() {
    let mut f = before_a_test();
    let l = first(&f);
    f.now = at(TUE, 9, 0);
    let l = look(&f, l.history);
    assert_eq!((&l.ring, l.card.len()), (&None, 1), "it waits on the card");
    f.answers.push(answer("Optics", MON, "lost"));
    let l = look(&f, l.history);
    let n = l.ring.unwrap();
    assert!(
        n.text.starts_with("You called Optics lost and Heat shaky."),
        "{}",
        n.text
    );
    assert_eq!(n.button, "Put 3 in my days");
}

#[test]
fn nothing_rings_close_to_the_evening_question() {
    let mut f = before_a_test();
    f.now = at(MON, 17, 45);
    let l = first(&f);
    assert_eq!((l.ring, l.next), (None, at(MON, 18, 30)));
    // A day without a question has none to keep away from.
    f.agenda.clear();
    assert!(first(&f).ring.is_some());
}

#[test]
fn a_far_test_is_not_mentioned() {
    let mut f = before_a_test();
    f.now = at("2027-01-31", 12, 0);
    assert_eq!(first(&f).card, vec![]);
}

// ── Two things at once, and the end of the timetable ────────────────────────

#[test]
fn only_a_proven_overlap_is_said() {
    let says = |time: &str, end: Option<&str>| {
        let mut f = facts(at(MON, 13, 0), early());
        own(&mut f.agenda, WED, time, "Dentist", end);
        first(&f).card.first().map(|n| n.text.clone())
    };
    let clash = Some("Dentist at 12:30 is during Optics.".to_owned());
    assert_eq!(says("12:30", None), clash);
    assert_eq!(says("12:30", Some("14:00")), clash);
    assert_eq!(says("11:30", None), None, "it may be over by twelve");
    assert!(says("11:30", Some("12:15")).is_some());
    assert_eq!(says("13:00", None), None);
    // The hours at the centre hold the class.
    assert_eq!(says("11:00", Some("14:00")), None);
    assert_eq!(says("sometime", None), None);
}

#[test]
fn the_end_of_the_timetable_is_said_that_evening_and_then_left() {
    let days = vec![day(MON, vec![class("lecture", "Heat", "10:00", "12:00")])];
    let mut f = facts(at(MON, 12, 30), days);
    let l = first(&f);
    assert_eq!((l.card.len(), l.next), (0, at(MON, 19, 0)));
    f.now = at(MON, 19, 0);
    assert_eq!(first(&f).ring.unwrap().title, "No timetable after today");
    f.now = at(WED, 9, 0);
    assert_eq!(first(&f).ring.unwrap().title, "Your timetable is over");
    f.now = at("2027-02-04", 9, 0);
    assert_eq!(first(&f).card, vec![]);
    f.days.clear();
    assert_eq!(first(&f).card, vec![], "there never was one");
}

// ── Limits ──────────────────────────────────────────────────────────────────

/// Six different things to say on one day.
fn busy() -> Facts {
    let mut f = facts(at(MON, 7, 0), early());
    for (time, what) in [
        ("12:10", "One"),
        ("12:20", "Two"),
        ("12:30", "Three"),
        ("12:40", "Four"),
        ("12:50", "Five"),
        ("12:55", "Six"),
    ] {
        own(&mut f.agenda, WED, time, what, None);
    }
    f
}

/// Looks when told to until `end`; the moments something rang.
fn run_until(f: &mut Facts, mut h: History, end: i64) -> (Vec<(i64, Notice)>, History) {
    let mut rang = Vec::new();
    while f.now < end {
        let l = look(f, h);
        assert!(l.next > f.now);
        rang.extend(l.ring.map(|n| (f.now, n)));
        h = l.history;
        f.now = l.next;
    }
    (rang, h)
}

#[test]
fn six_reasons_ring_twice_and_one_of_them_is_the_alarm() {
    let mut f = busy();
    let (rang, _) = run_until(&mut f, History::default(), at(TUE, 0, 0));
    let said: Vec<_> = rang.iter().map(|(t, n)| (*t, n.kind)).collect();
    assert_eq!(
        said,
        [
            (at(MON, 7, 0), Kind::Overlap),
            (at(MON, 22, 30), Kind::Alarm)
        ]
    );
    // With tomorrow's alarm settled, both are free; half an hour apart.
    let mut f = busy();
    f.alarm = Some(at(TUE, 6, 30));
    let (rang, _) = run_until(&mut f, History::default(), at(TUE, 0, 0));
    let said: Vec<_> = rang.iter().map(|(t, _)| *t).collect();
    assert_eq!(said, [at(MON, 7, 0), at(MON, 7, 30)]);
}

#[test]
fn nothing_rings_during_a_class_or_with_jarvis_open() {
    let mut f = busy();
    f.now = at(MON, 10, 30);
    let l = first(&f);
    assert_eq!((l.ring, l.next), (None, at(MON, 12, 0)));
    f.now = at(MON, 9, 0);
    f.can_ring = false;
    let l = first(&f);
    assert_eq!((l.ring, l.card.len(), l.next), (None, 6, at(MON, 9, 30)));
    assert_eq!(l.history, History::default());
}

#[test]
fn seen_on_the_home_card_is_said_except_the_alarm() {
    let mut f = busy();
    let card = first(&f).card;
    let h = card
        .iter()
        .fold(History::default(), |h, n| heard(h, about(n), "seen", f.now));
    let (rang, _) = run_until(&mut f, h, at(TUE, 0, 0));
    assert_eq!(rang.len(), 1);
    assert_eq!(rang[0].1.kind, Kind::Alarm);
    let h = heard(History::default(), about(&rang[0].1), "seen", f.now);
    assert_eq!(h, History::default());
}

#[test]
fn not_needed_twice_goes_to_the_card_and_twice_more_off() {
    let f = busy();
    let card = first(&f).card;
    let no = |h, n: &Notice| heard(h, about(n), "no", f.now);
    let h = no(no(History::default(), &card[0]), &card[1]);
    let l = look(&f, h.clone());
    assert_eq!((l.ring, l.card.len()), (None, 4));
    assert_eq!(counts(&h)[2].level, Level::Card);
    let h = no(no(h, &card[2]), &card[3]);
    let l = look(&f, h.clone());
    assert_eq!((l.card, l.quieted), (vec![], vec![Kind::Overlap]));
    // Switched on again: what was said before is over.
    let mut again = h.clone();
    again.since.insert("overlap".into(), f.now + 1);
    assert_eq!(look(&f, again).card.len(), 2);
    // One that was used starts the count again.
    let h = no(
        heard(
            no(History::default(), &card[0]),
            about(&card[1]),
            "opened",
            f.now,
        ),
        &card[2],
    );
    assert_eq!(counts(&h)[2].level, Level::Rings);
}

#[test]
fn one_android_did_not_take_was_never_said() {
    let f = busy();
    let l = first(&f);
    let h = heard(l.history, about(&l.ring.unwrap()), "failed", f.now);
    assert_eq!(h, History::default());
}

#[test]
fn what_is_no_longer_true_comes_down_and_is_not_counted_as_ignored() {
    let mut f = busy();
    let l = first(&f);
    let key = l.ring.unwrap().key;
    f.agenda.remove("own");
    f.now += 5;
    let l = look(&f, l.history);
    assert_eq!(l.down, [key]);
    let c = &counts(&l.history)[2];
    assert_eq!((c.shown, c.acted, c.no, c.ignored), (1, 0, 0, 0));
}

#[test]
fn a_kind_switched_off_says_nothing() {
    let mut f = busy();
    f.off = vec![Kind::Overlap];
    assert_eq!(first(&f).card, vec![]);
}

/// Small repeatable "random" numbers.
struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: u64) -> i64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        i64::try_from((self.0 >> 33) % n).unwrap()
    }
}

fn a_month(seed: u64) -> (Vec<Day>, Agenda, Vec<Answer>) {
    let mut d = Dice(seed);
    let start = day_number(MON).unwrap();
    let mut days = Vec::new();
    for n in 0..30 {
        let mut classes = Vec::new();
        let mut from = 7 * H + 30 + 30 * d.roll(8);
        for c in 0..d.roll(4) {
            let kind = if d.roll(6) == 0 { "test" } else { "lecture" };
            let to = from + 60 + 30 * d.roll(3);
            let hm = |m: i64| format!("{:02}:{:02}", m / 60, m % 60);
            classes.push(class(kind, &format!("Topic {n} {c}"), &hm(from), &hm(to)));
            from = to + 15;
        }
        days.push(day(&date_of(start + n), classes));
    }
    let mut agenda = agenda_of(&days);
    let mut answers = Vec::new();
    for dy in &days {
        for c in dy.classes.iter().filter(|c| c.kind == "lecture") {
            let went = ["good", "shaky", "lost"][usize::try_from(d.roll(3)).unwrap()];
            answers.push(answer(&c.topic, &dy.date, went));
            if d.roll(3) == 0 {
                own(
                    &mut agenda,
                    &dy.date,
                    &c.start,
                    &format!("Errand {}", c.topic),
                    None,
                );
            }
        }
    }
    (days, agenda, answers)
}

#[test]
fn a_month_never_breaks_the_limits() {
    let mut total = 0;
    for seed in 1..=6 {
        let mut d = Dice(seed + 100);
        let (days, agenda, answers) = a_month(seed);
        let mut f = facts(at(MON, 6, 0), days);
        f.ask_at = Some(18 * H + 60 * d.roll(5));
        let end = f.now + 30 * DAY;
        let mut h = History::default();
        let mut rang: Vec<(i64, Notice)> = Vec::new();
        while f.now < end {
            let today = date_of(f.now.div_euclid(DAY));
            // What the phone is given: the coming days, and the answers so far.
            let last = date_of(f.now.div_euclid(DAY) + 8);
            f.agenda.clone_from(&agenda);
            for items in f.agenda.values_mut() {
                items.retain(|it| {
                    let d = it.date.as_deref();
                    d >= Some(today.as_str()) && d <= Some(last.as_str())
                });
            }
            f.answers = answers.iter().filter(|a| a.date < today).cloned().collect();
            f.alarm = match d.roll(3) {
                0 => None,
                n => Some((f.now.div_euclid(DAY) + 1) * DAY + 6 * H + 45 * n),
            };
            f.alarm_changed = d.roll(4) == 0;
            f.can_ring = d.roll(5) != 0;
            let l = look(&f, h);
            assert!(l.next > f.now && l.next <= f.now + DAY);
            h = l.history;
            if let Some(n) = l.ring {
                let minute = f.now.rem_euclid(DAY);
                let quiet_from = if n.kind == Kind::Alarm {
                    23 * H
                } else {
                    22 * H
                };
                assert!((7 * H..quiet_from).contains(&minute), "{minute} {n:?}");
                assert!(f.can_ring);
                let in_class = super::reasons::classes(&f)
                    .iter()
                    .any(|c| c.start <= f.now && f.now < c.end);
                assert!(!in_class);
                if d.roll(2) == 0 {
                    let what =
                        ["yes", "opened", "swiped", "no"][usize::try_from(d.roll(4)).unwrap()];
                    h = heard(h, about(&n), what, f.now);
                }
                rang.push((f.now, n));
            }
            f.now = l.next.min(f.now + 5 + d.roll(400));
        }
        for (i, (t, n)) in rang.iter().enumerate() {
            let day = |t: i64| t.div_euclid(DAY);
            assert!(rang.iter().filter(|(o, _)| day(*o) == day(*t)).count() <= 2);
            let earlier = &rang[..i];
            assert!(earlier.iter().all(|(o, _)| t - o >= 30));
            assert!(
                n.parts
                    .iter()
                    .any(|p| earlier.iter().all(|(_, e)| !e.parts.contains(p))),
                "said again: {n:?}"
            );
        }
        total += rang.len();
    }
    assert!(
        total > 60,
        "the month has to have something to say: {total}"
    );
}

/// The next look is the first moment something would ring: looking every few minutes finds
/// none sooner.
#[test]
fn the_next_look_misses_nothing() {
    for seed in 1..=4 {
        let (days, agenda, answers) = a_month(seed);
        // A week is enough, and keeps this quick.
        let days: Vec<Day> = days.into_iter().take(7).collect();
        let mut f = facts(at(MON, 6, 0), days);
        f.agenda = agenda;
        for items in f.agenda.values_mut() {
            items.retain(|it| it.date.as_deref() < Some("2027-02-08"));
        }
        f.answers = answers
            .into_iter()
            .filter(|a| a.date.as_str() < WED)
            .collect();
        f.ask_at = Some(20 * H);
        let mut h = History::default();
        for _ in 0..10 {
            let l = look(&f, h);
            h = l.history;
            for t in (f.now + 1..l.next).step_by(5) {
                let early = super::limits::would_ring(&f, &h, t);
                assert_eq!(early, None, "at {t}, before the next look");
            }
            f.now = l.next;
        }
    }
}

// ── What was said yes to ────────────────────────────────────────────────────

#[test]
fn a_yes_is_checked_again_before_it_goes_in() {
    let block = |start: &str, end: &str| Block {
        date: TUE.into(),
        start: start.into(),
        end: end.into(),
        topic: "Heat".into(),
        why: String::new(),
    };
    let yes = |b: Block| {
        vec![Yes {
            key: "k".into(),
            title: String::new(),
            act: Act::Revise { blocks: vec![b] },
        }]
    };
    let empty = agenda_of(&early());
    let b = block("17:00", "17:40");
    let a = apply(&yes(b.clone()), empty.clone(), &[], at(MON, 20, 0));
    assert_eq!((a.done.len(), a.gone.len()), (1, 0));
    assert_eq!(
        a.agenda,
        agenda_with_blocks(empty.clone(), std::slice::from_ref(&b))
    );
    // Twice is once.
    let twice = apply(&yes(b.clone()), a.agenda.clone(), &[], at(MON, 20, 0));
    assert_eq!((twice.agenda, twice.gone.len()), (a.agenda, 0));
    // Taken, during a class, or over.
    let mut taken = empty.clone();
    own(&mut taken, TUE, "17:15", "Dentist", None);
    assert_eq!(
        apply(&yes(b.clone()), taken, &[], at(MON, 20, 0))
            .gone
            .len(),
        1
    );
    let class = apply(
        &yes(block("08:00", "08:40")),
        empty.clone(),
        &[],
        at(MON, 20, 0),
    );
    assert_eq!(class.gone.len(), 1);
    assert_eq!(apply(&yes(b), empty, &[], at(TUE, 17, 5)).gone.len(), 1);
}

#[test]
fn the_phone_reads_and_writes_it_as_json() {
    let look = call(
        "notice.look",
        json!([{
            "now": at(MON, 21, 0), "canRing": true, "lead": 60, "h24": true,
            "alarm": at(TUE, 8, 0),
            "agenda": {"tuesday": [{"time": "07:30", "task": "Vectors", "date": TUE,
                "end": "09:00", "source": "timetable", "kind": "lecture"}]},
        }, {}]),
    )
    .unwrap();
    assert_eq!(look["ring"]["kind"], "alarm");
    assert_eq!(
        look["ring"]["act"],
        json!({"do": "alarm", "at": at(TUE, 6, 30)})
    );
    let ring = &look["ring"];
    let h = call(
        "notice.heard",
        json!([look["history"], ring, "no", at(MON, 21, 1)]),
    )
    .unwrap();
    assert_eq!(h["told"][0]["end"], "no");
    let counts = call("notice.counts", json!([h])).unwrap();
    assert_eq!(
        counts[0],
        json!({"kind": "alarm", "level": "rings", "shown": 1, "acted": 0, "no": 1, "ignored": 0})
    );
    assert!(call("notice.nope", json!([])).is_err());
}

// ── Found by the review of 2026-12-26 ───────────────────────────────────────

fn busy_at(start: i64, end: i64) -> Event {
    Event {
        id: 9.0,
        title: "Dentist".into(),
        start,
        end,
        all_day: false,
        declined: false,
    }
}
fn blocks_of(n: &Notice) -> Vec<Block> {
    match &n.act {
        Act::Revise { blocks } => blocks.clone(),
        _ => vec![],
    }
}

#[test]
fn revision_is_not_put_on_top_of_the_calendar() {
    let mut f = before_a_test();
    let n = first(&f).ring.unwrap();
    let b = &blocks_of(&n)[0];
    let start = |b: &Block| {
        let (h, m) = b.start.split_once(':').unwrap();
        at(&b.date, h.parse().unwrap(), m.parse().unwrap())
    };
    let taken = busy_at(start(b) - 10, start(b) + 20);
    let yes = [Yes {
        key: n.key.clone(),
        title: String::new(),
        act: n.act.clone(),
    }];
    let late = apply(&yes, f.agenda.clone(), std::slice::from_ref(&taken), f.now);
    assert_eq!((late.done.len(), late.gone.len()), (0, 1));
    assert_eq!(late.agenda, f.agenda, "the calendar isn't copied into it");
    f.calendar = vec![taken.clone()];
    let other = first(&f).ring.unwrap();
    assert!(start(&blocks_of(&other)[0]) >= taken.end);
    // Declined or for the whole day: free.
    f.calendar[0].declined = true;
    assert_eq!(blocks_of(&first(&f).ring.unwrap()), blocks_of(&n));
    // Days long, over midnight: none of it is free.
    f.calendar = vec![busy_at(f.now - 60, f.now + 30 * DAY)];
    assert!(first(&f).card.iter().all(|n| n.kind != Kind::Revise));
}

#[test]
fn a_topic_said_no_to_does_not_come_back_with_another() {
    let mut f = before_a_test();
    let l = first(&f);
    let n = l.ring.unwrap();
    let h = heard(l.history, about(&n), "no", f.now);
    f.now += 60;
    f.answers.push(answer("Optics", MON, "shaky"));
    let next = look(&f, h).ring.unwrap();
    assert_eq!(next.parts.len(), 1);
    assert!(blocks_of(&next).iter().all(|b| b.topic == "Optics"));
}

#[test]
fn a_notification_that_is_up_changes_with_what_it_says() {
    let mut f = facts(at(MON, 21, 0), early());
    f.alarm = Some(at(TUE, 7, 15));
    let l = first(&f);
    assert_eq!(l.next, at(MON, 21, 30), "checked again while it is up");
    f.now += 1;
    f.lead = 90;
    let l = look(&f, l.history);
    assert_eq!((l.ring, l.down.len()), (None, 0));
    assert_eq!(l.update[0].act, Act::Alarm { at: at(TUE, 6, 0) });
    f.now += 1;
    let l = look(&f, l.history);
    assert!(l.update.is_empty(), "once");
    f.now = at(MON, 23, 40);
    let l = look(&f, l.history);
    assert_eq!(l.next, at(TUE, 0, 0));
    f.now = l.next;
    let l = look(&f, l.history);
    assert_eq!(l.update[0].title, "Earlier start today");
}

#[test]
fn an_alarm_changed_too_soon_after_another_notice_still_rings_that_evening() {
    let mut f = facts(at(MON, 18, 45), early());
    (f.alarm, f.alarm_changed) = (Some(at(TUE, 7, 15)), true);
    let l = first(&f);
    let h = heard(l.history, about(&l.ring.unwrap()), "no", f.now);
    f.now = at(MON, 18, 50);
    f.alarm = Some(at(TUE, 7, 30));
    let l = look(&f, h);
    assert_eq!((l.ring, l.next), (None, at(MON, 19, 15)));
    (f.now, f.alarm_changed) = (l.next, false);
    assert!(look(&f, l.history).ring.is_some());
}

#[test]
fn a_warning_about_an_alarm_that_is_gone_does_not_use_up_its_slot() {
    let mut f = facts(at(MON, 18, 0), early());
    (f.alarm, f.alarm_changed) = (Some(at(TUE, 7, 15)), true);
    let l = first(&f);
    assert!(l.ring.is_some());
    (f.now, f.alarm) = (at(MON, 18, 10), None);
    let l = look(&f, l.history);
    own(&mut f.agenda, WED, "12:10", "Dentist", None);
    f.now = at(MON, 18, 40);
    let l = look(&f, l.history);
    assert_eq!((l.card.len(), l.ring), (1, None));
    f.now = at(MON, 22, 30);
    assert_eq!(look(&f, l.history).ring.unwrap().kind, Kind::Alarm);
}

#[test]
fn only_an_alarm_that_is_early_enough_counts_as_used() {
    let mut f = facts(at(MON, 21, 0), early());
    f.alarm = Some(at(TUE, 7, 15));
    let up = first(&f).history;
    let end = |alarm: Option<i64>, f: &Facts| {
        let mut f = f.clone();
        f.now += 5;
        f.alarm = alarm;
        look(&f, up.clone()).history.told[0].end.clone()
    };
    assert_eq!(end(Some(at(TUE, 6, 30)), &f), "yes");
    assert_eq!(end(Some(at(TUE, 7, 45)), &f), "gone");
    assert_eq!(end(None, &f), "gone");
    f.agenda.clear();
    assert_eq!(end(Some(at(TUE, 7, 45)), &f), "gone", "no class any more");
}

#[test]
fn an_alarm_set_after_a_swipe_is_not_ignored() {
    let f = facts(at(MON, 22, 30), early());
    let l = first(&f);
    let h = heard(l.history, about(&l.ring.unwrap()), "swiped", f.now);
    let ignored = |alarm: Option<i64>, h: &History| {
        let mut f = f.clone();
        f.now += 35;
        f.alarm = alarm;
        let l = look(&f, h.clone());
        assert_eq!(l.ring, None);
        counts(&l.history)[0].ignored
    };
    assert_eq!(ignored(None, &h), 1);
    assert_eq!(ignored(Some(at(TUE, 7, 20)), &h), 1, "still too late");
    assert_eq!(ignored(Some(at(TUE, 6, 45)), &h), 0);
}

#[test]
fn opening_jarvis_does_not_put_a_notice_off_for_long() {
    let mut f = facts(at(MON, 22, 30), early());
    (f.can_ring, f.in_front) = (false, true);
    let l = first(&f);
    assert_eq!((l.ring, l.next), (None, at(MON, 22, 35)));
    f.now = l.next;
    (f.can_ring, f.in_front) = (true, false);
    assert!(look(&f, l.history).ring.is_some());
    // Notifications switched off: no reason to look that often.
    f.can_ring = false;
    f.now = at(MON, 22, 30);
    assert!(first(&f).next >= at(MON, 23, 0));
}

#[test]
fn what_was_up_is_put_back_after_a_restart_without_ringing_again() {
    let mut f = facts(at(MON, 22, 30), early());
    let l = first(&f);
    let key = l.ring.unwrap().key;
    f.now += 7;
    f.restarted = true;
    let l = look(&f, l.history);
    assert_eq!((l.ring, l.update.len()), (None, 1));
    assert_eq!(l.update[0].key, key);
    f.restarted = false;
    f.now += 1;
    assert!(look(&f, l.history.clone()).update.is_empty());
    // Answered or no longer true: it stays away.
    let h = heard(l.history.clone(), about(&l.update[0]), "no", f.now);
    f.restarted = true;
    assert!(look(&f, h).update.is_empty());
    f.alarm = Some(at(TUE, 6, 30));
    assert!(look(&f, l.history).update.is_empty());
}

#[test]
fn a_question_asked_late_keeps_its_distance_too() {
    let mut f = facts(at(MON, 21, 0), early());
    f.alarm = Some(at(TUE, 7, 15));
    f.asked = Some(at(MON, 20, 50));
    let l = first(&f);
    assert_eq!((l.ring, l.next), (None, at(MON, 21, 20)));
}

#[test]
fn in_a_row_is_the_order_of_the_answers_and_on_again_starts_over() {
    let said = |n: usize| About {
        key: format!("k{n}"),
        kind: Kind::Overlap,
        parts: vec![format!("k{n}")],
    };
    let up = |n: usize| Told {
        key: format!("k{n}"),
        kind: Kind::Overlap,
        parts: vec![format!("k{n}")],
        at: 100 + n as i64,
        until: 9999,
        rang: true,
        end: String::new(),
        says: None,
    };
    let mut h = History {
        told: vec![up(0), up(1), up(2)],
        ..History::default()
    };
    for (n, what) in [(1, "no"), (2, "no"), (0, "opened")] {
        h = heard(h, said(n), what, 200);
    }
    assert_eq!(counts(&h)[2].level, Level::Rings);
    for n in 3..7 {
        h = heard(h, said(n), "no", 300);
    }
    assert_eq!(counts(&h)[2].level, Level::Off);
    h.since.insert("overlap".into(), 300);
    assert_eq!(counts(&h)[2].level, Level::Rings);
}

#[test]
fn something_that_starts_before_class_runs_into_it() {
    let mut f = facts(at(MON, 12, 30), early());
    own(&mut f.agenda, WED, "11:30", "Dentist", Some("12:15"));
    assert_eq!(
        first(&f).ring.unwrap().text,
        "Dentist at 11:30 runs into Optics at 12:00."
    );
}
