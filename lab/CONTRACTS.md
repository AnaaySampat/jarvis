# Lab contracts (v1)

The formats the lanes share. Change one only here, with the reason, before changing code.
`APP` = in the app, `LAB` = this folder, `CORE` = `jarvis-studio-gui/core`.

## 1. The network seam (APP)

- `JARVIS_LAB=1` in the environment of a **debug** build turns it on. `vite.config.js` defines
  `__JARVIS_LAB__` and throws when the variable is set and `TAURI_ENV_DEBUG` isn't `true`.
- JS: `resilientFetch` (the one way the brain reaches the network) sends `https://<host>/<path>?<q>` to
  `http://127.0.0.1:8787/<host>/<path>?<q>`. `http://` addresses (LAN, MCP, PC) are left alone.
- Kotlin: `LabNet.url(url)` at the connection itself (`NativeOperator`, `RoutineBrief`, `TelegramBot`). The
  debug source set rewrites when `BuildConfig.LAB`; the release source set returns its argument. The
  `https://` and host checks on routes run on the real address, before it, and stay as they are.
- The phone reaches the laptop with `adb reverse tcp:8787 tcp:8787`. Lab keys are dummies (`lab-gemini-1`,
  `lab-groq-1`); the lab never holds a real one.
- A test proves a release build has no `127.0.0.1:8787` in it, JS or Kotlin.

## 2. The fake internet (LAB `server/`)

Node 24, no dependencies, listens on 127.0.0.1 only. `/<host>/<path>` plays that host.

| Control call | Does |
|---|---|
| `POST /_lab/load` | takes a scenario's `model` and `web`, forgets the last one |
| `GET /_lab/requests` | every request since the load: `{n, at, host, path, kind, provider, model, status, tools[], user, matched}` (keys never recorded) |
| `GET /_lab/state` | `{loaded, repliesLeft: {chat, operator, other}, unexpected: []}` |
| `POST /_lab/reset` | forgets everything |

`kind`: `chat` (offers the `reply` tool), `operator` (a phone task's step prompt), `check` (its checker), `list`
(model lists), `web` (anything else), `other`. An unscripted model request gets a 500 and is listed in `unexpected`;
a scenario with one fails unless it says `"allowUnexpected": true`.

A scripted reply (`model[]`) is `{"for": kind = "chat", "when"?: regex on the last user text, or on what the tools have answered since, ...}` with one of:

- `{"text": "…"}` / `{"toolCalls": [{"name", "args"}]}` (the same shape as `brain/replay/fixtures.json`)
- `{"operator": {"do": "tap", "target": {"id"?, "text"?, "desc"?}, …}}`: the server finds that control in the
  screen listing inside the prompt and answers with its index. Not on screen: `unexpected`.
- `{"status": 429 | 503 | 401 | 413 | …, "retryAfter"?: s, "body"?: …}`, `{"stallMs": n}` (headers, then silence),
  `{"cutOff": true, "text"}` (ends on the length limit), `{"drip": ms, "text"}`

Replies are used in order within their `for`; `"times": n | "always"` repeats one. An `"always"` reply with a `when` stands
beside the others: it answers whenever its words come, and never holds up the rest. Both wire formats (Gemini
`generateContent`, OpenAI `chat/completions`) come from the same script. `web[]` is `{"host", "path"?: regex,
"body"?: regex, "times"?: n, "status"?, "json"? | "text"?, "stallMs"?}`: see §4a. Weather, place and time lookups have
fixed defaults.

## 3. The stand-in messenger (LAB `messenger/`)

Package `com.whatsapp`, app name "Lab Messenger", its own plain look with a LAB banner (it borrows the package name
JARVIS looks for, none of WhatsApp's branding). Installed by the runner on emulators only (`ro.kernel.qemu` = 1),
never committed as an APK, never published.

- Chats: Papa `+1 555 0100`, Priya Shah `+1 555 0101`, Priya Mehta `+1 555 0102`, Class Group.
- Ids JARVIS already meets: `com.whatsapp:id/{search, menu, conversation_contact_name, entry, send, delete, attach}`.
- Opens from `https://wa.me/<n>?text=`, `whatsapp://send?phone=&text=`, `ACTION_SEND` / `ACTION_SEND_MULTIPLE` with `jid`
  (a preview with its own Send). It never sends by itself.
- A press changes the page only after Android has sent the click to accessibility services, as in a real app.
- State: `content://com.jarvis.lab.messenger/messages` (`_id, chat, direction, text, attachments, at`) and `/screen`
  (`screen, chat, draft, attachments`); `delete` on `/messages` clears it.
- `am broadcast -n com.whatsapp/.LabReceiver -a com.jarvis.lab.SET` with `--es drift none|moved|renamed|textonly`, or
  `--es incoming "<text>" --es from "<chat>"` (posts a real message notification, then opens nothing).
  `--es history on` keeps a chat's last seven messages in its notification, replies included, each at its own time;
  `--es replied "<text>" --es to "<chat>"` is the user answering from the shade.
  `--es ringer normal` puts the ringer back to normal, which has Android switch off every app's Do Not Disturb
  (`cmd notification set_dnd all` only ends the shell's own).
  `--es sheet week|corrected|order|odd|big` puts an invented class's `Timetable.pdf`, its week starting today, in Class
  Group, with a button that shares it to JARVIS (`Sheet.java` says what each kind has).

## 4. Scenarios (LAB `scenarios/*.json`) and results

```json
{ "id": "send-text-to-papa", "title": "A text is sent once, after the OK", "checks": ["file-send-01"],
  "needs": ["messenger", "accessibility"], "setup": { "settings": {}, "device": { "dnd": "off" }, "contacts": true },
  "model": [], "web": [],
  "steps": [ {"say": "send hello to Papa"}, {"tap": {"text": "Send"}}, {"notification": {"tap": "Send"}},
             {"waitFor": {"messenger": {"chat": "Papa", "text": "hello"}}, "ms": 20000},
             {"adb": ["shell", "…"]}, {"adb": ["emu", "gsm", "call|cancel", "5550199"]}, {"app": "home|back|out|swipe|open|lock|unlock|restart"}, {"clock": "23:25"}, {"drift": "moved"}, {"mark": "name"} ],
  "expect": [ {"messenger": {"chat": "Papa", "text": "hello", "count": 1}}, {"device": {"volume.music": 20}},
              {"notification": {"title": "…", "present": false}}, {"model": {"chat": 1}},
              {"reply": {"contains": "Sent"}}, {"ui": {"text": "…"}}, {"log": {"tag": "PlanRunner", "matches": "…"}} ],
  "kind": "state" }
```

`messenger`, `device`, `notification`, `model` and `log` are **state** expectations: they come from Android or the server.
`reply` and `ui` are what JARVIS shows. A `state` scenario with no state expectation is refused; `"kind": "ui"` may have
only `ui`, for checks about what's drawn.

`lab/results/latest.json` (not committed): `{build, apk_sha256, device, started, scenarios: [{id, verdict: "passed" |
"failed" | "blocked", ms, checks, failures: [], evidence: []}]}`. `blocked` = the lab couldn't set it up; never a pass.
`npm run lab` (from `jarvis-studio-gui`): `-- <id…>`, `--list`, `--keep`, `--apk <path>`. It exits 1 on a failure.
It refuses any device that isn't an emulator, uses its own AVD `jarvis_lab`, and **never** runs `am force-stop`.

`lab/checks.json` (committed): every open item of `docs/TESTS-NEEDED.md` as `{id, section, title, where: "emulator" |
"phone" | "person", why, needs: []}`. Id = the section's slug + a 2-digit number. `phone` = needs real hardware but no person.

### 4a. What the runner can do since 2026-12-21

**Taps** go where the person is looking. With JARVIS in front, `tap.text` is a control's
`aria-label`, its words, or one line of a row with a title and a description; it is scrolled
to, and a control that is covered, switched off or named twice is an error that says so. With
any other app in front (the photo picker, Clock, Lab Messenger, Settings), it is the one
element on the screen with exactly those words. `notification.tap` opens the shade first.
A press JARVIS's page didn't take as a tap is made again; one that may have landed never is.
A tap on a text field ends once that field has the focus, so what is typed next goes there.

**`ui.text`** is only what is visible. A closed panel's words don't count.

**`needs`** (`runner/needs.mjs`; each is undone when the next scenario loads the snapshot):
`contacts`, `four-rahuls`, `lockscreen` (PIN 4826), `bluetooth-off`, `gemini-only`, `no-keys`,
`photo-picker`, `evening` (a time zone where it's 18:30 to 19:29 now, whenever the run starts),
`calendar-clash` (that evening, with Kite practice 07:00 tomorrow and the first alarm 07:15), and names
that need no setup: `accessibility`, `messenger`, `notifications`, `accessible-taps`,
`webview-dump`, `window-dump`, `notification-dump`, `native-controls`, `request-details`,
`debug-storage`, `clock-state`, `decision-timing`, `recents-reconnect`.

**Evidence read like a log** (`log: {tag, matches}`, one regex over the whole text):

| Tag | What it holds |
|---|---|
| `LabWebView` | visible controls, one a line: `<button class="…" aria-label="…" disabled>Send</button>`, with `value=`, `clipped`, `occluded`; then the visible words |
| `LabWindows` | `package words` for every element on the screen, the lock screen and system included; then `mInputShown=true\|false` |
| `LabNotifications` | JARVIS's notifications: title, text, `actions=[Send, Cancel]`, `RemoteInput` |
| `LabClock` | the Clock app's alarms, `07:15 Kite practice …` a line, 24-hour. No timers |
| `LabRequests` | `kind provider model status tools=… "user text"` a line |
| `LabStorage` | the page's `localStorage`, `key=value` a line |
| `LabOverlays` | JARVIS's windows floating over other apps, one name a line. `Blip` is one that takes no touches, so `LabWindows` can't have it |

`{"app": "restart"}` switches the phone off and on; JARVIS is closed after it.
`{"app": "out"}` leaves JARVIS's own pages one at a time, as their arrow does, until its home shows.

`{"app": "swipe"}` takes JARVIS out of Recents and checks that it went. If three swipes don't move the card, it asks
Android to remove JARVIS's task, which is what the launcher does with a dismissed card. `{"app": "open"}` opens JARVIS
again if the launcher is still in front (a Home key handled late covers it), says so when it can't, and then
reconnects to the new page. `{"app": "home"}` ends once JARVIS's page knows it has been left. `{"app": "lock"}` puts
the phone to sleep, wakes it once it sleeps and waits for the whole lock screen: woken at once, Android sometimes draws
the clock and no notifications. `{"app": "unlock"}` opens the PIN pad on a locked phone (again, if Android shuts it),
types the PIN and waits for the unlock.
`{"notification":
{"dismiss": "JARVIS finished"}}` swipes away JARVIS's notifications with that title: on the lock screen Android folds
two or more into "JARVIS • now", so clear the old ones before reading the one that matters.

**The clock**: `{"clock": "23:25"}` takes the phone forward to its next 23:25, `{"clock": "+2h"}` two hours on (also `m` and
`d`), `{"clock": "+38d 08:00"}` to the first 08:00 after 38 days. Always forward, without opening Settings. Alarms due on the
way go off, as they would if the time had passed. If the Android image refuses, the scenario is `blocked` and says so.

**Web requests**: the first `web[]` entry whose `host`, `path` (with or without the `?query`) and `body` fit answers. With
`"times": n` it stops after n, and the next one that fits takes over, so replies can follow each other:
`[{"host": "api.telegram.org", "path": "getUpdates", "json": {…one message…}, "times": 1}, {"host": "api.telegram.org",
"path": "getUpdates", "json": {"ok": true, "result": []}}]`. `LabRequests` ends a web line with the address and what was sent.

Since the first cloud run: a tap also finds a control by the start of its name ("Open menu" finds "Open menu, new reply"); "Kite.jpg" and "Add" find Android's own words in the photo picker; other apps' notifications are cleared off the phone; `LabNotifications` leaves out "JARVIS is listening"; `LabWindows` lists the top window first; `calendar-clash` sets the evening, because JARVIS only looks then. A message that must never go out (`"direction":"out","count":0`) and did makes the scenario `failed` even when it couldn't finish.

## 5. The core's `proof` domain (CORE `src/proof.rs`, `src/proof/*.rs`)

Pure as every domain is: `now` is passed in, nothing kept. JSON names are as written here.

```ts
type Status = "verified" | "unconfirmed" | "failed" | "blocked";   // blocked = the user, a permission or a missing key said no
interface Outcome { at: number; app: string; action: string; route: string; status: Status; ms: number;
  cause?: "model" | "network" | "screen" | "tool" | "" }           // app "" = none; action = tool name; route "provider/model" or ""
interface Row { app: string; action: string; tried: number; verified: number; unconfirmed: number; failed: number;
  median_ms: number | null; last_at: number; line: string }         // line: "Worked 9 of 10 times, usually 8 s.", or "Ran 5 times." when none could be checked
```

| Operation | Answer |
|---|---|
| `proof.note(ledger: Outcome[], add: Outcome[], now)` | the ledger: 90 days, newest 2,000, malformed rows dropped |
| `proof.scorecard(ledger, now)` | `{rows: Row[], tried, verified}`; most used first; `blocked` never counts as tried |
| `proof.usual_time(ledger, app, action, now)` | `{ms, n}` or null under 3 verified runs |
| `proof.order_routes(routes: {id, ranked: bool}[], ledger, action, avoid: string[], now)` | the new order as indices. Only the leading ranked stretch may move (a pooled or tail route never does); a route moves down only on 5+ tries whose failures were the **model's**, and nothing is ever dropped |
| `proof.scrub_case(turn, names: string[])` | `{case, removed: {names, numbers, links, words}, ok, why}`: a replay fixture (`user, history, model, results, expect`), people as `Person A`, numbers, addresses and links replaced, message and file words replaced whole. What it can't be sure of goes, and `ok: false` if the case is then useless |
| `proof.lessons_prompt(failures: Failure[], active: Lesson[], now)` | `{system, user}` or null with nothing worth asking |
| `proof.lessons_read(text, failures, active, now)` | at most 3 `Lesson`, each backed by 2+ failures it names |
| `proof.lessons_apply(lessons, {app, action})` | `{notes: string[], avoid: string[]}` from the ones that are `on` |

```ts
interface Failure { at: number; app: string; action: string; route: string; cause: Outcome["cause"]; code: string }
interface Lesson { id: string; made: number; state: "proposed" | "on" | "off"; kind: "app_note" | "avoid_route";
  app: string; action: string; route: string;
  issue: "" | "controls_move" | "needs_scroll" | "loads_slowly" | "text_only_controls" | "dialog_first";
  line: string; because: number }
```

**No free text from a model ever reaches a later prompt.** A lesson is enums plus names that were already in its
failures; the core writes `line` and the notes from them. Failures carry no screen text, message or name. There is no
lesson kind that touches an approval, a contact, a payment or a permission, and the reader refuses any other kind.

## 6. In the app (APP)

- `src/brain/proof.ts`: the facade and the stores (`jarvis_proof_ledger_v1`, `jarvis_proof_failures_v1`,
  `jarvis_lessons_v1`, localStorage). One outcome per finished tool or phone task, from its receipt, never from the reply.
- One bridge command, `lessons_nightly {action: "get" | "on" | "off" | "sync" | "take", failures?, active?}`: a switch (off by
  default), the failures JS hands over, the proposals it takes back. `LessonsNight.kt` runs once a night (charging, idle)
  with one model call through `ModelPlan`; the core writes the prompt and reads the answer.
- Screens: Today ▸ How it's been going (scorecard), "Save as a test case" under More on a failed task (shows the scrubbed case, then
  Share), Memory ▸ What I've learned (each lesson on or off).
