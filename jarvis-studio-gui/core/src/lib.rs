//! # jarvis-core — the brain's functional core
//!
//! JARVIS's brain is split in two (docs/ARCHITECTURE.md §10):
//!
//! * **This crate** holds the *decisions*: pure functions from facts to answers —
//!   which model class a request needs, whether a provider error means "spent" or
//!   "busy", whether a sentence is a complete one-step command. No I/O, no clock, no
//!   randomness, no global state: everything a decision needs arrives as an argument
//!   (including `now`), and everything it changes is returned.
//! * **The TypeScript shell** (`src/brain/`) does the *effects*: network, storage,
//!   timers, the native bridge, React. It calls in here through one entry point.
//!
//! The crate is compiled to WebAssembly (`cdylib`) and loaded by `src/brain/core.ts`,
//! so calls are synchronous and the browser preview and Vitest run the same code as
//! the phone. It is also an `rlib`, so the Tauri shell can link it natively.
//!
//! ## One entry point
//!
//! Every operation is reached through [`bridge::call`] by a dotted name
//! (`"policy.model_class_for"`) with a JSON array of arguments. Each domain module
//! owns a `dispatch` that maps its names to typed functions; nothing else is exported
//! to JavaScript. Adding an operation = a `pub fn` in its domain + one `dispatch` arm +
//! a typed wrapper in the TypeScript facade that used to hold the logic.
//!
//! ## JavaScript parity
//!
//! Ported functions must answer exactly as the TypeScript they replaced: the
//! colocated Vitest suites run against this crate. [`js`] holds the helpers that
//! keep string lengths (UTF-16), regex word boundaries (ASCII) and the like identical.

pub mod bridge;
pub mod js;

pub mod background;
pub mod content;
pub mod hud;
pub mod info;
pub mod language;
pub mod memory;
pub mod notice;
pub mod pet;
pub mod policy;
pub mod proof;
pub mod providers;
pub mod remote;
pub mod routing;
pub mod schedule;
pub mod setup;
pub mod study;
pub mod tools;
pub mod voice;

#[cfg(target_arch = "wasm32")]
mod wasm;

pub use bridge::{call, CoreError};
