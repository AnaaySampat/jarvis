//! Reading foreign JSON the way JavaScript does.
//!
//! The TypeScript read provider replies as `data.current?.temperature_2m` and checked
//! `typeof x === "number"` where it mattered: a field of the wrong type was simply
//! `undefined`, never an error. [`Soft`] gives the Rust side the same tolerance, so a
//! server that sends `"humidity": "n/a"` costs one field, not the whole answer.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

/// A field that is `Some` only when it is present *and* of the expected type.
#[derive(Debug, Clone)]
pub struct Soft<T>(pub Option<T>);

impl<T> Default for Soft<T> {
    fn default() -> Self {
        Self(None)
    }
}

impl<'de, T: DeserializeOwned> Deserialize<'de> for Soft<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(d)?;
        Ok(Self(serde_json::from_value(value).ok()))
    }
}

impl<T> Soft<T> {
    /// The value, if the field was there and well-typed.
    pub fn get(&self) -> Option<&T> {
        self.0.as_ref()
    }
}

impl Soft<String> {
    /// The string, or `""` (`x ?? ""`).
    pub fn or_empty(&self) -> &str {
        self.0.as_deref().unwrap_or("")
    }
}

impl<T: Default> Soft<T> {
    /// The value or its default.
    pub fn or_default(self) -> T {
        self.0.unwrap_or_default()
    }
}

/// Decode `value` as a `T` of all-[`Soft`] fields; anything unusable is the default.
pub fn read<T: DeserializeOwned + Default>(value: Value) -> T {
    serde_json::from_value(value).unwrap_or_default()
}

/// JavaScript truthiness of a JSON value.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}
