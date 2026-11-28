# JARVIS — Security

Scope: the Android app and its Tauri plugin, plus the paired Windows backend (the sibling
`aura` repository), because the phone forwards whole tasks to it.

Re-checked 2026-11-28 against app source 2.5.6-rc.3 and backend source dated 2026-11-04. This
was a source review: nothing was run, built or tried on a device, and the backend source may
differ from an installed Windows build. It is not a certification or a complete audit.
Finding IDs C1–L2 come from the 2026-07-17 audit; N IDs were added later.

Paths below are relative to `jarvis-studio-gui/`. "Plugin" means
`src-tauri/tauri-plugin-phone/android/src/main/java/`.

## Current status

- PC pairing uses device keys, not a shared bearer token. The original audit's Critical
  findings are closed.
- Provider secrets are encrypted under an Android Keystore key. Release builds are not
  debuggable and have backups off.
- The main remaining weaknesses: approvals and risk checks that trust the WebView or match
  English words, untrusted text that can reach a turn with the full tool set, and releases
  signed with the Android debug certificate.
- No open finding is rated Critical or High. That is a judgement from reading code, not a
  test result.

## Open findings

### N1 — Releases are signed with the Android debug certificate (Medium)

The v2.5.0 release was recorded (2026-10-29) as signed with `CN=Android Debug`, and the
2.5.6 release candidates as keeping that certificate. The APK was not re-inspected in this
review. The signing key is what Android and the in-app updater trust for updates, and a debug
key was never provisioned or protected as a production identity.
`src-tauri/gen/android/app/build.gradle.kts` also falls back to the debug keystore when
`keystore.properties` is absent. Moving to a production key needs a signing migration plan;
do not simply replace the key, or installed copies stop accepting updates.

### M1 — Prompt injection into phone, chat and PC actions (Medium)

The operator and the chat model read content others control: screen text, screenshots, web
pages, search results, notifications, messages, files and the clipboard. The system prompt
marks it as data, notification text is labelled and codes redacted, sends and calls need
approval, and the operator applies R0–R3 rules (`OperatorCore.kt`). None of that stops a
model from being steered into a low-risk action. There is no allow-list of drivable apps.

### N2 — WhatsApp commands stay in chat history as user messages (Medium)

A WhatsApp turn runs with a limited tool set, but its text is saved to the ordinary chat
history with the `user` role (`useChatActivity.js` `begin`). The sender label is
display-only. A later normal turn sends the recent history to the model with the full tool
set, so a listed contact's words can read as the owner's own. Fix direction: keep scoped
turns out of history, or mark them as untrusted in what the model receives.

### N3 — Any app can put shared text into a full turn (Medium)

`MainActivity` accepts `text/plain` shares. When the text holds a YouTube or Netflix link
and a TV is set up, the whole text (up to 2,000 characters, not just the link) is sent as a
user request with no tool restriction (`ShareInbox.kt`, `useBrain.js`). The message is
visible in chat, and sends and calls still need approval. Fix direction: pass only the parsed
link, and run the turn limited to `tv_control`.

### N4 — Approval is enforced in JavaScript; the bridge trusts the WebView (Medium)

- `operator_start` takes `consent` as a flag from JS. Native re-derives the risk but
  trusts the flag.
- Approval for messages and calls (`runComm` in `brain/tools/dispatch.ts`) is also a JS
  dialog.
- Single-action commands (`tap`, `tap_xy`, `set_text`, ...) and `tv_shell`, which takes
  any shell string, remain callable from the WebView.

A compromised WebView could therefore act without a prompt and read stored secrets through the
plugin. The phone has no OS-level confirmation for R2. Fix direction: native confirmation for
R2 and fewer exposed commands.

### N5 — Risk tiers are English keyword matches (Medium)

`classifyAction` / `classifyGoalRisk` (`OperatorCore.kt`) match English words in the
goal, labels and resource ids. An icon-only or non-English "Send" or "Pay" control can be
rated R1.

### M2 — Anyone in earshot can command JARVIS (Medium)

The wake word has no speaker verification. The transcript check confirms that "Hey Jarvis"
was said, not who said it. Actions that need an on-screen approval still need it.

### M3 — QR text goes to a third party (Low)

`makeQrCode` (`brain/tools/http.ts`) puts the text in an `api.qrserver.com` URL.

### L1 — Broad network permissions in the WebView (Low)

- The CSP (`src-tauri/tauri.conf.json`) has `script-src 'unsafe-eval'` and `connect-src`
  `ws:`/`wss:` to any host. Arbitrary-host PC pairing relies on the latter.
- `capabilities/phone-research.json` lets the native HTTP plugin fetch any `http` or
  `https` URL on Android.
- `readWebPage` rejects private hosts by the host text only: it does not check what a name
  resolves to, and does not treat `100.64.0.0/10` (Tailscale) as private.
- Capability files include a `"*"` window entry.

No `dangerouslySetInnerHTML` chain was identified in the 2026-07 audit; that was not
repeated here.

### L2 — A broad folder grant widens what injected text can reach (Low)

File access is limited to the folder tree the user grants (SAF). Granting a storage root
exposes everything under it to the model.

### N6 — Task text and contact names in logcat (Low)

`NativeOperator.kt` logs step lines and the final summary; `WhatsAppInbox.kt` logs the
sender's name. Other apps cannot read these without `READ_LOGS`; adb can.

### H3 — Desktop backend listens on all interfaces (Low, desktop)

Once remote identity initialises, `main.py` binds `0.0.0.0`. The transport gate now
accepts remote peers only over WSS or verified Tailscale (plain LAN needs an explicit
development override) and then requires a signed device handshake
(`server/websocket_server.py`), so the rating dropped from High. Separately, a loopback
connection with an allowed `Origin` header is accepted without the per-session token
(deliberate, per the code comment).

### N7 — Direct PC control rests on the paired phone (Low)

The PC passkey covers submitted tasks, not live control. Arming mouse and keyboard needs a
paired, signed device with a live screen session; the fingerprint prompt is enforced only by
the phone app, and the PC does not prompt.

## Accepted risks

Deliberate decisions, kept here so they are not mistaken for oversights.

- **Coordinate taps without approval.** `tap_point`, `tap_xy` and `drag` run in a
  low-risk task when the model names the target and neither the name nor any element under the
  point looks risky. In an app that hides its controls from accessibility, a mis-tap can land
  on a control JARVIS cannot read.
- **Lookups may pass through sensitive areas.** A goal that only reads may open security or
  permission pages. A wrong toggle there would be caught by the completion checker only after
  the fact.
- **PC and WhatsApp requests run without a phone prompt**, limited to the tool lists
  `FROM_PC_TOOLS` / `FROM_WHATSAPP_TOOLS` (`brain/tools/registry.ts`). See below for
  what a listed contact can still do.
- **Operator credentials in native memory.** For one phone task, model route URLs and auth
  headers cross the bridge in `operator_start`. They are not journaled or logged.
- **Release builds allow cleartext traffic**, because pairing uses `ws://` inside a
  Tailscale tunnel with a signed handshake.
- **TV control uses network ADB** (see below).

## Closed findings

| ID / topic | Was | Now |
|---|---|---|
| C1 | A remote client could approve its own PC permission prompt | Closed: remote messages are default-deny and `permission_response` is not allowed. A paired phone answers only task-bound `approval.response` challenges |
| C2 | PC token in cleartext in URLs, files and phone storage | Closed: Keystore device key, host identity pinned from an expiring QR plus a PIN; the legacy remote bearer needs a development env var |
| C3 | Remote clients could reach config and other local handlers | Closed: `set_remote_allowed` allow-list |
| H1 | Debuggable APK and backups exposed app data | Closed for release builds (`allowBackup="false"`, not debuggable). Debug builds stay debuggable; do not distribute them |
| H2 | Secrets in WebView `localStorage` | Closed: `SecureSecretStore.kt` (Keystore AES-GCM); legacy plaintext is migrated and deleted |
| M4 | No connection rate limit on the PC | Closed: per-peer and aggregate limits |
| PC task consent | `pc_task` had no up-front gate | Closed: fresh passkey (checked by the PC) and a phone biometric prompt (screen lock as fallback); refused when biometrics are unavailable |
| Task history | Goals and results in WebView storage | Closed: native Room database (`AutonomyTaskStore.kt`) |
| Journal filter | Credential filter never matched | Closed (2026-09-25) |
| URL schemes | `open_url` opened any scheme | Closed: `http`/`https` only |
| Keys in URLs | Gemini keys in query strings | Closed: `x-goog-api-key` header |
| Android project | Security settings lived in an untracked folder | Closed: `src-tauri/gen/android` is committed |
| Leaked token | A Spotify token in old private history | Rotated by the owner 2026-09-25; the reference folder is untracked |
| Replayed input | Unleased or replayed remote input | Closed: lease and sequence checks (`hooks/controlLease.js`, backend) |
| Task spoofing | Ambient events could complete a remote task | Closed: correlated task protocol v2 |
| STOP honesty | Remote STOP could report success unsent | Closed: `sendConfirmed` |
| Stuck gesture | A lost gesture callback blocked STOP | Closed: watchdog |
| Approval slot | One slot for all PC approvals | Closed: keyed by task |
| Own overlay | The operator could press JARVIS's own STOP | Closed: own windows are filtered from snapshots |
| Boot receiver | Exported `AutonomyBootReceiver` | Closed: acts only on boot and package-replaced actions |

[STATUS.md](STATUS.md) records an approved biometric prompt followed by PC input and a PC task
(2026-10-23); it does not record that a fingerprint specifically was used.

## Newer surfaces

### TV control (network ADB)

- Enabling USB debugging makes the TV listen on port 5555. A key the TV has accepted gets a
  shell on it; the on-TV "Allow USB debugging?" prompt is the gate for new keys.
- The phone's key pair is in `noBackupFilesDir` (`TvAdb.kt`), not Keystore-wrapped.
- Brain commands are built from typed `tv_control` actions, and free text is quoted
  (`shellQuote`, `brain/remote/tv.ts`). The `tv_shell` command itself is not restricted
  (N4).
- Reach is the home LAN, or the user's tailnet if they put Tailscale on the TV.
- To undo: turn off USB debugging on the TV and revoke its debugging authorisations.

### WhatsApp commands and requests from the PC

- WhatsApp is off until turned on. A command must come from a one-to-one chat whose displayed
  title matches a listed name or number, and start with "Jarvis" (`WhatsAppInbox.kt`). A
  listed name is trusted only as far as the title WhatsApp shows.
- These turns get no memory facts or earlier history, and cannot message, call, read
  notifications or files, or drive apps.
- A listed contact can still set alarms, timers and reminders, change device switches (including
  locking the screen), volume and media, add, change or clear agenda items (additions and
  removals are mirrored to the calendar when sync is on), and ask for news, web searches,
  weather, places and directions, whose answers can reveal roughly where the phone is.
  List only people you trust with that.
- PC requests arrive over the signed link and can be turned off in Settings.
- Over the same link, `memory.sync` merges facts and routines with the PC, so the paired PC
  is trusted with what later reaches the model.

### Notifications, messages and calls

- Contacts, SMS and phone permissions are requested on first use. Notification access is a
  setting the user turns on.
- The contact is resolved natively, and the approved number is the one used. WhatsApp
  send, and the call path that presses a button, refuse while the phone is locked.
- Notifications are read on request. 4–8 digit codes are redacted from the text when it
  mentions a code, sign-in or similar; titles and other code formats are not covered.
- A plain "read my notifications" request is answered without a model call. The reply, bodies
  included, is saved to chat history, so later turns can send it to the model. Other phrasings
  go through the model.
- Timer cancellation uses only the Clock app's own cancel action on a single matching timer
  notification (`TimerControl.kt`).

### In-app updater

- Reads releases of the project's GitHub repository over HTTPS (`AppUpdates.kt`,
  `UpdateManifest.kt`). Metadata redirects and asset URLs are restricted to GitHub.
- Before installing it checks size, SHA-256, package id, a higher version code, minimum SDK
  and the same signer as the installed app. Android asks the user to confirm.
- The checksum comes from the same release as the APK, so authenticity rests on the signing
  key (N1).
- Automatic checks are on by default (about every 6 hours); automatic download is off.

### Gesture camera

- Opt-in, not exported. It starts only while unlocked, shows a preview overlay with Stop and
  a notification, and stops on screen off, app removal or after five minutes
  (`GestureCameraService.kt`).
- Frames are analysed on the phone with a bundled model; the service has no network code. An
  image is saved only for an explicit photo action.
- A gesture cannot approve an action. It can run a routine the user mapped to it, which keeps
  the usual approval checks. Gestures that control the PC still need the signed,
  biometric-gated control lease. See [GESTURE-CONTROLS.md](GESTURE-CONTROLS.md).

### Research web fetching

`readWebPage` accepts public `http`/`https` addresses without embedded credentials,
re-checks each of up to five redirects, sends no cookies, and passes at most 6,000 characters
to the model, labelled as the page's words. Its limits are in L1; page content is covered by
M1.

### Accessibility and diagnostics

- The accessibility service can read the screen, including views apps mark "not important",
  take screenshots and perform gestures. The user enables it in Android Settings.
- Diagnostic export builds a closed set of versions, counts, timings and categories,
  validated natively (`EcosystemHealth.kt`), and leaves the phone only through the share
  sheet.

## What leaves the phone

| Data | Goes to |
|---|---|
| Chat messages and tool results; screen text and screenshots during phone tasks | The configured model providers (Gemini or Vertex, Groq, and optionally OpenRouter, Mistral, NVIDIA). Their terms apply |
| Audio after a wake (up to 3 s before it plus the command), whether or not the wake proves false; push-to-talk audio | Groq Whisper, with Vertex Chirp as fallback |
| Search queries | Gemini grounding; Tavily as fallback when a key is set |
| Location and place queries | Weather, geocoding, routing and IP-location services listed in `capabilities/default.json` |
| News and TV title lookups; pages being researched | Google News, Netflix, YouTube; the sites read |
| QR text | `api.qrserver.com` |
| Update checks (IP address and user agent) | GitHub |
| Answers to PC requests; facts and routines | The paired PC |
| Answers to WhatsApp commands | The listed contact, through WhatsApp |

A provider with no key configured receives nothing.
