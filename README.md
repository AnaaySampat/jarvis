
# JARVIS for Android

**Control your phone. Work on your PC. Boss your TV around.**

JARVIS is a voice assistant for Android that can open your apps, handle stuff on your paired Windows PC, dig up answers with sources, build you pages and documents, and actually remember things about you. Say **"Hey Jarvis"**, type something, or pull it up over whatever app you're in. Your call.

**New in 3.1:** say several things in one go, everyday wording runs instantly, JARVIS learns how you phrase things, and you (or JARVIS) can edit the pages and documents it makes. Plus everything from 3.0: faster answers, a redesigned home and chat, JARVIS over any app, pages/documents/code you can keep, PDF and text-file attachments, a STOP that cancels the request in flight, and much better contact matching.

There's an ecosystem foundation preview that adds Health and private diagnostics. It's off until you flip it on in Settings ▸ Advanced ▸ Foundation preview. Nothing about your current setup changes, and the [later ecosystem milestones](docs/ECOSYSTEM-PLAN.md) are still waiting on the recorded [live acceptance gate](docs/acceptance/FOUNDATION.md).

**[Download for Android](https://github.com/AnaaySampat/jarvis/releases/latest)**
· [Website](https://anaaysampat.github.io/jarvis/)
· [Get started](#get-started)
· [What's new in 3.2](https://github.com/AnaaySampat/jarvis/releases/tag/v3.2.0)
· [Windows companion](https://github.com/AnaaySampat/jarvis-windows)

<p align="center"><img src="screenshot-home.png" width="340" alt="JARVIS for Android - home screen" /></p>

## The good stuff

### Talk to your phone, and it just does things

Tell JARVIS to open an app, play a song, snap a photo or change a setting. It looks at your screen, works through the task one step at a time, and double-checks that it actually worked. It runs natively on Android, so it keeps going even when another app is in front. And if it starts doing something weird, there's a floating **STOP** button you can smash from anywhere. STOP cancels the request in flight, phone tasks included, and a stopped answer isn't read out.

The everyday stuff (flashlight, volume, brightness, timers, opening an app) skips all that and runs instantly, even before you've added an AI key. Say several in one go ("torch on and set an alarm for 7") and it runs each step and tells you how each went. Say something your own way twice and it learns it, so next time it skips the AI (**Memory ▸ What I've learned**). Messages and calls find the right contact even with a nickname like "Mom", accents or emoji, the words in a different order or a typo or two, and JARVIS asks "Did you mean …?" when it isn't sure. You always get a confirmation on screen before anything goes out, so no accidental "I love you" to your boss. **"Hey Jarvis"** listens on-device through a foreground service, even when the app's in the background. Tap-to-talk sends as soon as you stop speaking, and spoken replies and conversation mode are in there too.

### A home that gets out of the way

The phone home shows one thing at a time. When nothing is going on, that is the orb with a greeting, the weather and what comes next; the ring round it is your next twelve hours. Tap the orb to talk, or type in the bar at the bottom. While JARVIS works in another app you see its steps, and the answer shows right there in big type. The **+** menu attaches a photo or file, turns on web search for your next request, or runs a routine. If something needs you (say, app control is off, or a message is waiting for your OK), one card over the bar says so.

Sitting on that bar is **Blip**, a tiny drone that keeps you company. Every phone gets its own (colour, antenna, personality, sometimes a hat, and once in a while a rare shiny one). It listens, thinks and works along with JARVIS, looks pleased only when something actually worked, and dozes off if you leave it alone. It also doubles as a status light: a little badge when something needs you, an amber antenna while the microphone is on and a green dot while the camera is. Tap it to hear what's going on, with a button to fix anything that needs it; hold to pet it. During a phone task it floats beside the STOP button, so you can see how the task is going (it holds its fins over its eyes while a password field is on screen, a sign that JARVIS won't type in it). Don't want it? **☰ ▸ Settings ▸ Look**.

### Watch it work in chat

Replies come as cards with a thinking indicator while JARVIS works. Code blocks get **Copy** (HTML also gets **Preview**), tables and inline code render properly, math is drawn as real notation and spoken as words, and a button takes you back to the latest message. Tool calls show up live inside each reply. Tap a row to peek at its safe inputs, outcome and timing. Longer phone/PC tasks stack their progress underneath, with links to Tasks and STOP. Activity sticks around with your saved chats, and if something gets interrupted, it comes back marked as unconfirmed so you can check on it.

### Pages, documents and code

Ask JARVIS to **make** something and it shows up as a card in chat: a web page that runs ("make me a tip calculator", "a snake game"), a document (notes, essays, letters) you can **Save as PDF**, or code with **Copy**. Tap **Edit** to change the text yourself, or ask JARVIS to change one line and it edits just that bit. Bigger changes rewrite the same one, keeping earlier versions you can step back through and restore. **☰ ▸ Chats ▸ Things I made for you** lists everything it's made, and **Share** sends one as a file. Pages run in a locked-down viewer that can't reach JARVIS, your files or your keys.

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

Handoffs between agents and whatever they find show up right in the conversation. You can also attach a **photo, screenshot, PDF or text file** and ask JARVIS about it.

### Hand gestures (preview)

Open **☰ ▸ Settings ▸ Hands-free** to have something read to you, follow steps or use hand gestures. **What each pose does** shows every pose, lets you give it something else to do, and lets you try it without anything actually happening. **Teach me a pose** has you pick the action first, shows a countdown with progress, then lets you try it safely.

You can control music/TV, PC slides, push-to-talk, instructions and timers, reading/bookmarks, saved routines, mic mute, countdown photos, HUD pinch/drag and your own calibrated poses. Remap whatever you want and tweak the hold/release timing. Recognition stays on-device, there's always a visible Stop button, and sessions cap out at five minutes. Check [gesture controls](docs/GESTURE-CONTROLS.md) for setup, defaults and limitations.

### Your Windows PC, from your couch

Scan a QR code to pair, then **throw whole tasks at your PC**, watch its screen live and control it by touch. Works on the same Wi-Fi or from anywhere through Tailscale. Turn on Wake-on-LAN and you can wake the paired PC from your home network too.

It goes the other way as well. Say **"Set an alarm on my phone"** at your PC (or send it through the PC's WhatsApp integration) and it reaches your phone and reports back. Alarms, timers, reminders, device switches, volume and music all work. Switch it on under **Devices ▸ Your PC**.

### TV control, by voice and by sight

Tell JARVIS to play a Netflix episode, search YouTube, pause, change the volume or open an app on your Android TV. Ask **"What's on my TV?"** and it'll look at the screen. For visual stuff, it can click through menus and check each step as it goes. Heads up: protected screens like Netflix block screenshots, so those are a no-go.

Share a **YouTube or Netflix link** to JARVIS from Android's Share menu and it plays on your TV. Supported TVs can wake up too if Remote Start is on. TV control uses the TV's network debugging connection, so there's nothing to install on the TV itself.

### Your class timetable

Share the PDF your coaching or school sends each week to JARVIS (or add it in **☰ ▸ Today ▸ Timetable**). It reads the PDF on your phone and shows you the week. Once you say yes, the lectures and tests go into your days. In the evening it asks how each topic went, and it offers time to go over the shaky ones before the next test. It knows sheets with one row per day and a column for each lecture.

### Memory and routines that follow you around

**Tell one device and both know.** Saved facts and routines sync between your phone and paired PC when they're connected. Forget something on one and it's gone from the other. There's an optional nightly memory digest that skims your own messages and keeps up to five new facts. On the phone it runs overnight while charging, so it doesn't need JARVIS open. Review or delete them in Memory, or turn the digest off.

**Tell it about yourself.** Under **Memory**, write what JARVIS should always know about you, and pick or write its personality: Classic, Friendly, Brief or Coach.

Got stuff you ask for all the time? Make it a named routine like **"movie night"** or **"bedtime"**. Run it by voice or from the home screen's **+** menu, and edit the steps and schedules right in the app. Timed routines can ping you even when JARVIS is closed, and you just tap the notification to run them. Turn on **The weather and your day too** for a timed routine and its notification also shows the weather and what's left on today's calendar, written by your model with JARVIS closed (it only reads; your keys stay in the phone's Keystore). A synced timed routine keeps running on the device where it started.

**"When I get home, turn on the TV and play lofi."** Arrival routines spot your home Wi-Fi and send you a tap-to-run notification. No location permission needed.

**"Next time I get home, remind me to take the prescription."** Standing reminders wait for something to happen instead of a time: getting home, a message from someone ("when Mum messages, remind me to ask about Sunday"), a routine running, or you bringing a topic up. They fire at most a few times, then retire.

**Something not working?** **Settings ▸ Check my setup** checks keys, permissions, battery limits, your PC and your channels in one go, and every problem comes with a button that fixes it.

### Cyan Iron Man HUD, or a clean Modern look

**☰ ▸ Settings ▸ Look** switches between the clean look with the orb and full **Iron Man** with the animated reactor and helmet, HUD fonts and ring gauges. Pick a colour off the ring around the orb, the lettering, and a background (your own pic works too). Save your own looks or import someone else's. Or just say "Switch to Iron Man mode".

Settings, memory and recent chats are all searchable, so nothing's hard to find.

### Pick your AI (with backups if one flakes out)

Use **Gemini, Groq or Vertex AI**, and toss in optional OpenRouter, NVIDIA and Mistral keys if you want. Pick a provider and model yourself, or let **Auto** route requests across whatever models your keys can reach. Smart routing looks at how hard the task is and how the models rank, and if a model is overloaded or out of quota, the next one starts straight away.

Answers are quick: everyday requests think only as much as they need, and the connection to the model opens while you're still talking or typing. Web search can fall back to [Tavily](https://tavily.com/) and [Keenable](https://docs.keenable.ai) if you add their keys (Keenable logs searches under its default data policy).

The whole assistant lives inside the Android app and uses the cloud AI providers you choose. **No PC and no self-hosted server needed** for the phone assistant or research.

## Try saying

| Say or type | What happens |
|---|---|
| "Hey Jarvis, open Spotify and play lofi." | Opens the app and runs it on your phone. |
| "@research compare three note-taking apps and cite your sources." | Researches and compares options right on your phone. |
| "Message Mom on WhatsApp: on my way." | Writes the message and waits for your thumbs-up. |
| "Play Stranger Things season 1 episode 1 on the TV." | Finds the episode and plays it on your TV. |
| "Make me a tip calculator." | Builds a working page you can run, change and keep. |
| "Remember that I prefer short answers." | Saves it and shares it with your paired PC. |
| "When I get home, turn on the TV and play lofi." | Sets up an arrival routine you run from its notification. |
| "Switch to Iron Man mode." | Changes up the home-screen look. |

Also in the box: weather, news, web search, places and directions, reminders, alarms, timers, calendar, notification reading and replies, QR codes, image generation and clipboard tools. Plain weather and notification reads take a direct tool path, and verification codes get redacted from notification text.

## Get started

**Android 7.0+ · 64-bit ARM · Current release: v3.2.0**

1. **[Grab the latest APK](https://github.com/AnaaySampat/jarvis/releases/latest)** and install it on your phone.
2. **Poke around without an AI key**, or **hook up a provider** during setup. Get a key from [Google AI Studio](https://aistudio.google.com/) or [Groq](https://console.groq.com/), or use a Vertex AI service-account JSON file for Google Cloud.
3. **Turn on what you want.** App control needs Android Accessibility access. Contacts, notification access and other permissions get requested when they're needed.
4. **Make it one gesture away (optional).** **Settings ▸ Voice ▸ Make me this phone's assistant**, then pick JARVIS as the digital assistant app. Your assistant gesture now pops JARVIS up as a card over whatever app you're in, already listening, in place of your current assistant. It answers, does the thing, and gets out of the way.
5. **Start with the orb or the bar at the bottom.** If you feel like it, open **☰ ▸ Devices** to pair the [Windows app](https://github.com/AnaaySampat/jarvis-windows) or set up your TV.

Not sure how something works? **☰ ▸ Settings ▸ Help** explains every feature, with requests you can try straight from the page. First launch goes straight to setup. Looking for something? **☰ ▸ Find anything** searches every page and setting. **Settings ▸ Look** has the colours and what the home shows, and **More things to say** on the home has example requests if you're stuck.

Your keys are encrypted on the phone with Android Keystore and only go to their own provider. Check [security and permissions](docs/SECURITY.md) to see how phone and PC control are protected.

<details>
<summary><strong>Compatibility, experimental features and test coverage</strong></summary>

- **PC features** need the paired Windows app. Keep it updated so shared memory and requests between devices keep working. Incoming requests need JARVIS open or recently used on the phone. Wake-on-LAN needs to be enabled on the PC and both devices on the same home network.
- **TV setup** needs network/USB debugging turned on and an address JARVIS can reach. Remote Start is what lets supported TVs wake up. If you've got separate router networks, you might need Access Point mode or a Tailscale address.
- **"Send this to the TV"** hands off supported YouTube or Netflix playback from your phone, and it needs notification access. YouTube uses the detected playback position, and Netflix uses its saved resume point. The phone-to-TV handoff still needs an end-to-end device test.
- **Phone-side WhatsApp commands** are experimental and still need an end-to-end device test. Listed contacts can send "Jarvis, …" requests, answered through WhatsApp's notification reply action, even when the PC is offline. Set it up in **Devices ▸ WhatsApp**. "Message yourself" doesn't create the notifications this relies on, so if you want to use your own number, JARVIS needs a separate number. Android's background limits may mean you have to tap a notification to keep things going.
- **Telegram** is experimental and hasn't been tested on a device yet. Make your own bot with @BotFather, paste its token in **Devices ▸ Telegram**, then message the bot from your account and allow yourself there. It can do what WhatsApp commands can, never more. Like WhatsApp, it answers while Android lets JARVIS run; otherwise a tap-to-run notification appears.
- **Standing reminders, Check my setup, About you and the overnight digest** are new and haven't been run on a device yet.
- **Android permissions** can limit direct controls. Wi-Fi, Bluetooth, mobile data and airplane mode fall back to the step-by-step operator when direct switching is blocked. On Android 15+, JARVIS can only directly end the Do Not Disturb rule it started itself. For sideloaded notification access, you may need to go to **App info → ⋮ → Allow restricted settings** first.
- **Research** reads public page text, so JavaScript-only, login-protected or challenged pages might need another source. Places lookup can fail when public map services time out.
- **Test coverage** differs per feature. What's been checked on a real device and what's only unit-tested is in the status doc below.

See [feature status and known gaps](docs/STATUS.md).

</details>

---

## Build and run

The Android app runs on a Tauri 2 / Rust shell, a React interface, a TypeScript brain whose decisions run in a Rust core (compiled to WebAssembly), and a Kotlin plugin. Architecture and contributor notes live in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [CLAUDE.md](CLAUDE.md). Moving more of the brain into Rust? The porting rules, pre-merge checks and open points are in [the brain README](jarvis-studio-gui/src/brain/README.md) under "What runs in Rust".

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

## Releasing

The app checks for updates at launch and roughly every six hours in the background. When there's one, a popup shows the feature count, highlights and fixes. Users can download right in the app, snooze until tomorrow, skip a version, or check manually under **Settings ▸ Advanced ▸ Look for an update**. Wi-Fi auto-download is optional. Before Android asks anyone to confirm the install, the APK gets checked against its release checksum and the installed app's package/signing identity.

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
│   ├── MASTERPLAN.md            ← the ranked plan for the next few months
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
