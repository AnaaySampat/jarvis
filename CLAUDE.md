# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

## What this is

`aura-android` is the Android port of JARVIS (a voice assistant with app/PC control). It
is a **separate fork** of the Windows desktop app (`aura`, the sibling folder) — same
Tauri 2 + React shell, but the Python backend brain is **reimplemented in TypeScript and
runs inside the app** (no on-device Python). The brain's pure decisions are in a **Rust
core** (`jarvis-studio-gui/core/`) compiled to WebAssembly; the TypeScript keeps the effects. The original Python lives in the sibling
`aura/jarvis-studio-backend/`; it is a porting blueprint only — never edit or import it
from here.

## Read these before assuming anything

- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — how the four layers fit together and
  the rules that keep them from multiplying. The section numbers below refer to it.
- **[docs/STATUS.md](docs/STATUS.md)** — what is live-verified vs merely built vs open.
  **Check it before calling a feature unfinished or untested** — a lot of what looks
  half-done has been confirmed on a real device.
- **[docs/SECURITY.md](docs/SECURITY.md)** — security status and open findings. Read its
  *Current status* section first.
- Feature docs: `docs/GESTURE-CONTROLS.md`, `docs/USER_SKILLS.md`, `docs/AGENT_WORKFLOWS.md`;
  roadmap and its milestone gate: `docs/ECOSYSTEM-PLAN.md`, `docs/acceptance/FOUNDATION.md`;
  the ranked plan for the next few months (ideas, foundations F0–F6, quick wins, settled
  disputes): `docs/MASTERPLAN.md`.
  No dated session logs or per-session test plans in `docs/`: pending device checks go in
  `docs/TESTS-NEEDED.md`, results go into STATUS, history is git.

## Commands

All commands run from `jarvis-studio-gui/` (npm scripts: its `package.json`).

Vite and Vitest build the Rust core first (`core/build.mjs`, which adds the
`wasm32-unknown-unknown` target on first use). Rust core checks, from `jarvis-studio-gui/core/`:

```
cargo test
cargo fmt
cargo clippy --all-targets -- -D warnings
cargo clippy --target wasm32-unknown-unknown -- -D warnings
```

Device build + install (`ANDROID_HOME`/`NDK_HOME` must already be set):

```
npx tauri android build --apk --target aarch64             # real device (release, app's key)
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
npx tauri android build --debug --apk --target x86_64      # emulator (debug key)
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
adb shell am start -n com.jarvis.app/.MainActivity
```

No phone? `.\scripts\emulator.ps1` (from the repo root) creates the `jarvis_test` AVD on
first run, boots it, installs the debug APK and launches it. `-Build` rebuilds the APK for
arm64 + x86_64 first (one APK for phone and emulator); `-Mic` passes the laptop mic in.

Releases: bump the version (`package.json` + lockfile, `src-tauri/tauri.conf.json` including
`bundle.android.versionCode`, Cargo manifest/lockfile), add
`docs/releases/v<version>.json` + `.md` (README ▸ Releasing), then push a
tag exactly `v<version>` (never make a release by hand); `.github/workflows/release.yml` checks, builds a signed APK and publishes
the GitHub release (README ▸ Releasing has the signing secrets it needs).

**`tauri android dev` hangs after building — do not use it.** Use `tauri android build`
(it exits cleanly), then `adb install` + `adb shell am start` manually.

**Don't `adb shell am force-stop com.jarvis.app`** — Android then *disables* JARVIS's
accessibility service and every phone task fails until the user re-enables it. Restart
with `adb install -r` or `am start` instead.

**The lab** (`npm run lab -- <scenario>`, `lab/README.md`) runs scenarios on an emulator against a fake
internet and a stand-in messenger, and judges them from Android's state, never JARVIS's words. The laptop is
too weak for it: `.github/workflows/lab.yml` runs them all in the cloud on a push to `claude/proving-ground`.

The emulator is for UI, onboarding and chat. It renders on the host GPU now (the old
software-GPU AVD is what made SystemUI ANR). Audio, wake word, accessibility control and
remote-PC pairing are only verified on a real device; `-Mic` is untested with them.

## The rules that actually matter

These are the ones that get broken by well-meaning changes. Details in ARCHITECTURE.md.

1. **One dispatch chokepoint.** `tools/registry.ts` advertises; `tools/dispatch.ts`
   executes. Native function calls lower to an action-spec and hit one
   dispatcher (there is no text-tag parser). **Never add a second execution path.** A tool
   is defined once, in `tools/definitions/`; §3 lists what else a new one needs. (§3)

2. **One native bridge.** Kotlin `PhonePlugin.kt` → Rust `#[command]` → `invoke(
   "plugin:phone|<name>")` in `platform/index.ts`. New capability = a new command here,
   not a new path. Keep the three name spellings in sync (snake_case JS/Rust, camelCase
   Kotlin, plus `build.rs` `COMMANDS` and `mobile.rs`'s `run_mobile_plugin` strings). (§5)

3. **Never claim a tool succeeded unless its actual return value says so.** Carried over
   from the Python brain; enforced throughout dispatch, the operator loop and remote task
   resolution. This is the app's core trustworthiness property, not a nicety.

4. **Don't use the Tauri event/Channel bridge for native→JS signals.** It silently drops
   callbacks during WebView startup reloads on this device (confirmed live). Poll a
   monotonic `seq` counter over `invoke()` instead — that's what wake word
   (`poll_wake_word`, 140 ms) and the STOP overlay (`poll_stop_overlay`, 250 ms) do. (§5)

5. **Desktop-only Rust goes behind `#[cfg(desktop)]`**, not a runtime `IS_MOBILE` check.
   `src-tauri/src/lib.rs` gates the tray, global hotkey and Python sidecar this way. The
   React side *does* use runtime `IS_MOBILE` branches, since one component tree renders on
   both platforms. (§8)

6. **Don't move the wake-word listener into a React effect.** It's a module-level
   singleton (`syncWakeWord()`, keyed by a config-hash signature) on purpose — StrictMode's
   mount→unmount→remount was killing the engine mid-boot. (§8)

7. **`quota.ts` mirrors the desktop's `llm/quota.py`, with one gap.** Per-minute vs per-day
   bench windows exist on both; the capped transient ladder (20s → 2m → 10m for a route
   that keeps timing out) is phone-only — the desktop still uses a flat 20s. (§2)

8. **"Memory" is ambiguous here — check which store.** Keyword recall
   (`memory/store.ts`), semantic/embedding recall (`memory/vectorStore.ts`), verified
   procedural workflows (`memory/proceduralLearning.ts`), and lessons from failed tasks
   (`jarvis_lessons_v1`, native, each off until the user turns it on) are four separate systems. (§7)

9. **Don't reintroduce a native STT/TTS plugin.** Speech deliberately uses the WebView
   (`platform/webspeech.ts`, `platform/stt.ts`). The native `speak`/`stop_speaking` commands
   are a different thing — the phone talking *as* a remote-controlled device. (§5)

10. **Tests are colocated** — `foo.test.ts` next to `foo.ts`, not in a `tests/` tree.
    Model behaviour has its own: `brain/replay/fixtures.json` holds real (or live-observed)
    model replies that `replay.test.ts` plays through the real turn loop. When a model
    surprises you on a device, add the turn there. `npm run test:live` asks a real model
    the same questions (needs GEMINI_API_KEY or GROQ_API_KEY in the environment).

11. **The phone operator loop is native — keep it there.** `OperatorCore.kt` runs the
    loop; JS only starts it (`operator_start`) and polls it (`operator_status`). A hidden
    WebView is paused ~60s after JARVIS leaves the foreground (measured on-device), and a
    phone task is backgrounded by definition. Nothing mid-task may wait on the WebView. (§4)

12. **After modifying code, run `graphify update .`** to keep `graphify-out/` current
    (AST-only, no API cost). For codebase questions, `graphify query "<question>"` first.

13. **The search-grounded model estimate runs ONLY from the Re-rank button**
    (`modelRanker.estimateUnknown`). It spends the Gemini quota chat and phone tasks
    share; running it on launch was a deliberate removal (2026-09-25) — don't re-add it.
    Pooled providers stay out of the ranked ladder (tail fallbacks only). (§2)

14. **`src-tauri/gen/android` is committed.** It carries `allowBackup="false"`, the
    release cleartext rule (allowed, for `ws://` pairing over Tailscale) and signing (key from
    `keystore.properties` there or in `~/.jarvis-signing/`; never the debug keystore, and a
    debug APK can't update the published app — don't uninstall to force it). `tauri android init` overwrites it — diff
    before committing. Keep `npm run lint` at 0 problems; a new `eslint-disable` needs a
    reason next to it. (§9)

15. **Decisions in Rust, effects in TypeScript.** Pure brain logic (classifying, matching,
    validating, formatting, bench arithmetic) lives in `core/` and is reached only through
    `coreCall("<domain>.<fn>")` in `src/brain/core.ts`; the TS module that held it stays as a
    typed facade with the same exports. The core does no I/O, reads no clock (pass `now`),
    keeps no state between calls, and must answer exactly as the TS did (use `core/src/js.rs`:
    `js::re` for regexes, UTF-16 lengths). Nothing calls it at import time
    (`src/main.test.js`). New pure logic goes in Rust; anything async or stateful stays TS. (§10)

## Keeping the docs true

When a change makes one of the docs wrong, fix the doc in the same pass:

- New subsystem, new bridge command, new core domain, or a changed rule → `docs/ARCHITECTURE.md`
- A feature verified on a device, or a new known gap → `docs/STATUS.md`
- A security finding closed or introduced → `docs/SECURITY.md` *Current status*
- Anything a newcomer needs in the first five minutes → `README.md`
