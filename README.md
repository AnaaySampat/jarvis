
# JARVIS for Android

**Control your phone. Work on your PC. Boss your TV around.**

JARVIS is a voice assistant for Android that can open your apps, handle stuff on your paired Windows PC, dig up answers with sources, and actually remember things about you. Say **"Hey Jarvis"**, type something, or pick a specialist agent. Your call.

There's an ecosystem foundation preview that adds Health and private diagnostics. It's off until you flip it on in Settings → Advanced → Ecosystem Health → Foundation preview. Nothing about your current setup changes, and the [later ecosystem milestones](docs/ECOSYSTEM-PLAN.md) are still waiting on the recorded [live acceptance gate](docs/acceptance/FOUNDATION.md).

**[Download for Android](https://github.com/AnaaySampat/jarvis/releases/latest)**
· [Get started](#get-started)
· [What's new in v2.5.6 RC3](https://github.com/AnaaySampat/jarvis/releases/tag/v2.5.6-RC3)
· [Windows companion](https://github.com/AnaaySampat/jarvis-windows)

<table align="center">
  <tr>
    <th align="center">Modern</th>
    <th align="center">Iron Man</th>
  </tr>
  <tr>
    <td align="center"><img src="screenshot-home.png" width="340" alt="JARVIS for Android - Modern home screen" /></td>
    <td align="center"><img src="screenshot-ironman.jpg" width="340" alt="JARVIS for Android - Cyan Iron Man home screen" /></td>
  </tr>
</table>

## The good stuff

### Talk to your phone, and it just does things

Tell JARVIS to open an app, play a song, snap a photo or change a setting. It looks at your screen, works through the task one step at a time, and double-checks that it actually worked. It runs natively on Android, so it keeps going even when another app is in front. And if it starts doing something weird, there's a floating **STOP** button you can smash from anywhere.

The everyday stuff (flashlight, volume, brightness, music) skips all that and goes straight to your phone. Messages and calls work with contact names, and you get a confirmation on screen before anything goes out, so no accidental "I love you" to your boss. **"Hey Jarvis"** listens on-device through a foreground service, even when the app's in the background. Tap-to-talk sends as soon as you stop speaking, and spoken replies and conversation mode are in there too.

### Watch it work in chat

Tool calls show up live inside each reply. Tap a row to peek at its safe inputs, outcome and timing. Longer phone/PC tasks stack their progress underneath, with links to Tasks and STOP. Activity sticks around with your saved chats, and if something gets interrupted, it comes back marked as unconfirmed so you can check on it.

### Specialist agents (research runs right on your phone)

Pick an agent from the row in chat, use a handle like `@research`, or just say **"Tell the research agent to…"**. If you don't care, **Auto** picks the tools for you.

| Agent | What it's good at |
|---|---|
| **Research** | Searches the web, reads public sources, compares what it finds and answers with links. Runs on your phone, no PC needed. |
| **Phone** | Runs apps and handles device controls, messages and calls. |
| **Files** | Reads and summarises text files in a folder you give it access to. |
| **Scheduler** | Alarms, timers, reminders, your agenda and routines. |
| **Content** | Drafts posts, messages and docs, and makes images with a supported provider. |
| **Desktop & Browser** | Works in Windows apps or your PC's browser, signed-in sessions included. Needs the paired Windows app. |

Handoffs between agents and whatever they find show up right in the conversation. You can also attach a **photo or screenshot** and ask JARVIS about it.

### Hand gestures (preview)

On your phone, tap **Gestures** in the top action row to get set up and calibrated. **Guide** walks you through placement, practice and assigning actions. **Phone** gives you playback, volume, flashlight and brightness controls with no PC. Custom-pose capture now has you pick the action first, shows a countdown with progress, then lets you try a safe practice run.

Open **Hands-free** on Home to read, follow steps or control music. Reading and step buttons work even with the camera off. Hit **Learn** to practice without anything actually triggering, or **Tune** for presets and mappings, then fire up the camera when you're ready. Settings → Voice links to the same spot.

You can control music/TV, PC slides, push-to-talk, instructions and timers, reading/bookmarks, saved routines, mic mute, countdown photos, HUD pinch/drag and your own calibrated poses. Remap whatever you want and tweak the hold/release timing. Recognition stays on-device, there's always a visible Stop button, and sessions cap out at five minutes. Check [gesture controls](docs/GESTURE-CONTROLS.md) for setup, defaults and limitations.

### Your Windows PC, from your couch

Scan a QR code to pair, then **throw whole tasks at your PC**, watch its screen live and control it by touch. Works on the same Wi-Fi or from anywhere through Tailscale. Turn on Wake-on-LAN and you can wake the paired PC from your home network too.

It goes the other way as well. Say **"Set an alarm on my phone"** at your PC (or send it through the PC's WhatsApp integration) and it reaches your phone and reports back. Alarms, timers, reminders, device switches, volume and music all work. Switch it on under **Settings → PC & WhatsApp**.

### TV control, by voice and by sight

Tell JARVIS to play a Netflix episode, search YouTube, pause, change the volume or open an app on your Android TV. Ask **"What's on my TV?"** and it'll look at the screen. For visual stuff, it can click through menus and check each step as it goes. Heads up: protected screens like Netflix block screenshots, so those are a no-go.

Share a **YouTube or Netflix link** to JARVIS from Android's Share menu and it plays on your TV. Supported TVs can wake up too if Remote Start is on. TV control uses the TV's network debugging connection, so there's nothing to install on the TV itself.

### Memory and routines that follow you around

**Tell one device and both know.** Saved facts and routines sync between your phone and paired PC when they're connected. Forget something on one and it's gone from the other. There's an optional daily memory digest that skims your own messages while JARVIS is open and keeps up to five new facts. Review or delete them in Memory, or turn the digest off.

Got stuff you ask for all the time? Make it a named routine like **"movie night"** or **"bedtime"**. Run it by voice or from the home-screen card, and edit the steps and schedules right in the app. Timed routines can ping you even when JARVIS is closed, and you just tap the notification to run them. A synced timed routine keeps running on the device where it started.

**"When I get home, turn on the TV and play lofi."** Arrival routines spot your home Wi-Fi and send you a tap-to-run notification. No location permission needed.

### Cyan Iron Man HUD, or a clean Modern look

Go full **Iron Man** with the animated reactor and helmet, HUD fonts and ring gauges. Or keep it chill with the **Modern orb** and clean cards you saw up top. Tweak colours, fonts, glow, backgrounds (your own pic works too), card order and spacing. Save your own themes or import someone else's.

The home screen pulls together voice and device status, routines, weather, agenda, battery and network cards. There's a command palette, plus searchable settings, memory and recent chats, so nothing's hard to find.

### Pick your AI (with backups if one flakes out)

Use **Gemini, Groq or Vertex AI**, and toss in optional OpenRouter, NVIDIA and Mistral keys if you want. Pick a provider and model yourself, or let **Auto** route requests across whatever models your keys can reach. Smart routing looks at how hard the task is and how the models rank, and if a key or model hits a limit, JARVIS just tries the next one.

The whole assistant lives inside the Android app and uses the cloud AI providers you choose. **No PC and no self-hosted server needed** for the phone assistant or research.

## Try saying

| Say or type | What happens |
|---|---|
| "Hey Jarvis, open Spotify and play lofi." | Opens the app and runs it on your phone. |
| "@research compare three note-taking apps and cite your sources." | Researches and compares options right on your phone. |
| "Message Mom on WhatsApp: on my way." | Writes the message and waits for your thumbs-up. |
| "Play Stranger Things season 1 episode 1 on the TV." | Finds the episode and plays it on your TV. |
| "Remember that I prefer short answers." | Saves it and shares it with your paired PC. |
| "When I get home, turn on the TV and play lofi." | Sets up an arrival routine you run from its notification. |
| "Switch to Iron Man mode." | Changes up the home-screen look. |

Also in the box: weather, news, web search, places and directions, reminders, alarms, timers, calendar, notification reading and replies, QR codes, image generation and clipboard tools. Plain weather and notification reads take a direct tool path, and verification codes get redacted from notification text.

## Get started

**Android 7.0+ · 64-bit ARM · Current release: v2.5.6 RC3**

1. **[Grab the latest APK](https://github.com/AnaaySampat/jarvis/releases/latest)** and install it on your phone.
2. **Poke around without an AI key**, or **hook up a provider** during setup. Get a key from [Google AI Studio](https://aistudio.google.com/) or [Groq](https://console.groq.com/), or use a Vertex AI service-account JSON file for Google Cloud.
3. **Turn on what you want.** App control needs Android Accessibility access. Contacts, notification access and other permissions get requested when they're needed.
4. **Make it one gesture away (optional).** **Settings → Voice → Make JARVIS your phone's assistant**, then pick JARVIS as the digital assistant app. Your assistant gesture now pops JARVIS up as a card over whatever app you're in, already listening, in place of your current assistant. It answers, does the thing, and gets out of the way.
5. **Start with the mic or chat.** If you feel like it, open **Remote PC & TV** to pair the [Windows app](https://github.com/AnaaySampat/jarvis-windows) or set up your TV.

Not sure how something works? **☰ ▸ Docs** explains every feature, with requests you can try straight from the page. First launch goes straight to setup. For a quick intro to the buttons and to pick your shortcut bar, open **Settings → Interface → Edit top bar** (replay the intro from there too). Add whatever shortcuts you like, reorder them, and swipe the bar if they don't all fit. The home screen starts simple; Customize brings back the device, battery, network and action-log cards. **Ideas** has example requests if you're stuck on what to say.

Your keys are encrypted on the phone with Android Keystore and only go to their own provider. Check [security and permissions](docs/SECURITY.md) to see how phone and PC control are protected.

<details>
<summary><strong>Compatibility, experimental features and test coverage</strong></summary>

- **PC features** need the paired Windows app. Keep it updated so shared memory and requests between devices keep working. Incoming requests need JARVIS open or recently used on the phone. Wake-on-LAN needs to be enabled on the PC and both devices on the same home network.
- **TV setup** needs network/USB debugging turned on and an address JARVIS can reach. Remote Start is what lets supported TVs wake up. If you've got separate router networks, you might need Access Point mode or a Tailscale address.
- **"Send this to the TV"** hands off supported YouTube or Netflix playback from your phone, and it needs notification access. YouTube uses the detected playback position, and Netflix uses its saved resume point. The phone-to-TV handoff still needs an end-to-end device test.
- **Phone-side WhatsApp commands** are experimental and still need an end-to-end device test. Listed contacts can send "Jarvis, …" requests, answered through WhatsApp's notification reply action, even when the PC is offline. Set it up in **Settings → PC & WhatsApp**. "Message yourself" doesn't create the notifications this relies on, so if you want to use your own number, JARVIS needs a separate number. Android's background limits may mean you have to tap a notification to keep things going.
- **Android permissions** can limit direct controls. Wi-Fi, Bluetooth, mobile data and airplane mode fall back to the step-by-step operator when direct switching is blocked. On Android 15+, JARVIS can only directly end the Do Not Disturb rule it started itself. For sideloaded notification access, you may need to go to **App info → ⋮ → Allow restricted settings** first.
- **Research** reads public page text, so JavaScript-only, login-protected or challenged pages might need another source. Places lookup can fail when public map services time out.
- **Test coverage** differs per feature. What's been checked on a real device and what's only unit-tested is in the status doc below.

See [feature status and known gaps](docs/STATUS.md).

</details>

---

## Build and run

The Android app runs on a Tauri 2 / Rust shell, a React interface, a TypeScript brain whose decisions run in a Rust core (compiled to WebAssembly), and a Kotlin plugin. Architecture and contributor notes live in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [CLAUDE.md](CLAUDE.md).

Run everything from `jarvis-studio-gui/`.

You need Node and Rust (Tauri needs Rust anyway). The first `npm test`, `npm run dev` or `npm run build` compiles the Rust core in `core/` to WebAssembly and adds the `wasm32-unknown-unknown` target if it's missing (`rustup target add wasm32-unknown-unknown` does the same by hand).

Quick checks (no Android toolchain needed):

```bash
npm run typecheck && npm run lint && npm test
```

The Rust core has its own checks (from `jarvis-studio-gui/core/`):

```bash
cargo test && cargo clippy --all-targets -- -D warnings
```

Want to see the HUD in a browser? Native plugins don't exist there, so phone control, wake word and TTS won't work. You just get layout and chat:

```bash
npm run dev
```

To build and install a real debug APK, make sure `ANDROID_HOME` and `NDK_HOME` are already set:

```bash
npx tauri android build --debug --apk --target aarch64
```

```bash
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

```bash
adb shell am start -n com.jarvis.app/.MainActivity
```

No phone? Run this from the repo root. It makes a `jarvis_test` emulator the first time, boots it, installs the debug APK and opens JARVIS. `-Build` rebuilds the APK for arm64 + x86_64 first, so the same file works on your phone and the emulator:

```bash
powershell -ExecutionPolicy Bypass -File scripts/emulator.ps1 -Build
```

Stuff to know before you build:

- **`tauri android dev` hangs after building, so don't use it.** Use `tauri android build` (it exits cleanly), then `adb install` + `adb shell am start`.
- **The emulator is for UI, onboarding and chat.** Audio, wake word, app control and PC pairing have only been checked on a real phone. `-Mic` pipes your laptop mic in, but nobody's tried voice through it yet.
- **Don't run `adb shell am force-stop com.jarvis.app`.** Android responds by switching off JARVIS's accessibility service, and every phone task breaks until you turn it back on in Settings ▸ Accessibility. To restart, use `adb install -r` or `am start` instead.

A release build is signed with the key named in `src-tauri/gen/android/keystore.properties` or, if that's absent, `~/.jarvis-signing/keystore.properties` (see `keystore.properties.example`). With neither, the release APK is unsigned and won't install. It never falls back to the debug key. A debug APK is signed with your machine's debug key, so it can't update the published app; don't uninstall to get around that, it wipes your data. `src-tauri/gen/android` is committed on purpose. It holds hand-made settings (`allowBackup="false"`, the release cleartext rule, signing) that a fresh `tauri android init` would wipe out.

## Continuing the Rust refactor

Work in progress (started 2026-12-01): refactor the brain and move as much of it as makes
sense to Rust. Read this, then ARCHITECTURE §10, CLAUDE.md rule 15 and
`jarvis-studio-gui/src/brain/README.md` ("What runs in Rust") before touching it.

### The design, in one paragraph

The brain's **pure decisions** are in a Rust crate, `jarvis-studio-gui/core/`, compiled to
WebAssembly and loaded once at startup (`initCore()` in `main.jsx`; the Vitest setup in
`core/vitest-setup.mjs`). TypeScript keeps the **effects** (network, storage, timers, the
native bridge, the async turn loop). A ported TS module keeps every export and calls
`coreCall("<domain>.<fn>", ...args)` from `src/brain/core.ts`, the only door into Rust; the
crate routes by domain prefix in `core/src/bridge.rs`. Calls are synchronous, so nothing
async rippled through the brain, and the existing Vitest suites run against the Rust
unchanged: they are the parity oracle. WebAssembly was chosen over Tauri `invoke()` commands
for exactly those two reasons; the crate is also an `rlib` the Tauri shell can link later.

### Where it stands

On `main` (merged, tested, pushed 2026-12-02): the core scaffold; Rust ports of
`policy`, `tools`, `memory`, `schedule`, `info`, `routing`, `language`, `content` (in part)
and `providers` (decisions only); `remote/pc.ts` split into `remote/pc/`;
`tools/dispatch.ts` into `tools/handlers/` and `tools/registry.ts` into
`tools/declarations/` (the advertised palette was dumped for 12 configurations and is
byte-identical); `hooks/useBrain.js` split into `hooks/brain/*` (a ~400-line composition;
checked render-by-render against the original over 66 API calls); `loop.ts` `runTurnSteps`
and `index.ts` `createBrain` split into turn phases (`src/brain/turn/`,
`src/brain/requests/`); the route ladder, ranking and `fastFirst` ported to `routing`
(`rank.rs`, `ladder.rs`; parity-checked on thousands of random configs and rankings, and
a turn's ladder is now faster than the TS was); HTTP connection reuse for every model and
tool request (`src-tauri/vendor/tauri-plugin-http`, ARCHITECTURE §2); the `read_webpage`
private-host fix (docs/SECURITY.md); docs. Last full run (2026-12-02): 1,143 Vitest tests,
256 Rust tests, both clippy passes, typecheck, lint, the web build and the contract
fixtures all green. The web bundle was booted in Chromium (dev server and production
build: the `.wasm` loads, the app renders, no errors), and a chat message typed into the
production build gets the no-key reply.

Each port was parity-checked against the original TypeScript with throwaway differential
tests (random inputs, and for the quota book the stored bytes) before the scaffolding was
removed. Where a port would have made the app slower it was kept in TypeScript instead:

- **providers:** the request bodies and reply parsing (`gemini.ts` `buildRequest`/
  `parseResponse`, the OpenAI-compatible body and reply) stay TS. A body is the whole
  palette plus history; building it in Rust shipped 15–30 KB across the bridge on every
  model call and measured ~10× slower (0.77 ms vs 0.06 ms). Rust has the listing pickers,
  the Settings model filters, `generationConfig`, `reasoning_effort` and
  `wordsInsteadOfCall`.
- **language:** `conversation.ts` `withToolTrace` stays TS (it reshapes the whole stored
  history every turn, and the Rust message type dropped fields it doesn't declare).
- **content:** `formatting.ts`, `documentHtml`, `wmoCodes.ts`, `textFile`, the share-link
  helpers and the Netflix page readers stay TS (per-paragraph calls on every render, ~1 MB
  pages, `Intl`, `URL`); brain README has the reasons.
- **routing:** `quota.routeKey` stays a TS template string (with the book view cached,
  `usable()` is back to TS speed), `liveModelId` skips the core when nothing is remapped,
  and the ranker asks the catalog once for all listed models (`catalog_describe`) instead
  of four calls per model.

**Never run on a phone, and no APK was built**: the session's container could not reach
the Android SDK host. CI's `android-foundation` job is the first APK build; the device
checks are at the top of `docs/TESTS-NEEDED.md`.

### Unfinished work, saved on GitHub

None: every `wip/*` branch is merged into `main` (each branch's tip is
the finished version). Open points they left:

- `js::re` with the `i` flag uses Unicode case folding, so `ſ` matches `s` and the Kelvin
  sign matches `k`, which JavaScript's non-`u` regexes don't ("jarviſ, call mum" is a
  direct command). Harmless in practice; fix in `js.rs` (item 4 below).
- `language` no longer keeps one TS bug: `mention("@constructor hi")` returned the JS
  `Object` function as an agent; Rust returns none.
- `content`: a title cut mid-surrogate-pair ends in U+FFFD instead of half a character, and
  a lone surrogate in any string becomes U+FFFD crossing the bridge (also `shellQuote`'s
  input; the output is still one safely quoted word).
- `modelRanker.compute` takes ~2.8 ms on 300 listed models (the old TS took ~1 ms): the
  `regex` crate is built without its perf engines to keep the `.wasm` small (enabling them
  bought ~25% for +300 KB). It runs only when a provider's listing changes, not per turn.
- The model-id tables `routes.ts` used (`GOOGLE_FAST`, `GOOGLE_SMART`, …) now live in
  `core/src/routing/ladder.rs`: update them there.
- The connection-pool patch is unverified on a device (no APK could be built here); its
  check is in `docs/TESTS-NEEDED.md`.
- The `.wasm` is ~1.45 MB (ARCHITECTURE §10 said ~0.6 MB before the later domains).

### Still to do, in order

1. Split `remote/tv.ts`'s `Tv` class (~520 lines). (Done: `routes.ts`/`modelRanker.ts`
   ranking and `fastFirst` are in `routing/rank.rs` and `routing/ladder.rs`; `loop.ts`
   `runTurnSteps` and `index.ts` `createBrain` are split into `src/brain/turn/` and
   `src/brain/requests/`.)
2. Promote the JS-parity helpers each domain wrote privately (`js_num`, `to_fixed` with JS
   rounding, `encode_uri_component`, `cmp_utf16`, `truthy`, JS `String(x)`) into
   `core/src/js.rs` and dedupe (`core/src/tools/jsval.rs`, `core/src/info/fmt.rs`,
   `core/src/schedule.rs`, `core/src/memory/procedural.rs`, `core/src/language/jsval.rs`,
   `core/src/providers/json.rs`), and make `js::re`'s `i` flag fold case as JavaScript
   does (ASCII-only matches for non-ASCII letters like `ſ`).
3. Run the device checks in `docs/TESTS-NEEDED.md` and record results in `docs/STATUS.md`.

Deliberately staying TypeScript: `memory/vectorStore.ts` (embeddings would cross the bridge
as megabytes of JSON), `tools/operations.ts` `canonical`/`operationKey` (hashes stored on
phones depend on JS number printing and ICU key order), `parseToolArguments`, provider
request bodies and reply parsing, `withToolTrace`, the chat's
Markdown parser `formatting.ts` (called per paragraph and table cell on every render) with
`documentHtml`, and everything async. The Kotlin operator loop stays Kotlin (CLAUDE.md rule 11).

### Porting rules (how the merged ports were done)

- Rust goes in the domain's file `core/src/<domain>.rs` and submodules
  `core/src/<domain>/*.rs`; one `dispatch` arm per operation using `bridge::run` /
  `bridge::try_run`. Arguments arrive as a JSON array decoded into a tuple. A new domain also
  needs a line in `bridge.rs` and `lib.rs`.
- The TS facade keeps every export, type and doc comment; only bodies change. No caller and
  no test expectation changes. Things JSON can't carry (Map, Set, Date, Error, class
  instances, functions, NaN) are converted in the facade.
- **Pure means pure:** no clock (`std::time` panics on wasm32; pass `now`), no randomness,
  no time zones (pass local wall-clock fields; TS converts back with `Date` exactly as
  before), no state between calls (pass state in, return it).
- **Parity:** regexes through `js::re(jsSource, flags)` (translates `\b \w \d \s .` to JS
  meaning; refuses lookaround and backreferences, rewrite those by hand); `js::utf16_len` /
  `js::utf16_slice` for `length`/`slice`; `js::trim`. Optional TS fields are
  `#[serde(default, skip_serializing_if = "Option::is_none")]` (a `null` where TS had
  `undefined` breaks `toEqual`). Persisted formats stay byte-compatible. ICU
  `localeCompare` sorts stay in TS. Keep a TS bug for parity and report it, unless it's a
  security hole.
- Nothing may call the core while modules load (`src/main.test.js` checks). Batch per-item
  work into one call; don't ship big arrays across the bridge.
- No `unwrap`/`expect`/`panic!`/unchecked indexing outside tests (clippy denies them).

### Checks before merging anything

From `jarvis-studio-gui/core`: `cargo fmt --check && cargo test && cargo clippy
--all-targets -- -D warnings && cargo clippy --target wasm32-unknown-unknown -- -D
warnings`. From `jarvis-studio-gui`: `npm test && npm run typecheck && npm run lint &&
npm run build`, `npm run test:contracts`, prettier on changed files. For a restructure of
`tools/registry.ts`, dump `toolPalette()` for several key/pairing combinations before and
after and compare byte for byte. For anything touching startup, boot `npm run dev` and
`vite preview` in Chromium (Playwright) and check the `.wasm` loads and the app renders.

### Findings kept for parity (not fixed)

- `tools/location.ts`: the Overpass name filter strips `"` but not `\`; `stripGeoQuestion`
  leaves "to Goa" in "how long does it take to get to Goa".
- `schedule/store.ts` `getTodaySchedule`: the `"~"` meant to sort untimed items last sorts
  them first under ICU; `applyRoutineChanges` keeps a string `ts` as `updatedAt`.
- `remote/pc/`: the task-id extraction is duplicated in `session.ts`, `outbox.ts`, `tasks.ts`.
- Names that resolve to private addresses still pass `read_webpage` (SECURITY.md L1).
- `attachments.ts` `fileNote`: a file whose text contains `FILE>>>` closes the data block
  early (the note still says the whole file is untrusted); `artifacts.ts` `runnablePage`:
  `<head[^>]*>` also matches `<header>`, so the error bar can land inside a page's header.
- `artifacts.ts` `fileName`: a title cut at 60 UTF-16 units through a surrogate pair now ends
  in U+FFFD where the TypeScript left half a character (the only parity difference found).

### Working notes for a coordinator using parallel workers

Workers in `isolation: "worktree"` start from `main`, not the working branch: have each run
`git merge --ff-only main` (or the current working branch) first. Give each worker a
domain file of its own so two never edit the same Rust file. `graphify` (CLAUDE.md rule 12)
was not installed in the container; run `graphify update .` locally after pulling.

## Releasing

The app checks for updates at launch and roughly every six hours in the background. When there's one, a popup shows the feature count, highlights and fixes. Users can download right in the app, snooze until tomorrow, skip a version, or check manually under **Settings → System → Updates**. Wi-Fi auto-download is optional. Before Android asks anyone to confirm the install, the APK gets checked against its release checksum and the installed app's package/signing identity.

For each release:

1. Bump the version in `jarvis-studio-gui/package.json`, its lockfile, `src-tauri/tauri.conf.json` and the app's Cargo package/lockfile. Set `bundle.android.versionCode` explicitly to something higher than every published build, RCs and betas included.
2. Add `docs/releases/v<version>.json` with `versionName`, `title`, `features` and `fixes`. Each highlight needs a stable `id`, a short `title` and an optional `description`. Add matching Markdown notes too.
3. Tag and push the matching version. `.github/workflows/release.yml` runs the checks, builds the signed arm64 APK, inspects its package/version/ABI, verifies the signature and generates `android-update.json` with the real APK size and SHA-256. Before publishing, it checks that the Android build code beats every published legacy and manifest-based release, uploads all assets to a draft, then publishes the whole release.

Don't create or edit a release by hand: the tag must be exactly `v<version>` (`v3.0.0-rc.1`, not `RC1`), and without `android-update.json` the app can only link to the page. Hyphenated versions publish as prereleases, which only the beta channel is offered; a plain version reaches everyone, so install the build on a phone and check it before you tag it. The [foundation gate](docs/acceptance/FOUNDATION.md) isn't part of a release: it decides when the ecosystem features behind the Foundation preview can ship to everyone.

The release has to use the **same signing key as the installed app**, passed in through the repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS` and `ANDROID_KEYSTORE_PASSWORD`. The updater rejects signing mismatches, and uninstalling is not an update strategy. "Run workflow" does a dry run and uploads artifacts without publishing anything.

The first updater-enabled release has to be installed through the existing release link. After that, people can update in the app. Background timing depends on Android's scheduling, and if notification permission is denied, the popup will be waiting next time JARVIS opens.

How the updater works is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Keys and security

JARVIS needs at least one free key, either [Google AI Studio](https://aistudio.google.com/) (Gemini) or [Groq](https://console.groq.com/), entered in the app's Settings. OpenRouter, NVIDIA and Mistral keys are optional extra fallbacks, and a Vertex AI service-account JSON works too. You can also add a [Tavily](https://tavily.com/) or [Keenable](https://docs.keenable.ai) key to back up web search when Gemini can't answer. Keys live on the phone, encrypted with an Android Keystore key, only go to the provider they belong to, and there are none in this repo.

Giving an assistant control of your phone is a real trust decision, and we don't take it lightly. [docs/SECURITY.md](docs/SECURITY.md) covers what the app does to limit the risk and what's still open. If you find a vulnerability, please report it privately through GitHub's *Report a vulnerability* (Security tab) instead of a public issue.

---

## Layout

```
aura-android/
├── README.md                    ← you are here
├── CLAUDE.md                    ← instructions for AI coding assistants
├── docs/
│   ├── ARCHITECTURE.md          ← how the app is put together
│   ├── STATUS.md                ← what works, what's open, how it was verified
│   ├── TESTS-NEEDED.md          ← checks waiting for a real device
│   ├── SECURITY.md              ← security status and open findings
│   ├── GESTURE-CONTROLS.md      ← gesture setup, defaults and limits
│   ├── USER_SKILLS.md           ← importing your own task instructions
│   ├── AGENT_WORKFLOWS.md       ← workflow checkpoint contracts
│   ├── ECOSYSTEM-PLAN.md        ← the gated roadmap
│   ├── acceptance/              ← release-gate procedure and evidence
│   └── releases/                ← notes for the current version (the release workflow reads them)
├── jarvis-studio-gui/           ← the app
│   ├── src/                     ← React HUD
│   │   ├── brain/               ← the TypeScript brain (see src/brain/README.md)
│   │   ├── components/, hud/, hooks/
│   ├── core/                    ← Rust core: the brain's pure decisions, built to WebAssembly
│   └── src-tauri/               ← Rust shell
│       └── tauri-plugin-phone/  ← the Kotlin↔Rust↔JS Android plugin
```

The TypeScript brain was ported over from the Windows app's Python backend. The original lives in the desktop repo, not this one.
