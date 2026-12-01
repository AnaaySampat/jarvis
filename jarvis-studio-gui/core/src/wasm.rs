//! The WebAssembly ABI — the only `unsafe`-lint exception in the crate, because
//! `#[no_mangle]` exports count as unsafe code. There are no `unsafe` blocks.
//!
//! Protocol (see `src/brain/core.ts`), single-threaded and non-reentrant:
//! 1. `jc_input(len)` sizes the input buffer and returns where JS writes the request;
//! 2. `jc_call(len)` runs [`crate::bridge::call_json`] on it and returns the output length;
//! 3. `jc_output()` returns where JS reads that many bytes of response.
//!
//! Both buffers are reused across calls, so nothing is ever freed by JS.
#![allow(unsafe_code)]

use std::cell::RefCell;

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn jc_input(len: usize) -> *mut u8 {
    INPUT.with(|buf| {
        let mut buf = buf.borrow_mut();
        buf.clear();
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn jc_call(len: usize) -> usize {
    let response = INPUT.with(|buf| {
        let buf = buf.borrow();
        crate::bridge::call_json(buf.get(..len).unwrap_or(&[]))
    });
    OUTPUT.with(|out| {
        let mut out = out.borrow_mut();
        *out = response;
        out.len()
    })
}

#[no_mangle]
pub extern "C" fn jc_output() -> *const u8 {
    OUTPUT.with(|out| out.borrow().as_ptr())
}
