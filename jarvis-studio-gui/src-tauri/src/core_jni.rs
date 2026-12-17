//! The Rust core, called straight from Kotlin (MASTERPLAN F2's JNI spike).
//!
//! The core (`../core`, `jarvis_core`) normally runs as WebAssembly inside the WebView,
//! so native code that runs while JARVIS is closed (`PlanRunner.kt`) couldn't ask it
//! anything. This is the one entry point it can: `RustCore.call(request)` in Kotlin, the
//! same `{"op","args"} → {"ok"}|{"err"}` bridge the WebAssembly ABI uses
//! (`jarvis_core::bridge::call_json`, which never panics on any input).
//!
//! The spike's question (ARCHITECTURE §10): can the app's own native library, loaded in
//! a process the WebView never started, answer the core's pure decisions, and at what
//! cost? The plan runner asks as a second reader of a plan it has already read itself
//! (`PlanCore.agreed`); the overnight self-test (`SelfTestNight.kt`) asks for its verdicts
//! (`setup.overnight_test`). Nothing here touches the phone.
//!
//! Panics: the release profile aborts on panic, so a panic here would end the app's
//! process. Nothing on this path panics: the bridge returns errors as values, and every
//! JNI call's failure is answered with `null` (Kotlin then decides alone).

use jni::objects::{JObject, JString};
use jni::sys::jstring;
use jni::JNIEnv;

/// `com.jarvis.phone.RustCore.call(request: String): String?`.
#[no_mangle]
pub extern "system" fn Java_com_jarvis_phone_RustCore_call<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    request: JString<'local>,
) -> jstring {
    let Ok(input) = env.get_string(&request) else {
        return std::ptr::null_mut();
    };
    let input: String = input.into();
    let reply = jarvis_core::bridge::call_json(input.as_bytes());
    let text = String::from_utf8(reply)
        .unwrap_or_else(|_| r#"{"err":"the core answered with invalid text"}"#.to_owned());
    env.new_string(text)
        .map(JString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}
