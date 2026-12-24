//! The `study` domain (JEE Missions): a coaching class's weekly timetable, and what
//! follows from it. `sheet.rs` reads the timetable from the words on a page and where they
//! stand; `week.rs` puts a week into the agenda and answers questions about it; `revise.rs`
//! decides what the evening asks and which revision to suggest.
//!
//! No model anywhere: the same sheet gives the same week every time, and what is weak is
//! what the user said was weak.

pub(crate) mod revise;
pub(crate) mod sheet;
pub(crate) mod week;

use crate::bridge::{unknown, CoreError};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    if let Some(answer) = sheet::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = week::dispatch(name, &args) {
        return answer;
    }
    if let Some(answer) = revise::dispatch(name, &args) {
        return answer;
    }
    unknown(name)
}

#[cfg(test)]
mod tests;
