//! Reading a weekly timetable: a table with a DAY column, one or more LECTURE columns and
//! maybe a DOUBTS column, each cell's text centred in it.
//!
//! The input is what a PDF reader gives, words and where they stand; the lines drawn
//! between the cells aren't needed. A column is found by its heading. A row is found by its
//! day cell ("Monday / 14th December"): the text of every cell is centred in its row, so a
//! cell belongs to the day whose middle is nearest its own. Anything that doesn't fit is
//! listed in `unsure` for the user to look at, never dropped quietly.
//!
//! The sheet is someone else's text: it is only ever sorted into fields and shown.

use crate::bridge::{run, CoreError};
use crate::js;
use crate::schedule::mission::{civil_from_days, date_of, day_number, days_from_civil};
use crate::schedule::DAY_NAMES;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The longest text kept from one cell.
const MAX_TEXT: usize = 120;
/// More words than this isn't one week's timetable.
const MAX_BOXES: usize = 4_000;

pub(crate) fn dispatch(name: &str, args: &Value) -> Option<Result<Value, CoreError>> {
    match name {
        "read_sheet" => Some(run(
            args.clone(),
            |(boxes, today): (Vec<TextBox>, String)| read_sheet(&boxes, &today),
        )),
        "hands_over" => Some(run(args.clone(), |(words,): (String,)| hands_over(&words))),
        _ => None,
    }
}

/// The words sent with a timetable only hand it over ("This is my next week's schedule"), so
/// it is looked over like a shared one. A question or a second request goes to the chat.
fn hands_over(words: &str) -> bool {
    let words = words.trim();
    let timetable = r"\b(?:time\s*-?tables?|schedule|classes|lectures|week)\b";
    let more = r"\?|\b(?:what|when|which|who|how|tell|list|show|read|explain|summari[sz]e|compare|remind|reminders?|alarms?|send|then)\b";
    words.is_empty()
        || (js::test(
            r"^(?:(?:hey|ok|okay|jarvis|so|and|please|can you|could you)[\s,]+)*(?:this is|this['’]s|here is|here['’]s|here are|these are|my|new|next|add|save|put|keep|use|take|note|remember|update|import)\b",
            "i",
            words,
        ) && js::test(timetable, "i", words)
            && !js::test(more, "i", words))
}

/// One run of text on the page. `y` grows downwards; the pages of a document follow on.
#[derive(Debug, Clone, Deserialize)]
pub struct TextBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub s: String,
}

/// A lecture or a test, at its time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Class {
    /// `lecture` or `test`.
    pub kind: String,
    pub topic: String,
    /// What the cell says in brackets ("Online from Centre").
    #[serde(default)]
    pub note: String,
    /// `HH:MM`.
    pub start: String,
    pub end: String,
}

/// When someone can be asked.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Doubt {
    pub who: String,
    pub start: String,
    pub end: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Day {
    /// `YYYY-MM-DD`.
    pub date: String,
    #[serde(default)]
    pub classes: Vec<Class>,
    /// What a cell without a time says: leave, a holiday.
    #[serde(default)]
    pub off: String,
    #[serde(default)]
    pub doubts: Vec<Doubt>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Week {
    #[serde(default)]
    pub batch: String,
    pub from: String,
    pub to: String,
    pub days: Vec<Day>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Reading {
    pub ok: bool,
    /// Why there is no week: `layout` (not such a table), `days` (no dated days), `empty`
    /// (nothing on it has a time).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub week: Option<Week>,
    /// What to check by eye, in words for the user.
    pub unsure: Vec<String>,
}

fn no(problem: &'static str) -> Reading {
    Reading {
        ok: false,
        problem: Some(problem),
        week: None,
        unsure: Vec::new(),
    }
}

/// One line of one cell.
#[derive(Debug, Clone)]
struct Line {
    x0: f64,
    x1: f64,
    y: f64,
    h: f64,
    s: String,
}

impl Line {
    fn mid(&self) -> f64 {
        f64::midpoint(self.x0, self.x1)
    }
}

/// Runs that stand on one baseline with no more than a space between them are one line: a
/// PDF may cut a line wherever its font or spacing changes.
fn lines(boxes: &[TextBox]) -> Vec<Line> {
    let mut parts: Vec<Line> = boxes
        .iter()
        .filter(|b| [b.x, b.y, b.w, b.h].iter().all(|n| n.is_finite()) && b.h > 0.0)
        .filter(|b| !js::trim(&b.s).is_empty())
        .map(|b| Line {
            x0: b.x,
            x1: b.x + b.w.max(0.0),
            y: b.y,
            h: b.h,
            s: clean(&b.s),
        })
        .collect();
    parts.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x0.total_cmp(&b.x0)));
    // One baseline can differ by a hair between runs: order by x within it.
    let mut out: Vec<Line> = Vec::new();
    let mut row: Vec<Line> = Vec::new();
    let mut flush = |row: &mut Vec<Line>| {
        row.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        let mut open: Option<Line> = None;
        for part in row.drain(..) {
            open = Some(match open.take() {
                Some(mut l) if part.x0 - l.x1 < 0.8 * l.h.min(part.h) => {
                    if part.x0 - l.x1 > 0.12 * l.h {
                        l.s.push(' ');
                    }
                    l.s.push_str(&part.s);
                    l.x1 = l.x1.max(part.x1);
                    l
                }
                Some(l) => {
                    out.push(l);
                    part
                }
                None => part,
            });
        }
        out.extend(open);
    };
    for part in parts {
        if row
            .first()
            .is_some_and(|f| (part.y - f.y).abs() > 0.3 * f.h)
        {
            flush(&mut row);
        }
        row.push(part);
    }
    flush(&mut row);
    out
}

/// One line of plain text: no control characters, single spaces.
fn clean(s: &str) -> String {
    let spaced: String = s
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    spaced.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Column {
    Day,
    Lecture,
    Doubts,
}

fn heading(s: &str) -> Option<Column> {
    if js::test(r"^(day|days|date|day\s*/\s*date)$", "i", s) {
        Some(Column::Day)
    } else if js::test(
        r"^(lecture|lec|class|period|session)s?\s*[-:]?\s*(\d{1,2}|[ivx]{1,4})?$",
        "i",
        s,
    ) {
        Some(Column::Lecture)
    } else if js::test(r"^doubts?(\s+(session|class|solving|counter)s?)?$", "i", s) {
        Some(Column::Doubts)
    } else {
        None
    }
}

/// The headings: the first line of the page with a day column and a lecture column.
fn headings(all: &[Line]) -> Option<(f64, Vec<(Column, f64)>)> {
    all.iter().find_map(|day| {
        if heading(&day.s) != Some(Column::Day) {
            return None;
        }
        let mut cols: Vec<(Column, f64)> = all
            .iter()
            .filter(|l| (l.y - day.y).abs() < 0.6 * day.h)
            .filter_map(|l| Some((heading(&l.s)?, l.mid())))
            .collect();
        cols.sort_by(|a, b| a.1.total_cmp(&b.1));
        cols.iter()
            .any(|c| c.0 == Column::Lecture)
            .then_some((day.y, cols))
    })
}

/// A piece of a cell: lines that follow each other closely.
struct Block {
    lines: Vec<Line>,
}

impl Block {
    fn top(&self) -> f64 {
        self.lines.first().map_or(0.0, |l| l.y)
    }
    fn bottom(&self) -> f64 {
        self.lines.last().map_or(0.0, |l| l.y)
    }
    fn mid(&self) -> f64 {
        f64::midpoint(self.top(), self.bottom())
    }
    fn text(&self) -> String {
        join(&self.lines)
    }
}

fn join(lines: &[Line]) -> String {
    lines
        .iter()
        .map(|l| l.s.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

/// `lines` is one column, from the top.
fn blocks(lines: Vec<Line>) -> Vec<Block> {
    let mut out: Vec<Block> = Vec::new();
    for line in lines {
        match out.last_mut() {
            Some(b) if line.y - b.bottom() <= 1.6 * line.h => b.lines.push(line),
            _ => out.push(Block { lines: vec![line] }),
        }
    }
    out
}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

/// A day cell's weekday (0 = Monday), day, month and year if it gives one.
struct Dated {
    weekday: Option<usize>,
    day: u32,
    month: u32,
    year: Option<i64>,
}

fn dated(text: &str) -> Option<Dated> {
    let weekday = js::re(r"\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b", "i")
        .captures(text)
        .and_then(|m| {
            let short = m.get(1)?.as_str().to_lowercase();
            DAY_NAMES.iter().position(|d| d.starts_with(&short))
        });
    let words = js::re(
        r"\b(\d{1,2})\s*(?:st|nd|rd|th)?\s*[-,/]?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*[-,/]?\s*(\d{4}))?",
        "i",
    );
    let numbers = js::re(r"\b(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{4}|\d{2}))?\b", "");
    let (day, month, year) = if let Some(m) = words.captures(text) {
        let short = m.get(2)?.as_str().to_lowercase();
        let month = MONTHS.iter().position(|x| *x == short)?;
        (
            m.get(1)?.as_str().parse().ok()?,
            u32::try_from(month).ok()? + 1,
            m.get(3).and_then(|y| y.as_str().parse().ok()),
        )
    } else {
        // Day first, as India writes it.
        let m = numbers.captures(text)?;
        let year: Option<i64> = m.get(3).and_then(|y| y.as_str().parse().ok());
        (
            m.get(1)?.as_str().parse().ok()?,
            m.get(2)?.as_str().parse().ok()?,
            year.map(|y| if y < 100 { y + 2000 } else { y }),
        )
    };
    Some(Dated {
        weekday,
        day,
        month,
        year,
    })
}

/// Monday = 0, for a day number (1970-01-01 was a Thursday).
pub(crate) fn weekday_of(day: i64) -> usize {
    usize::try_from((day + 3).rem_euclid(7)).unwrap_or(0)
}

/// A timetable is for about now: a date this near is taken whatever weekday stands by it.
const NEAR_DAYS: i64 = 90;

/// The date a day cell means, and whether its weekday agrees. A sheet rarely gives the
/// year: it's the one nearest today. Only for a date far from now does the weekday choose
/// the year; near, it would turn a misprinted weekday into next year's date.
fn resolve(d: &Dated, today: i64) -> Option<(i64, bool)> {
    let exists = |y: i64| {
        let text = format!("{y:04}-{:02}-{:02}", d.month, d.day);
        crate::schedule::iso_date(&text).map(|_| days_from_civil(y, d.month, d.day))
    };
    let agrees = |n: i64| d.weekday.is_none_or(|w| weekday_of(n) == w);
    if let Some(y) = d.year {
        return exists(y).map(|n| (n, agrees(n)));
    }
    let (this_year, _, _) = civil_from_days(today);
    let mut near: Vec<i64> = (this_year - 1..=this_year + 1).filter_map(exists).collect();
    near.sort_by_key(|n| (n - today).abs());
    let first = *near.first()?;
    if (first - today).abs() <= NEAR_DAYS {
        return Some((first, agrees(first)));
    }
    let n = near.into_iter().find(|n| agrees(*n)).unwrap_or(first);
    Some((n, agrees(n)))
}

const TIMES: &str = r"(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|—|to)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)";

/// "7:30 AM - 10:30 AM" in a line, as minutes, and where it stands in the line. A start
/// without AM or PM ("2:00-4:00 PM") takes the half of the day that puts it before the end.
fn times(s: &str) -> Option<(u32, u32, std::ops::Range<usize>)> {
    let m = js::re(TIMES, "i").captures(s)?;
    let num = |i: usize| m.get(i).map_or(Some(0), |g| g.as_str().parse::<u32>().ok());
    let half = |i: usize| m.get(i).map(|g| g.as_str().to_lowercase().starts_with('p'));
    let at = |h: u32, min: u32, pm: bool| {
        ((1..=12).contains(&h) && min < 60).then(|| (h % 12 + if pm { 12 } else { 0 }) * 60 + min)
    };
    let (h1, m1, h2, m2) = (num(1)?, num(2)?, num(4)?, num(5)?);
    let end = at(h2, m2, half(6)?)?;
    let start = match half(3) {
        Some(pm) => at(h1, m1, pm)?,
        None => [half(6)?, false]
            .iter()
            .filter_map(|pm| at(h1, m1, *pm))
            .find(|t| *t < end)?,
    };
    Some((start, end, m.get(0)?.range()))
}

pub(crate) fn hhmm(min: u32) -> String {
    format!("{:02}:{:02}", min / 60, min % 60)
}

/// A test by its name: "Unit Test", "Mock 4", "UT-4 ADV Paper-1". What follows a test
/// ("Test Discussion") is a lecture.
fn is_test(topic: &str) -> bool {
    let named = js::test(
        r"\b(tests?|exams?|examination|paper|mocks?|quiz)\b|\b(ct|at|ut|pt)[\s-]*\d",
        "i",
        topic,
    );
    named && !js::test(r"\b(discussion|analysis|solutions?|review)\b", "i", topic)
}

/// What one lecture cell holds.
#[derive(Default)]
struct Cell {
    classes: Vec<Class>,
    /// Its words when it has no time.
    off: String,
    trouble: bool,
}

fn cell(lines: &[Line]) -> Cell {
    let mut out = Cell::default();
    let mut words: Vec<String> = Vec::new();
    let mut note = String::new();
    for line in lines {
        let s = js::trim(&line.s);
        if js::test(r"^[-–—]+$", "", s) {
            continue;
        }
        if let Some((start, end, at)) = times(s) {
            let before = s.get(..at.start).unwrap_or("");
            let after = s.get(at.end..).unwrap_or("");
            words.push(before.to_owned());
            let topic = tidy(&words.join(" "));
            out.trouble |= topic.is_empty() || end <= start || !tidy(after).is_empty();
            out.classes.push(Class {
                kind: if is_test(&topic) { "test" } else { "lecture" }.to_owned(),
                topic,
                note: std::mem::take(&mut note),
                start: hhmm(start),
                end: hhmm(end),
            });
            words.clear();
        } else if let Some(m) = js::re(r"^\((.*?)\)?$", "").captures(s) {
            note = tidy(m.get(1).map_or("", |g| g.as_str()));
        } else {
            // Digits with AM or PM that aren't a time range: something went unread.
            out.trouble |= js::test(r"\d\s*(am|pm)\b", "i", s);
            words.push(s.to_owned());
        }
    }
    let rest = tidy(&words.join(" "));
    if out.classes.is_empty() {
        out.off = rest;
    } else {
        out.trouble |= !rest.is_empty();
    }
    out
}

/// Without the brackets and dashes that stood around it, and not endless.
fn tidy(s: &str) -> String {
    let t = clean(s);
    let t = t.trim_matches(|c: char| c.is_whitespace() || "()[]-–—:,;|".contains(c));
    js::utf16_slice(t, 0, MAX_TEXT)
}

/// `today` is `YYYY-MM-DD`.
pub fn read_sheet(boxes: &[TextBox], today: &str) -> Reading {
    let Some(today) = day_number(today) else {
        return no("days");
    };
    if boxes.len() > MAX_BOXES {
        return no("layout");
    }
    let all = lines(boxes);
    let Some((top, cols)) = headings(&all) else {
        return no("layout");
    };
    let batch = batch(&all, top);

    // Every line under the headings, in the column whose heading it stands under.
    let mut by_col: Vec<Vec<Line>> = cols.iter().map(|_| Vec::new()).collect();
    for line in all {
        // A heading repeated on a second page is no cell.
        if line.y <= top + 0.6 * line.h || heading(&line.s).is_some() {
            continue;
        }
        let nearest = cols
            .iter()
            .enumerate()
            .min_by(|a, b| {
                (a.1 .1 - line.mid())
                    .abs()
                    .total_cmp(&(b.1 .1 - line.mid()).abs())
            })
            .map(|(i, _)| i);
        if let Some(col) = nearest.and_then(|i| by_col.get_mut(i)) {
            col.push(line);
        }
    }

    let mut unsure: Vec<String> = Vec::new();
    let mut days: Vec<(f64, f64, Day)> = Vec::new();
    let mut cells: Vec<(Column, Vec<Block>)> = Vec::new();
    for ((kind, _), column) in cols.iter().zip(by_col) {
        if *kind != Column::Day {
            cells.push((*kind, blocks(column)));
            continue;
        }
        for b in blocks(column) {
            let text = b.text();
            let Some((date, agrees)) = dated(&text).and_then(|d| resolve(&d, today)) else {
                unsure.push(format!("I couldn't read this as a day: “{}”.", tidy(&text)));
                continue;
            };
            if !agrees {
                unsure.push(format!(
                    "“{}”: that date isn't on that weekday. I took {}.",
                    tidy(&text),
                    date_of(date)
                ));
            }
            let size = b.lines.first().map_or(10.0, |l| l.h);
            days.push((
                b.mid(),
                size,
                Day {
                    date: date_of(date),
                    classes: Vec::new(),
                    off: String::new(),
                    doubts: Vec::new(),
                },
            ));
        }
    }
    if days.is_empty() {
        return no("days");
    }

    for (kind, column) in cells {
        // The cell of each day: every block nearest to it.
        let mut own: Vec<Vec<Block>> = days.iter().map(|_| Vec::new()).collect();
        for b in column {
            let nearest = days
                .iter()
                .enumerate()
                .min_by(|a, c| {
                    (a.1 .0 - b.mid())
                        .abs()
                        .total_cmp(&(c.1 .0 - b.mid()).abs())
                })
                .map(|(i, _)| i);
            if let Some(cell) = nearest.and_then(|i| own.get_mut(i)) {
                cell.push(b);
            }
        }
        for ((mid, size, day), blocks) in days.iter_mut().zip(own) {
            let (Some(first), Some(last)) = (blocks.first(), blocks.last()) else {
                continue;
            };
            let off_centre = (f64::midpoint(first.top(), last.bottom()) - *mid).abs() > *size;
            let lines: Vec<Line> = blocks.into_iter().flat_map(|b| b.lines).collect();
            let text = tidy(&join(&lines));
            if off_centre && !text.is_empty() {
                unsure.push(format!(
                    "{}: “{text}” may belong to the day above or below.",
                    day.date
                ));
            }
            match kind {
                Column::Doubts => doubts(&lines, day, &mut unsure),
                _ => {
                    let c = cell(&lines);
                    if c.trouble {
                        unsure.push(format!("{}: check “{text}”.", day.date));
                    }
                    day.classes.extend(c.classes);
                    if !c.off.is_empty() && !day.off.contains(&c.off) {
                        if !day.off.is_empty() {
                            day.off.push_str(", ");
                        }
                        day.off.push_str(&c.off);
                    }
                }
            }
        }
    }

    let mut days: Vec<Day> = days.into_iter().map(|d| d.2).collect();
    days.sort_by(|a, b| a.date.cmp(&b.date));
    for pair in days.windows(2) {
        if let [a, b] = pair {
            if a.date == b.date {
                unsure.push(format!("{} is on the sheet twice.", a.date));
            }
        }
    }
    for day in &mut days {
        day.classes.sort_by(|a, b| a.start.cmp(&b.start));
    }
    if days.iter().all(|d| d.classes.is_empty()) {
        return no("empty");
    }
    let (Some(from), Some(to)) = (
        days.first().map(|d| d.date.clone()),
        days.last().map(|d| d.date.clone()),
    ) else {
        return no("days");
    };
    Reading {
        ok: true,
        problem: None,
        week: Some(Week {
            batch,
            from,
            to,
            days,
        }),
        unsure,
    }
}

/// "BATCH : Rankers", above the headings: on one line, or the name beside the label.
fn batch(all: &[Line], top: f64) -> String {
    let above = || all.iter().filter(|l| l.y < top);
    let label = js::re(r"^batch\s*[:-]?\s*(.*)$", "i");
    above()
        .find_map(|l| {
            let own = tidy(label.captures(&l.s)?.get(1)?.as_str());
            if !own.is_empty() {
                return Some(own);
            }
            above()
                .filter(|o| (o.y - l.y).abs() < 0.5 * l.h && o.x0 > l.x1)
                .min_by(|a, b| a.x0.total_cmp(&b.x0))
                .map(|o| tidy(&o.s))
        })
        .unwrap_or_default()
}

fn doubts(lines: &[Line], day: &mut Day, unsure: &mut Vec<String>) {
    for line in lines {
        if js::test(r"^[-–—]*$", "", js::trim(&line.s)) {
            continue;
        }
        let read = times(&line.s).and_then(|(start, end, at)| {
            let who = tidy(line.s.get(..at.start)?);
            (!who.is_empty() && end > start).then(|| Doubt {
                who,
                start: hhmm(start),
                end: hhmm(end),
            })
        });
        match read {
            // The sheet repeats a slot when two people hold it: once is enough here.
            Some(d) if day.doubts.contains(&d) => {}
            Some(d) => day.doubts.push(d),
            None => unsure.push(format!(
                "{}: I couldn't read “{}” under doubts.",
                day.date,
                tidy(&line.s)
            )),
        }
    }
}
