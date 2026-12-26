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
- The main remaining weaknesses: approvals that trust the WebView (N4), risk tiers that rest
  on the models' own declarations wherever the English word checks can't read (N5), and
  untrusted text that can still reach a turn with the full tool set (M1).
- The phone operator's consent gate fails closed since 2026-12-11: a task's risk is the
  higher of the model's typed `consequence` and the word check, a missing one asks first, and
  on a phone in another language every task but a lookup asks first (N5). Not yet run on a
  phone.
- Pages JARVIS writes (artifacts) run only in a separate WebView with no bridge to the app
  (*Newer surfaces ▸ Artifacts*). Checked on the emulator, not yet on a phone. HTML code
  blocks in a chat reply are previewed the same way, never in the app's WebView.
- TeX math in replies is the one place the chat sets markup from model text: KaTeX's own
  output, with `trust` off (*Newer surfaces ▸ Math in replies*).
- On a phone with no SIM, a WhatsApp message to a contact saved without a country code can
  go to a number in the wrong country (N8).
- Messages to people saved only in WhatsApp (2026-12-12, not yet run on a phone): names and
  numbers learned from WhatsApp notifications stay in app-private prefs (no backup), and only
  names the user saved are learned, never a stranger's "~ name". Someone found only through
  WhatsApp's search has no number to show, so the approval card says "as saved in WhatsApp,
  no number", and the send opens only the single chat whose title is exactly that name.
- Two new ways in, both off until turned on and not yet checked on a phone: the user's own
  Telegram bot (*Newer surfaces ▸ Telegram*) and the overnight memory digest, which keeps
  the user's recent words on the phone, encrypted, for one night (*Newer surfaces ▸
  Overnight memory digest*).
- A PDF shared to JARVIS (2026-12-24, unreleased, not yet run on a phone) comes from any app. Only another
  app's `content://` is opened, never one of JARVIS's own providers, and at most 10 MB of a file that
  carries the PDF mark is copied to the cache, handed over once and deleted. pdf.js parses it in a worker
  with no script support, and nothing is drawn or sent. Words from the sheet are cut to 120 characters
  each, shown to the user before they are kept, and reach the model only as the timetable's topics (M1
  applies as it does to any agenda item). The evening question hides its topic on a locked screen, and
  topics are never logged.
- What JARVIS notices (2026-12-26, unreleased) keeps eight days of the timetable, the agenda and how topics went in
  app-private preferences (no backup), so it can speak with JARVIS closed. No model is asked and nothing is sent. It
  changes nothing by itself: an alarm is a press that opens Clock's own request, a revision hour is written by the app
  after the press, checked again. Its receiver isn't exported, and the one extra MainActivity takes for it can only mark
  a notice that is showing as opened. The lock screen says
  "JARVIS noticed something" if Android is set to hide sensitive notifications there; if Android shows them, it shows
  the whole notice, as it does the evening question. The log has no titles.
- MCP servers on the phone (2026-12-17; run on a phone the same day) are the user's own, each off
  until turned on. The native HTTP scope now allows any port (`http://*:*/*`), since a pattern
  without one matched only the default port and refused every server on a port; hosts were
  already unrestricted there (L1). An address must be https, or http only to the phone's own network
  (private IPv4, 100.64/10, localhost, Tailscale IPv6); no userinfo; redirects aren't
  followed and the bearer token, kept in Keystore and never logged or shown back, goes only
  to that address. A tool runs unasked only when the server marks it read-only and no effect
  word is in its name or description; anything else asks on the card and the F4
  notification. Results are text only, capped and fenced as untrusted data (M1 still
  applies: the turn that reads them has the full tool set, but every send still asks). Not
  offered to PC, WhatsApp or Telegram requests.
- Background model calls (F1, 2026-12-13, not yet run on a phone) send no key over the
  bridge and write none anywhere new. The app syncs a keyless plan (`model_plan_sync`): each
  route's URL and headers with `{key}` in one auth header, the Keystore secret's name and a
  16-hex fingerprint of the key (SHA-256, nothing to recover a key from). `ModelPlan.kt`
  reads the key from `SecureSecretStore` (H2) at call time and puts it into that header,
  in memory, for that request. A row is dropped if its secret isn't a model provider's, its
  URL isn't https, the key would go anywhere but one `Authorization: Bearer` or
  `x-goog-api-key` header, or its host isn't that provider's own (a Gemini key only to
  Google's hosts, a Groq key only to api.groq.com, and so on). A changed or deleted key
  drops its row until the next sync. Logs carry route ids only. The plan itself (URLs,
  models, fingerprints) and a quota ledger (route ids and times) sit in app-private
  preferences. A routine's briefing sends today's calendar titles (labelled as data) and
  the weather to the chat model, and the place, rounded to about 1 km, to Open-Meteo; the
  place is kept only while a routine asks for a briefing, and the briefing is hidden on a
  locked screen. It only reads: no tool runs from it.
- Routines that run with JARVIS closed (F2, 2026-12-13, not yet run on a phone) are off
  until the routine's form turns them on, and run only a closed list of steps: Do Not
  Disturb, flashlight, ringer, auto-rotate, volume, and at most one call, last. Anything
  else in the words (the model, a message, an app, a timer) leaves the routine to a tap.
  The plan is built by the Rust core from the user's own routine text and read again by
  two strict readers (Kotlin, and the Rust core over JNI) that must agree; unknown keys,
  kinds, actions or a call before the end refuse the whole plan. Steps use the same
  Android calls a direct command does, but never open a settings screen: a missing grant
  stops the plan and says which. A call is never placed by the runner: it opens an F4
  decision (Send / Cancel, unlock first, two hours), and an emergency number is refused
  outright. Each run is one task in the task store, keyed by routine and day, so a second
  alarm, a reboot or a clock change can't run it twice; an interrupted run is never
  resumed. The journal keeps typed codes only (`plan.check`, `plan.step`, `plan.wait`),
  never words. The result notification is hidden on the lock screen. The JNI entry point
  (`core_jni.rs`) passes one JSON string each way into the same pure core the WebView uses;
  the core denies `unwrap`/`panic!`, and a panic would end the process (release builds
  abort) rather than reach Kotlin.
- "This" (2026-12-13, not yet run on a phone): opening the assistant sheet over an app reads
  that app's words (password fields skipped) and, while the sheet's "Reading: <app>" chip is
  on, sends them to the chat model with each request from the sheet, as a labelled untrusted
  note. They stay in memory until the sheet closes and aren't saved. This widens M1: someone
  else's message on screen now reaches a full-tool turn without the user pasting it. Sends and
  calls still need approval. The self-test and the typed-intent log only read; the log keeps
  the first 80 characters of each request on the phone until shared. The overnight self-test
  (2026-12-16, off by default, not yet run on a phone) runs with JARVIS closed: its one change
  is a media-volume step it puts back (never while anything plays), it calls no model, keeps its
  files in no-backup storage, and its notice is hidden on the lock screen.
- Sends and calls are approved through a native decision (F4, 2026-12-13, not yet run on a phone): the Send / Cancel
  notification is answered by native code after an unlock, which the WebView can't press, and native runs exactly the
  action the row holds, once. That closes part of N4. Not all of it: the in-app card's answer still comes through the
  WebView, `comm_action` can still be called directly, and phone-task consent is still a JS dialog.
  Since 2026-12-17 (not yet run on a phone) a phone task without up-front consent can also get an OK for one R2 step on
  an unlock-required "Allow" notification, answered natively (R3 still always stops), and Edit changes a waiting
  message's words by compare-and-set; `decision_edit` is callable from the WebView like `decision_answer`, so a
  compromised WebView could change the words of a card the user then approves (the notification shows the words
  that would go). The event log's new sources (calls, calendar, arrivals, "This") are each off by default, and
  `forget_from_log` deletes entries and keeps only what it matched (app, person, words, span) as a tombstone.
- The event log ("what did I miss", F3, 2026-12-13, not yet run on a phone) keeps notifications (app, chat, sender,
  text) on the phone for 7 days, only while its switch is on (off by default; off deletes them). It's app-private
  storage with backups off. Reading it sends what was asked about to the chat model, labelled as other people's words:
  the same exposure as `read_notifications` (M1), now for cleared notifications too. Nothing in the log starts an
  effect.
- Hands-free with earbuds (2026-12-16, not yet run on a phone; off by default): while a
  reply is read on earbuds or a wired headset, the WebView mic records, so anyone in earshot
  who talks over the reply cuts it off and their words become a request with no "Hey
  Jarvis" (M2, widened to the length of each reply). Until someone talks the recording stays
  on the phone and is dropped; only the last 3 to 6 s before the cut-in go to speech-to-text.
  The audio route JARVIS reads is each device's type and product name only, no Bluetooth
  address and no new permission. Voice still can't approve a send or call; in the car the
  approval stays on screen.
- Missions (idea 4, 2026-12-16, not yet run on a phone) read with JARVIS closed: once a day, a mission's own message
  filter over the event log (above) and/or the calendar go to the chat model, fenced and labelled as other people's
  words (a fence marker inside them is broken, so they can't close it), for one call. Read-only by construction: the check runs no tool, its answer is only shown, an answer that says
  JARVIS sent, replied, booked or changed anything is discarded, and "looks done" never stops a mission by itself, so
  injected text can at most mislead a report (M1), never act. A mission is saved only after a preview the user saw in an
  earlier request; missions and their logs (reports written from those messages) sit in app-private preferences, and
  the notification is hidden on the lock screen. Every mission decision is the Rust core's over JNI; without the core
  nothing is saved or checked.
- The PC's read-only tools (idea 12, 2026-12-16, phone half; never run against a PC; the
  Windows side built 2026-12-17, not yet run with the phone) are a new trust boundary, off until Devices ▸ Your PC
  turns them on. The phone takes a tool listing only when it verifies against the host key
  pinned at pairing, was signed within 10 minutes, answers this phone's request and holds
  only tools marked read-only; single tools whose name or description reads like an effect,
  or whose argument schema isn't the supported subset, are refused (`core/src/remote/pc_tools.rs`).
  Arguments are checked before anything is sent. What comes back (mail text, other people's
  words) is capped at 4,000 characters and fenced as untrusted data from the named connector,
  and the PC's own descriptions stay out of the tool palette: they come back fenced from
  `list`. This widens M1: someone else's email can now reach a full-tool turn without the user
  pasting it, so sends and calls still need approval. The read-only promise rests on the paired
  PC's honesty: a compromised PC that signs a lying listing could run whatever it likes behind
  a read-only name, but it could already run PC tasks.
- Phone and PC as one (idea 12, 2026-12-17, phone half; never run between devices) is off
  until "Let my phone and PC work together" turns it on, and rides only the paired, signed
  link. Every act from the phone (a link or text handed over, a file sent or fetched, each
  acting step of a plan) waits for the phone's yes (card and F4 notification). From the PC,
  a link or text is only a notification the user taps, never opened by itself; a file is
  taken with no prompt while the switch is on, which lets a compromised PC drop files of up
  to 50 MB into Download/JARVIS, but never an app, installer, script or disk image (35
  extensions and 11 media types refused by the core and again natively), never under a
  path, and never kept unless its SHA-256 matches. The phone serves a file only by the
  opaque id it registered for that send (30 minutes), never by path. Text that a hand-off
  or the screen carries is data: only a link is taken from the screen. `device_plan` is not
  offered to turns from the PC, WhatsApp or Telegram (M1).
- No open finding is rated Critical or High. That is a judgement from reading code, not a
  test result.

## Open findings

### M1 — Prompt injection into phone, chat and PC actions (Medium)

The operator and the chat model read content others control: screen text, screenshots, web
pages, search results, notifications, messages, files and the clipboard. The system prompt
marks it as data, notification text is labelled and codes redacted, sends and calls need
approval, and the operator applies R0–R3 rules (`OperatorCore.kt`). A file the user
attaches (PDF or text) arrives in its own note labelled untrusted data, never as the request,
and isn't kept in history (`attachments.ts`); so does what was on screen when the assistant
sheet opened ("This", kind `screen`, on by default, a chip turns it off); and so does what
the paired PC's read-only tools return (`pc_tool`, fenced as data from the PC's connector,
off by default); the turn still has the full tool set. None of
that stops a model from being steered into a low-risk action. There is no allow-list of
drivable apps.

### N4 — Approval is enforced in JavaScript; the bridge trusts the WebView (Medium)

- `operator_start` takes `consent` as a flag from JS. Native re-derives the risk but
  trusts the flag.
- Approval for messages and calls (`runComm` in `brain/tools/handlers/comms.ts`) is also a JS
  dialog, though since 2026-12-13 (F4) it is backed by a native decision: its Send / Cancel
  notification is answered natively after an unlock, and native runs exactly the approved
  action. The in-app card's answer still comes from the WebView, and `comm_action` is still
  exposed.
- Single-action commands (`tap`, `tap_xy`, `set_text`, ...) and `tv_shell`, which takes
  any shell string, remain callable from the WebView.

A compromised WebView could therefore act without a prompt and read stored secrets through the
plugin. The phone has no OS-level confirmation for R2. Fix direction: native confirmation for
R2 and fewer exposed commands.

### N5 — Risk tiers rest partly on English words and partly on the models' word (Medium)

A phone task's risk (`taskRisk` in `OperatorCore.kt`) is the higher of the `consequence` the
brain's model declares on `phone_task` (look, change, external, critical; judged from the
request in any language) and `classifyGoalRisk`'s English words. A missing or unknown
declaration asks first, and on a phone whose language isn't English every task but a lookup
asks first, since the step checks can't read its buttons. Each step is rated by the English
words in its label and resource id, raised to R2 when the executor marks the command
`commits` (it sends, pays or deletes, in any language).

What is left: both declarations come from models, and the executor reads untrusted screens
(M1). A task the model under-declares on an English phone, with an icon-only Send the
executor doesn't mark, is still rated R1 at that step; so is a lookup on a phone in another
language. The words only ever raise a declared risk, never lower it.

### N8 — A WhatsApp number's country can come from the phone's language (Medium)

`internationalDigits` (plugin `DirectActions.kt`) picks the country from the network, then the
SIM, then the phone's locale. With no SIM (the test phone) and a locale whose region isn't
the user's country (English (United States) is common in India), a contact saved without a
country code becomes a valid number in the wrong country: the click-to-chat link opens that
stranger's chat, Send is pressed, and the reply says it was sent. The approval shows the
saved number, not the one dialled. Refusing locale-only numbers would break every send on a
phone without a SIM; showing the E.164 number in the approval is the better fix (found
2026-12-01, not fixed).

### M2 — Anyone in earshot can command JARVIS (Medium)

The wake word has no speaker verification. The transcript check confirms that "Hey Jarvis"
was said, not who said it. Actions that need an on-screen approval still need it. With
hands-free with earbuds on, talking over a reply on earbuds is a request too, no wake word
needed, from whoever talks (2026-12-16).

### M3 — QR text goes to a third party (Low)

`makeQrCode` (`brain/tools/http.ts`) puts the text in an `api.qrserver.com` URL.

### L1 — Broad network permissions in the WebView (Low)

- The CSP (`src-tauri/tauri.conf.json`) has `script-src 'unsafe-eval'` and `connect-src`
  `ws:`/`wss:` to any host. Arbitrary-host PC pairing relies on the latter.
- `capabilities/phone-research.json` lets the native HTTP plugin fetch any `http` or
  `https` URL on Android, on any port since 2026-12-17 (MCP servers sit on ports).
  `readWebPage` refuses private hosts and, since 2026-12-19, any port but the scheme's own:
  for two days the gap in the next item reached every port on the phone and its network, not
  only 80 and 443 (never in a published release). MCP has its own address check.
- `readWebPage` rejects private hosts by the URL's host only (`core/src/info/host.rs`): it
  does not check what a *name* resolves to (`192-168-1-1.nip.io`, DNS rebinding). Literal
  addresses are judged by range since 2026-12-01 (closed-findings table).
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
  permission pages, and so may a chained goal with a reading part ("turn on Bluetooth and
  tell me my security patch level") when no part that changes something names a sensitive
  area. A wrong toggle there would be caught by the completion checker only after the fact.
  Critical acts (delete, uninstall, pay, sign in, passwords) stay R3 in every goal.
- **Learned phrasings run without a model.** Words the model answered twice the same way
  with one direct command run that command directly after (`learnedPhrasings.ts`). Only a
  direct command's kinds (never a call, a message or a phone task), only from the user's own
  requests on the phone, never from a PC or WhatsApp request, and the matcher's own reading
  comes first. A wrong one keeps running until forgotten in Memory ▸ What I’ve learned.
- **PC, WhatsApp and Telegram requests run without a phone prompt**, limited to the tool
  lists `FROM_PC_TOOLS` / `FROM_WHATSAPP_TOOLS` / `FROM_TELEGRAM_TOOLS` (the same as
  WhatsApp's; `brain/tools/registry.ts`). See below for what a listed contact can still do.
- **Operator credentials in native memory.** For one phone task, model route URLs and auth
  headers cross the bridge in `operator_start`. They are not journaled or logged. Background
  calls (the overnight digest, routine briefings) no longer take keys over the bridge: they
  read them from the Keystore (`ModelPlan.kt`), above.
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
| N1 | The release key sat in the Android debug keystore under its well-known password, and release builds fell back to whatever debug key was present | Closed (2026-11-28): same key and certificate (`CN=Android Debug`, SHA-256 `99b9ab96...31370`) in a password-protected keystore outside the repo; no debug fallback. Residual: the password is in plain text in `~/.jarvis-signing/keystore.properties` on the build machine, older backups of the debug keystore still open with the old password, and losing the key still ends updates |
| N2 | PC and WhatsApp request text entered later full-tool turns, and the memory digest, as the owner's own | Closed (2026-11-28): saved as `external`, shown in chat only. Not covered: a saved task of theirs that the owner explicitly continues from Tasks, and chats stored before the fix |
| N3 | A shared YouTube/Netflix link sent the whole shared text as an unrestricted turn | Closed (2026-11-28): the parsed link goes straight to `tv_control cast`, with no model turn |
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
| Private hosts | `read_webpage`'s prefix patterns let through IPv4-mapped IPv6 (`[::ffff:7f00:1]` = 127.0.0.1, `[::ffff:a9fe:a9fe]` = 169.254.169.254), `[::]`, most of `fe80::/10`, `fec0::/10`, trailing-dot names (`localhost.`), `100.64.0.0/10` (Tailscale), `198.18.0.0/15`, `192.0.0.0/24`, multicast and broadcast | Closed (2026-12-01, unit tests only): found while porting the check to the Rust core, which now parses literal addresses with `std::net` and judges them by range, including IPv4 embedded in IPv6 (mapped, compatible, NAT64, 6to4). Names that resolve to private addresses remain under L1 |
| Entity text | A page containing `&constructor;` or `&toString;` got a native function's source in its read-out text (an object-prototype lookup) | Closed (2026-12-01): unknown entities are left as written |

[STATUS.md](STATUS.md) records an approved biometric prompt followed by PC input and a PC task
(2026-10-23); it does not record that a fingerprint specifically was used.

## Newer surfaces

### Teach by showing (recording a demonstration)

- While a recording runs, `DemoRecorder.kt` reads accessibility events from the one app the
  user picked: each touched control's resource id and content description, and the ids and
  descriptions on the screen after it. Typed text is never read; password fields are
  refused, not recorded. Descriptions can still hold personal words (a contact's name on a
  button); they stay on the phone in the procedural store, which is not synced to the PC.
- A recording starts only from the Memory view's button: no tool, voice command, PC
  request or WhatsApp command reaches `demonstration start`. The bridge itself trusts the
  WebView (N4), as every command does.
- A replay acts like the operator (same accessibility service) but with no model: fixed
  selectors, one app, its own STOP overlay. Workflows with consequential words (send,
  delete, pay, install, login…; one list, `memory::CONSEQUENCE`, English ids and labels
  only, so the user's review of the steps is the check in another language) are refused at
  compile time; the model can run only a
  promoted one, by id, with parameters that fill typed fields.
- **Learning from phone tasks (F6, 2026-12-13, not yet run on a phone).** Off by default
  (Automations ▸ After a phone task). When on, `OperatorTrace.kt` notes
  every action the operator took that worked, in the app it acted in (never JARVIS's own):
  the control's resource id (only an id the app or Android gave it) and its description
  only when that reads like a control's name (40 characters or fewer, five words or fewer,
  no digits or line breaks, not a value the task typed), the same anchors for the screen,
  and the step's risk. Never kept: typed text, text on screen, coordinates, password
  fields (skipped), other windows (status bar, keyboard). It also keeps the task's request
  (first 120 characters) to name the playbook, which can hold a person's name or a
  message's words. A tapped row's own words are never kept: only "it equalled the value
  typed at step N" or "it equalled a phrase of the request". Only tasks the checker
  passed are kept, in `noBackupFilesDir` (no cloud backup), newest 20, deleted after 14
  days; turning the switch off deletes them all; each can be forgotten. A trace never
  becomes a workflow without the user pressing Make playbook, and the workflow then needs
  three verified test runs. Steps that needed the user's OK (R2/R3) or have no recorded
  risk are refused at compile time.
- **Text rows.** A learned step can pick "the row with this id whose words equal
  {parameter}". Since the run supplies those words, `WorkflowCore.kt` runs the operator's
  own `classifyAction` on the matched row before touching it and fails the run (nothing
  tapped) unless it's R0/R1; the row must also be the only one with that id saying those
  words. Enter is replayed only in a field named like a search box, because Enter in a
  chat box sends. Both checks rest on English words, like N5.
- **App Atlas (2026-12-17, not yet run on a phone).** Off by default. Learned skills may
  end on one *brink* step (Send, Share, Post, Reply; one list, `memory::atlas::BRINK`),
  never on a pay, delete, install, sign-in, password, OTP or call word (`NEVER_BRINK`) and
  never in a payment, bank or wallet app (`MONEY_APPS`). Each run reaches the brink and
  stops: the user's OK comes only from an F4 decision (unlock required,
  `VISIBILITY_PRIVATE` on the lock screen); nothing in JS can approve it. After the OK the
  step is found again and pressed only if the same app, the typed words and the chosen
  contact's name in the chat are still on screen; a skill with nothing to tie it to one
  chat is never asked or pressed. The lists exist once, in the core; the native replay asks
  it over JNI, and no answer refuses the step. Screen text, a notification or the model can't press a
  brink. A repair (self-healing) runs at R1 with every OK declined, so it can't learn a
  consequential step, and a repaired skill starts a new revision with no approval. Shadow
  observations store only "matched / didn't" per revision, never screen text; a shadow
  record makes a skill only *promotable*, and only the Turn it on tap on its page in Automations
  (`approveFromShadow`, no tool or command reaches it) turns it on. Typed message words
  are never stored in a skill; they come from the request each time. Skills live in the
  procedural store, on the phone, and "forget" drops those naming a forgotten person or app.

### TV control (network ADB)

- Enabling USB debugging makes the TV listen on port 5555. A key the TV has accepted gets a
  shell on it; the on-TV "Allow USB debugging?" prompt is the gate for new keys.
- The phone's key pair is in `noBackupFilesDir` (`TvAdb.kt`), not Keystore-wrapped.
- Brain commands are built from typed `tv_control` actions, and free text is quoted
  (`shellQuote`, `brain/remote/tv.ts`, computed in `core/src/content/tv.rs`; a test runs
  hostile text through a real `sh`). The `tv_shell` command itself is not restricted
  (N4).
- Reach is the home LAN, or the user's tailnet if they put Tailscale on the TV.
- To undo: turn off USB debugging on the TV and revoke its debugging authorisations.

### Google Cast (added 2026-12-17)

- **A trust-all TLS socket, on purpose and fenced.** Cast devices present a self-signed
  certificate that no CA vouches for, so the Cast v2 socket (`TlsCastWire` in
  `CastClient.kt`) uses a TrustManager that accepts any certificate and does no hostname
  check. It is created for that one socket only (its own `SSLContext`, never the default
  one), and `TlsCastWire.open` refuses any address that isn't a **literal** private-LAN IP
  (10/8, 172.16/12, 192.168/16, 169.254/16, fe80::/10, fc00::/7; `CastProtocol.isPrivateLan`).
  No hostname is resolved, so DNS can't point it elsewhere, and no Tailscale (100.64/10) or
  public address is reachable this way. Discovery drops any device outside those ranges
  too.
- **What that leaves.** Someone on the same Wi-Fi can impersonate a Cast device (answer on
  8009, or advertise `_googlecast._tcp`). They would see the link being cast (which the user
  chose to show on a TV) and can lie about what is playing, so a read-back from a spoofed
  device is only as good as the network. They get nothing else: the socket carries no
  credentials, and the phone sends only `connection`, `heartbeat`, `receiver` and `media`
  messages it builds itself.
- **Device text is untrusted.** Names, app names and titles from the device are stripped of
  control characters and capped on both sides (`CastProtocol.clean`, `platform/cast.ts`),
  and are shown as data. The chosen device is stored as id, name, model and literal address
  (`sanitizeCastConfig`).
- **YouTube.** Casting a YouTube video calls YouTube's lounge API over HTTPS (normal
  certificate checks) with the screen id the TV gave; no Google account is involved.
- **"This" reads untrusted text.** Only an http(s) link is taken out of the screen text or a
  share; nothing else in it reaches the TV or a model turn from this path. Every cast, on
  either TV, needs the device approval ("Put this on <TV>?") first, and a no sends nothing.
- To undo: Devices ▸ its name ▸ More ▸ Forget it.

### WhatsApp commands and requests from the PC

- WhatsApp is off until turned on. A command must come from a one-to-one chat whose displayed
  title matches a listed name or number, and start with "Jarvis" (`WhatsAppInbox.kt`). A
  listed name is trusted only as far as the title WhatsApp shows.
- A command runs at most once, over restarts too (`WhatsAppQueue.kt`). One gap, on the first start after the update
  that added this: an answered command could run again if the phone's clock is behind and WhatsApp shows it again
  within ten minutes.
- These turns get no memory facts or earlier history, and cannot message, call, read
  notifications or files, or drive apps.
- A listed contact can still set alarms, timers and reminders, change device switches (including
  locking the screen), volume and media, add, change or clear agenda items (additions and
  removals are mirrored to the calendar when sync is on), and ask for news, web searches,
  weather, places and directions, whose answers can reveal roughly where the phone is.
  List only people you trust with that.
- With "Answer with JARVIS closed" on (off by default; 2026-12-17, not yet run on a phone),
  the phone answers a listed contact's WhatsApp or Telegram command by itself while JARVIS is
  asleep. The Rust core reads the model's typed steps strictly and refuses the whole turn on
  any unknown step; a message may only switch device settings and volume, set a timer, alarm
  or reminder, and ask for the time, the day or the weather. It cannot open apps, send, call
  or read anything, so the reach is narrower than an open-app turn. A routine running this way
  may end in one phone task, which waits for "Do it" on a notification that needs the phone
  unlocked; the operator's risk rules still apply and an R3 step still stops. Lock screens show
  no words, and the task store keeps step kinds, not text.
- PC requests arrive over the signed link and can be turned off in Settings.
- Over the same link, `memory.sync` merges facts and routines with the PC, so the paired PC
  is trusted with what later reaches the model.

### Telegram

- Off until turned on, with the user's own bot (made with @BotFather). Its token is a
  Keystore secret like the model keys (`telegramToken`), read by `TelegramBot.kt` from
  Keystore; it is never logged (the Bot API puts it in the URL, so request URLs aren't
  logged either).
- Only a private chat with an allowed account runs: allowed by Telegram's numeric user id,
  not a @username, which can be given up and claimed by someone else. Groups, channels
  and other bots are ignored. These turns get the WhatsApp rules above (`external`, no
  memory facts or history, `FROM_TELEGRAM_TOOLS`).
- Anyone else who writes to the bot gets one fixed answer per app run, naming nothing but
  where the owner allows people, and is listed (name and id, memory only, five at most)
  in Devices ▸ Telegram for the user to allow. Allowing is a deliberate edit
  and Save; the list warns to allow only known accounts.
- Messages wait natively (20 at most) until they're answered. App-private preferences keep
  the bot's id, the long-poll offset and the waiting messages, so a process kill loses none.
  A message's words go from disk when it is handed over to be answered, and it never runs
  again after a restart: its sender is asked to send it again. The allow list is applied
  again when they're read back, and a different bot's token drops them.
- Telegram's servers see the commands and the answers, under Telegram's terms.

### Overnight memory digest

- When JARVIS steps back, `digest_arm` hands native code the night's digest prompt (the
  user's own recent messages, the remembered and forgotten facts). Since F1 (2026-12-13) no
  routes or keys go with it: the job calls the synced keyless plan. The prompt is kept on
  the phone encrypted under its own non-exportable Keystore key (`jarvis.digest.job.v1`), so
  it survives an app restart, and is deleted once the night is done, missed or failed.
- The model's reply (at most five short facts) is kept in app-private preferences until
  JARVIS next opens, then applied and deleted. Facts the user forgot in the meantime are
  still refused: the check runs when the reply is applied.

### The lab build (added 2026-12-21)

- A build made with `JARVIS_LAB=1` sends every request, API keys included, to a server on the
  computer over plain HTTP. It holds dummy keys only and is for an emulator. `vite.config.js`
  stops the build unless it is a debug one, release Kotlin has its own `LabNet` that returns
  the URL unchanged, and `labSeam.test.js` checks both.
- The stand-in messenger uses the package name `com.whatsapp` so JARVIS treats it as WhatsApp.
  It must never be installed on a phone or published: the cloud job keeps it in the build
  machine and uploads results only.

### What worked, and lessons (added 2026-12-21)

- The ledger and the failure list hold app, tool and model names, a status, a code and a time.
  Never screen text, requests, contacts or messages.
- The nightly call (off by default) sends the failure list to a configured model provider.
  Its answer can only name an issue code and an app, action or model that was in the list;
  anything else is dropped, and none of its words are kept. A lesson does nothing until the
  user turns it on, and can't change what needs approval.
- A saved test case is rebuilt from an allowlist of shapes, not redacted. It leaves the phone
  only through the share sheet.

### Notifications, messages and calls

- Contacts, SMS and phone permissions are requested on first use. Notification access is a
  setting the user turns on.
- The contact is resolved natively, and the approved number is the one used. Matching is
  loose (case, accents, word order, family nicknames, a typo: `DirectMatch.kt`), so the
  approval card naming the person and number is what stands between a near-miss and a send;
  two equally good matches are still a question, never a guess. Notification titles (which
  also decide whose WhatsApp commands run) stay matched exactly. WhatsApp
  send, and the call path that presses a button, refuse while the phone is locked.
- Notifications are read on request. 4–8 digit codes are redacted from the text when it
  mentions a code, sign-in or similar; titles and other code formats are not covered.
- A plain "read my notifications" request is answered without a model call. The reply, bodies
  included, is saved to chat history, so later turns can send it to the model. Other phrasings
  go through the model.
- Timer cancellation uses only the Clock app's own cancel action on a single matching timer
  notification (`TimerControl.kt`).
- `act_on_notification` (since 2026-12-12) presses only a notification's own Mark as read,
  Archive or Mute button, never a reply box, delete or call (`NotificationButtons.kt`), with no
  approval: each can be undone in its app. Like any low-risk action it can be steered by text
  the model read (M1), e.g. a notification asking to archive the others. Not yet run on a
  phone.
- A standing reminder waiting for "when Mum messages" fires only on a notification from a
  known messaging or email app (`StandingIntents.MESSAGE_APPS`), since 2026-12-12; before,
  any app could post a notification titled "Mum" and fire it. The sender is still read from
  the notification as that app shows it, and a fire only posts a reminder, never an effect.
  Not yet run on a phone.

### In-app updater

- Reads releases of the project's GitHub repository over HTTPS (`AppUpdates.kt`,
  `UpdateManifest.kt`). Metadata redirects and asset URLs are restricted to GitHub.
- Before installing it checks size, SHA-256, package id, a higher version code, minimum SDK
  and the same signer as the installed app. Android asks the user to confirm.
- The checksum comes from the same release as the APK, so authenticity rests on the signing
  key (N1).
- Automatic checks are on by default (about every 6 hours); automatic download is off.

### Assistant button

- `MainActivity` accepts `ACTION_ASSIST` and starts recording. Any installed app can send
  that intent, so it is ignored unless the user made JARVIS the digital assistant app
  (`AssistInbox.kt`; Android 9 and older can't be asked and accept it).
- With the role held, another app can still open JARVIS listening, on screen, with Android's
  mic indicator. What it hears then runs like any spoken command: sends and calls still ask,
  and M2 applies.
- "Hey Jarvis" over another app brings JARVIS up through a process-local flag
  (`AssistInbox.surfaceForWake`), not an intent extra, so no other app can open it this way.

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

### Artifacts: model-written pages that run

`make_artifact` pages are HTML and JavaScript written by a model, and the request behind
them can carry injected text (M1), so they are treated as hostile code.

- **Never in JARVIS's WebView, not even in a sandboxed iframe.** On Android, wry registers
  every Tauri init script, the IPC invoke key included, with
  `addDocumentStartJavaScript(…, "*")` and drops `for_main_frame_only`. `Ipc.postMessage`
  also tags each call with the main frame's URL. So, reading the source (wry 0.54.4, Tauri
  2.10.3), a frame of the app's WebView may be able to reach every phone command. Whether
  `"*"` matches a sandboxed iframe's opaque origin wasn't tested. The app's CSP would block
  the page's inline scripts anyway.
- **`ArtifactViewer.kt` instead:** a separate plain `WebView` with no
  `addJavascriptInterface`, no file or content access, and no permission grants. Its origin
  is `https://artifact.jarvis.invalid`, so it can't read `tauri.localhost` storage. A
  main-frame web link opens in the browser; any other scheme (`intent:`, `tel:`, an app's
  own) is dropped. On the emulator (11-30) a probe page saw `window.ipc` and
  `__TAURI_INTERNALS__` undefined, its own origin and only its own `localStorage` key, and a
  `tel:` link did nothing.
- **Save as PDF** prints a document from HTML that `documentHtml` builds with every bit of
  text escaped, in a WebView with JavaScript off.
- **What stays open:** a page can use the network (the user chose this, for CDN libraries)
  and can show anything, including a fake login form. It can't reach JARVIS, the phone's
  data or other apps. Its `localStorage` is shared by every artifact page, since they all
  have the one origin.

### Math in replies

Replies' `$…$` / `$$…$$` math is drawn by KaTeX (`components/MathTex.jsx`), whose HTML is set
with `dangerouslySetInnerHTML`: the only model-derived markup in the chat. KaTeX escapes every
character it prints, and with `trust: false` it refuses `\href`, `\url`, `\htmlId`,
`\htmlClass`, `\htmlStyle` and `\includegraphics`, drawing them as red text instead. Its own
inline styles are allowed by the app's CSP (`style-src 'unsafe-inline'`); a script can't be
expressed. `maxExpand` and `maxSize` bound what one expression can cost. TeX KaTeX can't parse
is shown as text. `ResponseRenderer.test.jsx` checks that a `\href{javascript:…}` and a raw
`<img onerror>` come out as text.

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
| Search queries | Gemini grounding; Tavily, then Keenable, as fallbacks when a key is set. Keenable logs search requests (the query, the results, the phone's IP) under its default data policy, with no fixed retention period, and its business terms may allow using request content to improve and train its products; only an Enterprise zero-data-retention agreement differs (https://docs.keenable.ai/data-privacy, https://docs.keenable.ai/security). |
| Location and place queries | Weather, geocoding, routing and IP-location services listed in `capabilities/default.json` |
| News and TV title lookups; pages being researched | Google News, Netflix, YouTube; the sites read |
| QR text | `api.qrserver.com` |
| Update checks (IP address and user agent) | GitHub |
| Answers to PC requests; facts and routines | The paired PC |
| Answers to WhatsApp commands | The listed contact, through WhatsApp |
| Telegram commands and their answers | Telegram (`api.telegram.org`), and the allowed account |
| The overnight digest prompt (the user's recent messages and remembered facts) | The configured model providers, as by day |
| The nightly lessons prompt (app, tool and model names with failure codes), when switched on | The configured model providers |

A provider with no key configured receives nothing.
