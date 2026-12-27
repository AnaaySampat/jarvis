//! An invented class's timetable, laid out as such sheets are: text centred in its cell,
//! 12 points a line, with everything a real one gets wrong.

use super::revise::*;
use super::sheet::*;
use super::week::*;
use crate::schedule::agenda::Agenda;
use serde_json::json;

const LINE: f64 = 12.0;
const COLS: [f64; 4] = [70.0, 174.0, 310.0, 470.0];

fn at(mid: f64, y: f64, s: &str) -> TextBox {
    let w = s.chars().count() as f64 * 4.8;
    TextBox {
        x: mid - w / 2.0,
        y,
        w,
        h: 10.4,
        s: s.into(),
    }
}

/// A cell's lines, centred on the row.
fn cell(mid: f64, row: f64, lines: &[&str]) -> Vec<TextBox> {
    let top = row - (lines.len() as f64 - 1.0) * LINE / 2.0;
    lines
        .iter()
        .enumerate()
        .map(|(i, s)| at(mid, top + i as f64 * LINE, s))
        .collect()
}

type Row<'a> = [&'a [&'a str]; 4];

fn sheet(rows: &[Row]) -> Vec<TextBox> {
    let mut out = vec![
        at(300.0, 78.0, "EXAMPLE CLASSES"),
        at(300.0, 113.0, "TIME TABLE"),
        at(64.0, 131.0, "BATCH :"),
        at(140.0, 131.0, "Rankers"),
    ];
    for (mid, name) in COLS.iter().zip(["DAY", "LECTURE 1", "LECTURE 2", "DOUBTS"]) {
        out.push(at(*mid, 162.0, name));
    }
    for (i, row) in rows.iter().enumerate() {
        for (mid, lines) in COLS.iter().zip(row) {
            out.extend(cell(*mid, 215.0 + 89.4 * i as f64, lines));
        }
    }
    out
}

const WEEK: [Row; 7] = [
    [
        &["Monday", "2nd November"],
        &["Unit Test", "Preparation Leave", "-"],
        &["Unit Test", "Preparation Leave", "-"],
        &["Mr A (10:30 AM-4:00 PM)", "Maths Doubts (11:00 AM-7:00 PM)"],
    ],
    [
        &["Tuesday", "3rd November"],
        &[
            "UT-4 MAIN Test",
            "(Online from Centre)",
            "9:00 AM - 12:00 PM",
        ],
        &["-"],
        &[],
    ],
    [
        &["Wednesday", "4th November"],
        &["Vectors", "7:30 AM - 10:30 AM"],
        &["Organic Chemistry", "Basics", "11:00 AM - 2:00 PM"],
        &[
            "Physics Doubts (11:00 AM-7:00 PM)",
            "Mr A (2:00 PM-4:00 PM)",
            "Maths Doubts (2:00 PM-4:00 PM)",
            "Mr B (2:00 PM-4:00 PM)",
            "Maths Doubts (2:00 PM-4:00 PM)",
            "Physics Doubts (2:00 PM-7:00 PM",
            "Mr C (2:00 PM-4:00 PM)",
        ],
    ],
    [
        &["Thursday", "5th November"],
        &["UT-4 ADV Paper-1", "9:00 AM - 12:00 PM"],
        &["UT-4 ADV Paper-2", "1:30 PM - 4:30 PM"],
        &["Physics Doubts (11:00 AM-7:00 PM)"],
    ],
    [
        &["Friday", "6th November"],
        &["Happy Diwali", "-"],
        &["Happy Diwali", "-"],
        &[],
    ],
    [
        &["Saturday", "7th November"],
        &["Work and Energy", "7:30 AM - 10:30 AM"],
        &["Vectors", "11:00 AM - 2:00 PM"],
        &[],
    ],
    [
        &["Sunday", "8th November"],
        &["Test Discussion", "7:30 AM - 10:30 AM"],
        &["Mole Concept", "11:00 AM - 2:00 PM"],
        &[],
    ],
];

fn read() -> Week {
    let r = read_sheet(&sheet(&WEEK), "2026-11-01");
    assert_eq!(r.unsure, Vec::<String>::new());
    r.week.unwrap()
}

fn classes(d: &Day) -> Vec<String> {
    d.classes
        .iter()
        .map(|c| format!("{} {} {}-{} [{}]", c.kind, c.topic, c.start, c.end, c.note))
        .collect()
}

#[test]
fn every_cell_of_a_week_is_read() {
    let w = read();
    assert_eq!(
        (w.batch.as_str(), w.from.as_str(), w.to.as_str()),
        ("Rankers", "2026-11-02", "2026-11-08")
    );
    assert!(w.days[0].classes.is_empty());
    assert_eq!(w.days[0].off, "Unit Test Preparation Leave");
    assert_eq!(
        classes(&w.days[1]),
        ["test UT-4 MAIN Test 09:00-12:00 [Online from Centre]"]
    );
    assert_eq!(
        classes(&w.days[2]),
        [
            "lecture Vectors 07:30-10:30 []",
            "lecture Organic Chemistry Basics 11:00-14:00 []"
        ]
    );
    assert_eq!(
        classes(&w.days[3]),
        [
            "test UT-4 ADV Paper-1 09:00-12:00 []",
            "test UT-4 ADV Paper-2 13:30-16:30 []"
        ]
    );
    assert_eq!(w.days[4].off, "Happy Diwali");
    // About a test, not one.
    assert_eq!(w.days[6].classes[0].kind, "lecture");
}

#[test]
fn doubts_are_kept_once_each_even_with_a_bracket_left_open() {
    let d = &read().days[2].doubts;
    let words: Vec<String> = d
        .iter()
        .map(|d| format!("{} {}-{}", d.who, d.start, d.end))
        .collect();
    assert_eq!(
        words,
        [
            "Physics Doubts 11:00-19:00",
            "Mr A 14:00-16:00",
            "Maths Doubts 14:00-16:00",
            "Mr B 14:00-16:00",
            "Physics Doubts 14:00-19:00",
            "Mr C 14:00-16:00"
        ]
    );
}

#[test]
fn a_line_cut_into_runs_is_one_line() {
    let mut boxes = sheet(&WEEK);
    let i = boxes
        .iter()
        .position(|b| b.s == "Organic Chemistry")
        .unwrap();
    let whole = boxes.remove(i);
    boxes.push(TextBox {
        x: whole.x + 38.0,
        w: whole.w - 38.0,
        y: whole.y + 0.4,
        s: "Chemistry".into(),
        ..whole.clone()
    });
    boxes.push(TextBox {
        w: 34.0,
        s: "Organic".into(),
        ..whole
    });
    let w = read_sheet(&boxes, "2026-11-01").week.unwrap();
    assert_eq!(w.days[2].classes[1].topic, "Organic Chemistry Basics");
}

#[test]
fn the_year_is_the_one_where_the_weekday_fits() {
    // 2 November is a Monday in 2026; seen from late December, or the January after.
    for today in ["2026-05-01", "2026-12-31", "2027-01-03"] {
        let w = read_sheet(&sheet(&WEEK), today).week.unwrap();
        assert_eq!(w.from, "2026-11-02", "{today}");
    }
    let turn: [Row; 2] = [
        [
            &["Thursday", "31st December"],
            &["A", "7:30 AM - 10:30 AM"],
            &[],
            &[],
        ],
        [
            &["Friday", "1st January"],
            &["B", "7:30 AM - 10:30 AM"],
            &[],
            &[],
        ],
    ];
    let w = read_sheet(&sheet(&turn), "2026-12-28").week.unwrap();
    assert_eq!(
        (w.from.as_str(), w.to.as_str()),
        ("2026-12-31", "2027-01-01")
    );
}

#[test]
fn what_does_not_fit_is_said() {
    // A date on the wrong weekday, a class without a name, a time cut short, a stray line.
    let odd: [Row; 3] = [
        [
            &["Tuesday", "2nd November"],
            &["Vectors", "7:30 AM - 10:30 AM"],
            &[],
            &["Ask at the desk"],
        ],
        [
            &["Tuesday", "3rd November"],
            &["7:30 AM - 10:30 AM"],
            &["Optics", "11:00 AM"],
            &[],
        ],
        [
            &["Wednesday", "4th November"],
            &["Optics", "2:00 PM - 11:00 AM"],
            &[],
            &[],
        ],
    ];
    let mut boxes = sheet(&odd);
    boxes.push(at(COLS[1], 262.0, "Shifted"));
    let r = read_sheet(&boxes, "2026-11-01");
    let all = r.unsure.join("\n");
    for part in [
        "isn't on that weekday",
        "Ask at the desk",
        "7:30 AM",
        "Optics 11:00 AM",
        "2:00 PM - 11:00 AM",
        "Shifted",
    ] {
        assert!(all.contains(part), "{part} in {all}");
    }
}

#[test]
fn another_page_is_no_timetable() {
    let page = [
        at(100.0, 50.0, "Dear parents,"),
        at(100.0, 70.0, "Lecture 1 is on Monday"),
    ];
    assert_eq!(read_sheet(&page, "2026-11-01").problem, Some("layout"));
    assert_eq!(read_sheet(&[], "2026-11-01").problem, Some("layout"));
    assert_eq!(read_sheet(&sheet(&[]), "2026-11-01").problem, Some("days"));
    assert_eq!(
        read_sheet(&sheet(&WEEK[4..5]), "2026-11-01").problem,
        Some("empty")
    );
}

fn agenda(v: serde_json::Value) -> Agenda {
    serde_json::from_value(v).unwrap()
}

fn now(today: &str, minutes: u32) -> Now {
    Now {
        today: today.into(),
        minutes,
    }
}

#[test]
fn the_agenda_gets_the_week_and_a_corrected_sheet_replaces_it() {
    let own = agenda(
        json!({"wednesday": [{"time": "18:00", "task": "Vectors with Dad", "date": "2026-11-04"}]}),
    );
    let first = agenda_with(own, &read(), "2026-11-03");
    // Monday is over, Friday has none: the test, 2 lectures, 2 papers, 2 and 2 lectures.
    assert_eq!((first.added, first.replaced), (9, 0));
    let wed: Vec<&str> = first.data["wednesday"]
        .iter()
        .map(|i| i.task.as_str())
        .collect();
    assert_eq!(
        wed,
        ["Vectors", "Organic Chemistry Basics", "Vectors with Dad"]
    );

    let mut fixed = read();
    fixed.days[2].classes.remove(0);
    let again = agenda_with(first.data, &fixed, "2026-11-03");
    assert_eq!((again.added, again.replaced), (8, 9));
    let wed: Vec<&str> = again.data["wednesday"]
        .iter()
        .map(|i| i.task.as_str())
        .collect();
    assert_eq!(wed, ["Organic Chemistry Basics", "Vectors with Dad"]);
}

#[test]
fn questions_about_the_week() {
    let days = keep_week(Vec::new(), read(), "2026-11-01");
    let ask = |about: &str, date: &str, who: &str, now: &Now| {
        tell(
            &days,
            &[],
            &Ask {
                about: about.into(),
                date: date.into(),
                who: who.into(),
            },
            now,
        )
        .summary
    };
    let sunday = now("2026-11-01", 600);
    assert_eq!(
        ask("next_test", "", "", &sunday),
        "Tuesday 3 November, in 2 days: UT-4 MAIN Test (Online from Centre), 09:00 to 12:00."
    );
    // During the first paper the next test is the second one.
    assert_eq!(
        ask("next_test", "", "", &now("2026-11-05", 600)),
        "Thursday 5 November, today: test: UT-4 ADV Paper-2, 13:30 to 16:30."
    );
    assert_eq!(
        ask("day", "2026-11-06", "", &sunday),
        "Friday 6 November: no classes (Happy Diwali)."
    );
    assert!(ask("day", "2026-11-20", "", &sunday)
        .starts_with("I have no timetable for Friday 20 November"));
    assert_eq!(
        ask("doubts", "2026-11-04", "maths", &sunday),
        "Doubts on Wednesday 4 November: Maths Doubts 14:00 to 16:00."
    );
    let topics = ask("topics", "", "", &now("2026-11-08", 700));
    assert!(
        topics.contains("Work and Energy, Vectors, Test Discussion"),
        "{topics}"
    );
    assert!(topics.contains("doesn't say what a test covers"));
    assert!(!tell(&[], &[], &Ask::default(), &sunday).ok);
}

#[test]
fn a_new_week_takes_the_place_of_its_dates_only() {
    let old = keep_week(Vec::new(), read(), "2026-11-01");
    let mut next = read();
    next.from = "2026-11-08".into();
    next.to = "2026-11-09".into();
    next.days = vec![Day {
        date: "2026-11-09".into(),
        ..next.days[2].clone()
    }];
    let days = keep_week(old.clone(), next, "2026-11-08");
    let dates: Vec<&str> = days.iter().map(|d| d.date.as_str()).collect();
    assert_eq!(dates.first(), Some(&"2026-11-02"));
    assert_eq!(dates.last(), Some(&"2026-11-09"));
    assert!(!dates.contains(&"2026-11-08"));
    assert!(keep_week(old, read(), "2027-06-01").is_empty());
}

fn answer(topic: &str, date: &str, answer: &str, at: f64) -> Answer {
    Answer {
        id: format!("{date}|{}", topic_key(topic)),
        topic: topic.into(),
        date: date.into(),
        answer: answer.into(),
        at,
    }
}

#[test]
fn the_evening_asks_once_about_what_is_still_on_the_agenda() {
    let mut data = agenda_with(Agenda::new(), &read(), "2026-11-02").data;
    data.get_mut("wednesday").unwrap().remove(0); // the user took Vectors off
    let days = evening_days(&data, "2026-11-02");
    let asked: Vec<(&str, usize)> = days
        .iter()
        .map(|d| (d.date.as_str(), d.topics.len()))
        .collect();
    // Tests aren't asked about.
    assert_eq!(
        asked,
        [("2026-11-04", 1), ("2026-11-07", 2), ("2026-11-08", 1)]
    );

    let at = |today: &str, minutes: u32, done: Vec<String>| {
        evening(&Evening {
            today: today.into(),
            minutes,
            ask_at: 1200,
            days: days.clone(),
            done,
        })
    };
    let early = at("2026-11-04", 1199, vec![]);
    assert_eq!(
        (early.ask.len(), early.next.as_deref()),
        (0, Some("2026-11-04"))
    );
    let due = at("2026-11-04", 1200, vec![]);
    assert_eq!(due.ask[0].topic, "Organic Chemistry Basics");
    assert_eq!(due.next.as_deref(), Some("2026-11-07"));
    let again = at("2026-11-04", 1230, vec![due.ask[0].id.clone()]);
    assert!(again.ask.is_empty());
    // The next morning it isn't asked by surprise.
    assert!(at("2026-11-05", 400, vec![]).ask.is_empty());
}

#[test]
fn the_newest_answer_counts() {
    let kept = keep_answers(
        vec![answer("Vectors", "2026-11-04", "lost", 5.0)],
        vec![
            answer("Vectors", "2026-11-04", "good", 1.0),
            answer("vectors ", "2026-11-07", "shaky", 9.0),
            answer("Optics", "2026-11-07", "nonsense", 9.0),
            answer("Optics", "2026-11-06", "lost", 9.0),
        ],
    );
    assert_eq!(kept.len(), 3);
    let names: Vec<(String, String)> = weak(&kept)
        .into_iter()
        .map(|a| (a.topic, a.answer))
        .collect();
    assert_eq!(
        names,
        [
            ("Optics".into(), "lost".into()),
            ("vectors ".into(), "shaky".into())
        ]
    );
}

#[test]
fn the_page_catches_up_on_lectures_never_answered() {
    let days = keep_week(Vec::new(), read(), "2026-11-01");
    let known = [answer("Vectors", "2026-11-07", "good", 1.0)];
    // Sunday noon: the first lecture is over, the second isn't.
    let left: Vec<String> = unanswered(&days, &known, &now("2026-11-08", 720))
        .into_iter()
        .map(|a| a.topic)
        .collect();
    // Vectors was answered on Saturday, for Wednesday's lecture too; a discussion isn't a topic.
    assert_eq!(left, ["Work and Energy", "Organic Chemistry Basics"]);
}

#[test]
fn revision_fits_around_the_day_and_stops_before_a_test() {
    let days = keep_week(Vec::new(), read(), "2026-11-01");
    let answers = [
        answer("Optics", "2026-10-30", "shaky", 1.0),
        answer("Kinematics", "2026-10-31", "lost", 1.0),
    ];
    let busy =
        agenda(json!({"sunday": [{"time": "11:00", "task": "Lunch out", "date": "2026-11-01"}]}));
    // Sunday 9:10, with a test on Tuesday: Sunday and Monday only.
    let got = suggest(&days, &answers, &busy, &now("2026-11-01", 550));
    let words: Vec<String> = got
        .iter()
        .map(|b| format!("{} {}-{} {}", b.date, b.start, b.end, b.topic))
        .collect();
    assert_eq!(
        words,
        [
            "2026-11-01 10:00-11:00 Kinematics",
            "2026-11-01 12:00-12:40 Optics",
            "2026-11-02 10:00-11:00 Kinematics"
        ]
    );
    assert_eq!(got[0].why, "You said “Lost” on Saturday 31 October");

    // Said yes to: on the agenda once, asked about that evening, not suggested again.
    let data = agenda_with_blocks(busy, &got);
    assert_eq!(agenda_with_blocks(data.clone(), &got), data);
    assert_eq!(data["monday"][0].task, "Revise Kinematics");
    assert!(suggest(&days, &answers, &data, &now("2026-11-01", 550)).is_empty());
    assert_eq!(evening_days(&data, "2026-11-01")[0].topics.len(), 2);
}

#[test]
fn a_day_of_lectures_leaves_the_late_afternoon() {
    let days = keep_week(Vec::new(), read(), "2026-11-01");
    let got = suggest(
        &days,
        &[answer("Vectors", "2026-11-07", "shaky", 1.0)],
        &agenda_with(Agenda::new(), &read(), "2026-11-07").data,
        &now("2026-11-07", 1190),
    );
    // Saturday evening is too late; Sunday's lectures end at 14:00.
    assert_eq!(
        (got[0].date.as_str(), got[0].start.as_str()),
        ("2026-11-08", "16:00")
    );
}

#[test]
fn words_that_only_hand_a_timetable_over() {
    let over = |w: &str| {
        super::sheet::dispatch("hands_over", &serde_json::json!([w]))
            .unwrap()
            .unwrap()
            == serde_json::json!(true)
    };
    for w in [
        "",
        "This is my next week's schedule.",
        "here’s the new timetable",
        "Jarvis, save this week",
        "please add my classes",
        "Next week's time table",
    ] {
        assert!(over(w), "{w}");
    }
    for w in [
        "When is my first class this week?",
        "This is my schedule, set alarms an hour before each class",
        "This is my schedule. What do I have on Monday",
        "summarise this timetable",
        "this is my physics homework",
        "Who teaches on Monday in this schedule",
    ] {
        assert!(!over(w), "{w}");
    }
}
