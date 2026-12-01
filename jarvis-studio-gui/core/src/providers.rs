//! The `providers` domain. Operations are called as `"providers.<name>"` (see `bridge::call`).

use crate::bridge::{unknown, CoreError};
use serde_json::Value;

pub(crate) fn dispatch(name: &str, _args: Value) -> Result<Value, CoreError> {
    unknown(name)
}
