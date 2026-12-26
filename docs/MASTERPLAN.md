# JARVIS masterplan

**Status:** a plan for the next few months, not a description of the app. Nothing below is
built unless [STATUS](STATUS.md) says so. It was written on 12 Dec 2026 against `main` at
c67d35e, so its file and line references point there and will drift as the code changes:
check the code before relying on one.

**How it was made.** Five agents, one goal: find what would make JARVIS genuinely easier and
more sophisticated. Four scouts each read the whole codebase through one lens (everyday
experience, the agent's brain, reach into the world, and a 1 to 3 year moonshot) and wrote
66 ideas on their own. In round 2 each read the other three, checked their claims against
the code, challenged what didn't hold and combined ideas (19 more). The fifth agent
re-checked every load-bearing claim in the code, settled the disagreements, merged
duplicates and ranked the result.

**How it relates to the [ecosystem plan](ECOSYSTEM-PLAN.md).** Several items here are the
same work as that plan's later milestones, seen from another side:

- F1 + F2 (native model calls and the plan runner) are Milestone 2's native phone background
  execution.
- F3's Room event log overlaps the ecosystem plan's §3 Storage (portable jobs in Room), and
  the Life Log's Today view overlaps Milestone 3's Today.
- App Atlas (2) is a more ambitious form of Milestone 3's reusable workflow creation.
- F0's self-test writes evidence shaped like the foundation gate's ledger, so it can help
  close that gate.
- One assistant across devices (12) builds on Milestone 2's capability routing and artifact
  manifest.

**Order: the quick wins go first, ahead of the gate.** The ecosystem plan holds new
daily-work features until the [foundation gate](acceptance/FOUNDATION.md) passes, and that
gate is still closed. On 12 Dec 2026 the developer chose to start with this plan's quick wins
anyway, as the OpenClaw set was built outside the gate at their request (ECOSYSTEM-PLAN §6).
Each one built is recorded in [STATUS](STATUS.md), with its device checks in
[TESTS-NEEDED](TESTS-NEEDED.md). On 13 Dec 2026 the developer chose the same for the rest of
the "Now" phase: "This" (idea 3), the self-test button (F0) and the typed-intent logging (the
first step of F5) are built ahead of the gate too. The foundations after them (F1–F6) are not
covered by that choice. All three are now built (STATUS, 13 Dec), none run on a device yet. The F5 step
differs from its wording below in one way: the model's class rides on `reply` (logged when a turn ends in it), and
the groups it needed are read from the tools it called or loaded, rather than a `groups` field on the first forced
call, so no schema is added to every tool before a week of data says it's worth it.

---

## The short version

**Top 3**
1. **Jarvis that never sleeps.** Today Android pauses the brain about a minute after Jarvis leaves the screen, so routines, WhatsApp and Telegram requests and PC requests can only post "tap to run". A native background brain makes them actually happen. All four scouts found this wall on their own.
2. **App Atlas.** Every phone task the checker passes becomes a learned, model-free skill, so the second time takes two seconds and no model calls. Three scouts proposed it independently in round 1, and the fourth backed it in round 2.
3. **"This".** When you summon Jarvis over any app, it reads what's on screen: "reply to this", "explain this question", "add this to my calendar". Three scouts proposed it independently, all four put it in their top 5, and it is the cheapest big win (medium size, no foundation needed).

**Build first:** native model calls (Jarvis's background code building and sending its own model requests, with its own quota pacing). Provider keys are already in the Android Keystore; what's missing is that only the WebView knows how to turn a key and a model into a request. Without this, every background idea dies the first time Android restarts the app.

**Ship this week regardless:** reminders that actually ring on a later day (today Jarvis says "Nothing will ring for this reminder").

---

## The themes, and how many scouts reached each

| Theme | Scouts | Strength of signal |
|---|---|---|
| Jarvis outlives the WebView (background brain) | 4 of 4 | Found independently by all |
| App Atlas: learn skills from real runs | 3 independently, 4 by round 2 | Same files, same mechanism |
| "This": screen context on summon | 3 independently, 4 by round 2 | Same entry point (`AssistInbox.kt`) |
| One memory / one life log | 4 of 4 | Each proposed a new store; round 2 merged them into one |
| Proactive chief of staff | 4 of 4 | Attention engine, anticipation, inbox, next-move home |
| Ask and approve from anywhere | 4 of 4 | Same symptom: one waiting human in front of one screen |
| Live, hands-free voice | 4 of 4 | Everyone felt the silence |
| Learning that compounds and tests itself | 4 of 4 by round 2 | Self-test, lessons, competence ledger |
| One assistant across phone, PC and TV | 3 of 4 | Brain, world, moonshot |

---

## The ranked top 12

Ranked by how much each makes Jarvis easier and more sophisticated, favouring ambition. Sizes: S (days), M (1 to 2 weeks), L (weeks), XL (months).

### 1. Jarvis that never sleeps: the Background Brain
**What it is.** A native runtime inside Jarvis's foreground service that runs typed, already-approved plans with the screen off: routines at 7 am, queued Telegram and WhatsApp requests, PC requests while the phone is in your pocket, missions overnight. Built in stages: first a native **plan runner** (runs a typed plan step by step through `DirectActions.kt`, `WorkflowRunner.kt`, the operator, and the native model ladder, checkpointing into the task store), later the Rust core linked into Android over JNI so the native side stops keeping copies of its decisions.
**Why it matters.** It turns Jarvis from "an app you open" into "an assistant that is there". Half the codebase's recent features are workarounds for this one limit.
**Backed by.** All four: moonshot (biggest bet), brain (Missions, combination A), ux ("promises kept", never busy, headless routines), world (the World Log nervous system).
**Grounding (verified).** `RoutineAlarms.kt:24` "Nothing runs here. Tapping the notification opens JARVIS"; `WhatsAppInbox.kt:40` `JS_ASLEEP_MS = 6_000L` then "tap to run"; `AutonomyTaskStore.kt:22` has a typed plan field whose default is `"strategy":"observe-plan-act-verify","steps":[]`, never filled; ARCHITECTURE line 1447 calls linking the core into Kotlin "the larger prize". `OvernightDigest.kt:31-33` keeps routes in memory only and records "lost" if the app restarts (line 149).
**Depends on.** Foundation F1 (native model calls). The JNI spike is optional for stage one.
**Size.** XL overall; the plan runner alone is L.
**First step.** Make one read-only routine (weather + agenda, no effects) run natively from `RoutineAlarms.kt` at its time and post its answer as the notification text, using a native model call.
**Status, 2026-12-17:** second slice built, never run on a device: with "Answer with JARVIS closed" on, WhatsApp and Telegram commands are answered natively while JARVIS is asleep, and routines whose words need the model run at their time; the Rust core (`background` domain, over JNI) claims, plans, checks and words every turn, `BackgroundTurn.kt` runs the checked steps and journals them. Messages can't open apps, send or call; a routine may end in one phone task behind an unlocked "Do it". Still open: PC requests while closed, folding the phone-task ask into F4 decisions, removing the Kotlin copies of core decisions. Device checks in TESTS-NEEDED.

### 2. App Atlas: Jarvis gets faster at your life every week
**What it is.** After every phone task the checker passes, record the path (which control was pressed, by resource id or description, and the checked end state) and compile it into a workflow candidate with slots ("send {text} to {contact}", "turn hotspot {on}"). Promote after three verified replays, exactly as taught playbooks are today. Two additions make it work for real apps: **brink replay** (replay at full speed up to the send/pay button, then stop with the real screen showing and ask once) and **self-healing** (on drift, let the operator redo just that step and save a repaired version instead of switching the skill off). Promotion by **shadow mode**: a learned skill predicts what it would do on live runs and only goes live once it matches ("matched you 9 of 10 times").
**Why it matters.** Phone tasks are the slowest, most quota-hungry thing Jarvis does (ARCHITECTURE: "the operator, not chat, is what exhausts the ladder"). This makes the things you do often take about 2 seconds, deterministic and checked, and it's the most convincing kind of "it learns".
**Backed by.** Brain 4, world 1 (biggest bet), moonshot 4 independently; ux added brink replay and visible learning ("Done in 2 s, I've done this 4 times"); brain added self-healing; moonshot added shadow promotion.
**Grounding (verified).** The replay half exists: `WorkflowCore.kt`, `WorkflowRunner.kt`, `memory/demonstration.ts`, and the brain can already call a promoted playbook through the `run_workflow` tool (`tools/definitions/phone.ts:271`). Only *recording* is limited to the Memory view's button (`demonstration.ts:11`). Two real blockers (settled from the code, see Disputes): the operator targets controls by index, not by anchor (ARCHITECTURE line 801), and the compile rules refuse send/pay steps (`core/src/memory.rs:34` `CONSEQUENCE`) and controls that several nodes share or that only have visible text (`demonstration.rs:376`, STATUS line 503). Without changes the Atlas would mostly learn Settings, not WhatsApp.
**Depends on.** F6 (a forward operator trace that records anchors at execution time, plus a "row whose text equals {parameter}" selector).
**Size.** L to XL.
**First step.** Record, for each checker-passed operator run, the acted node's resource id and description at execution time (same privacy rules as `DemoRecorder.kt`: no typed text, no passwords), and report how many past runs would compile. Then a one-tap "make this a playbook" in Memory ▸ Playbooks.
**Status.** *Built 17 Dec 2026, never run on a phone, behind an App Atlas switch that is off by default: learning from checker-passed tasks into slot skills ("send {message} to {contact}"), brink replay on an F4 decision (Send, Share, Post, Reply only; never pay, delete or sign-in, never in a payment app; pressed only if the same app, typed words and contact are still showing), self-healing into a new revision that earns trust again, shadow promotion ("Matched what you did 3 of 3 times", turned on by one tap in Memory), the no-model fast path with "Done in 2 s, I've done this 4 times", per-app counts, and "forget" reaching learned skills (`core/src/memory/atlas.rs`, `memory/atlasSkills.ts`, `WorkflowCore.kt`). Still to do: the Self-test night's Atlas checks.*

### 3. "This": Jarvis sees what you're looking at
**What it is.** When the assistant gesture or "Hey Jarvis" opens the see-through sheet over another app, Jarvis captures that app's screen (accessibility text, plus a screenshot when the screen has little text, like an image-only PDF) and passes it as a labelled untrusted block. "Explain this question", "reply to this saying I'll be late", "add this to my calendar", "translate this", "put this on the TV". A small "Reading: Gmail" chip can be tapped off. The capture becomes a named thing in the conversation, so "now send that summary to Rohan" still knows what "that" is.
**Why it matters.** It's what people actually reach for an assistant for inside another app, and it works in every app from day one with no per-app connector. For a JEE student, "explain this" over a coaching-app question is the killer use.
**Backed by.** Ux 5, world 2, moonshot 5 independently; all four in round 2 top 5. Brain added working memory, world added the screenshot rule for sparse screens.
**Grounding (verified).** `AssistInbox.kt` already opens the sheet over the covered app; the accessibility service has `flagRetrieveInteractiveWindows` set and its snapshot walks every window (`JarvisAccessibilityService.kt:257-280`). One detail the first step must handle: that snapshot puts the active window first and keeps Jarvis's own window when it's the active one, labelling the snapshot with Jarvis's package, so take the capture before the sheet draws or drop Jarvis's windows from it.
**Depends on.** Nothing. Ship it now.
**Size.** M.
**First step.** On an assist press, snapshot the covered app before `setCompact` makes the sheet, attach it behind a "Use what's on screen" chip, and test five "this" phrasings.

### 4. Missions: goals Jarvis works on for days (the JEE flagship)
**What it is.** A first-class object above a single request: objective, success condition, sub-goals, a cadence or a trigger, allowed tools, risk ceiling, budget, and a progress log you can read. Examples: "Track my mock scores from the result emails and tell me weekly which chapters are slipping", "Keep my agenda in sync with the coaching group's timetable messages", "Check OLX every evening for a PS5 under ₹30k near Andheri". It wakes, does one bounded step, checkpoints, and reports, asks, or sleeps. The flagship is a **JEE goal**: revision blocks in the agenda, study mode (DND, timer, "studying till 6" auto-replies), weak-chapter tracking, and worked solutions double-checked by two models before Jarvis trusts them.
**Why it matters.** Real goals span days. This is the jump from assistant to agent, and the most personal version of Jarvis for the year ahead.
**Backed by.** Brain 1 (biggest bet) and 16, moonshot 11; world added real sources (messages, mail, the PC's connectors) and acting through Atlas skills; moonshot added the readable ledger; ux combined it into the "JEE study cockpit".
**Grounding (verified).** `AutonomyTaskStore.kt` already has the row: unused plan field, retry budget, deadline, checkpoints, idempotency key; `AutonomyRecoveryWorker.kt` suspends uncertain work and never replays it. Today a turn ends in at most 6 rounds and a phone task in 7 minutes (`OperatorCore.kt` `HARD_DEADLINE_MS = 420_000L`).
**Depends on.** F1, F2 (plan runner), F3 (event log, for event triggers), F4 (ask from anywhere, or every mission stalls at the first question).
**Size.** XL.
**First step.** A read-only mission kind (web search, read notifications, read calendar) that runs on a daily tick through the native plan runner and reports by notification. Read-only needs no new consent model.
**Status, 2026-12-16:** first slice built, never run on a device: read-only missions over the event log's messages and the calendar (web search cut: the phone has no grounded search of its own), checked once a day with JARVIS closed by `Missions.kt` (its own runner on the task store, beside `PlanRunner`), every decision in the core's `schedule::mission`; device checks in TESTS-NEEDED.

### 5. One Life Log: a single memory, many views
**What it is.** One append-only, native log of what happened (notifications and their senders, calls, arrivals, calendar starts and ends, screen captures from "this", and receipts of Jarvis's own actions), each entry with its source, time and whether it was verified. Everything else becomes a view: "what did I miss" (messages, last 7 days), Today (my effects, today, with Undo), episodes ("what was that café you found Tuesday?"), people cards ("what did I last tell Priya?"), and a Life Graph of people, places and beliefs with provenance and expiry. Forgetting becomes precise: tombstone the events and every view drops them.
**Why it matters.** Today memory is a flat list of strings with keyword top-3 recall, the model sees 12 turns, cleared notifications are gone for good, and the verified history in the journal is read by no prompt.
**Backed by.** All four: brain 2 and 6, moonshot 2 and 3, world 3 and 14, ux 17; brain and world both proposed the merge in round 2.
**Grounding (verified).** `JarvisNotificationListener.kt:104` reads `activeNotifications` only; `memory/store.ts` facts are `string[]` with `keywordRank(…, k = 3)`; `memory/sync.ts` is already a small event log with tombstones. Build the log in Kotlin (Room, beside `AutonomyTaskStore`), not IndexedDB, because native sensors must write while the WebView sleeps.
**Depends on.** F3.
**Size.** L for the log and first views; XL with the full Life Graph.
**First step.** A Room table appended from `onNotificationPosted` (app, conversation, sender, text, time), capped, expiring after 7 days, behind its own switch, plus one `what_did_i_miss` read tool.

### 6. Ask and approve from anywhere (and never be "busy")
**What it is.** One native decision object for every pending yes or question (a send, a call, an operator step that hits a choice like "Priya Shah or Priya Mehta?", a mission question). It's delivered to the surface you're on: the screen, a notification with Send / Edit / Cancel (Edit changes the words inline), spoken through earbuds, a toast on the PC, later the watch. First answer wins. An unanswered decision parks the job instead of silently denying after 90 seconds. Long jobs move to the background so the chat stays free; a conflicting request is queued with a visible "next up" chip instead of dropped.
**Why it matters.** Today a second request is dropped ("Still working on your last request"), an approval times out to deny after 90 s, and the operator can't ask anything, so two Priyas or a changed price kills the task.
**Backed by.** All four: ux 2 and 3, brain 5, world approval router, moonshot "interaction bus".
**Grounding (verified).** `hooks/brain/shared.js:11-12` "dropped, never queued"; `useTaskCenter.js:34` `PROMPT_TIMEOUT_MS = 90_000`; `OperatorCore.kt:1449` "Nobody can answer questions mid-task". Blip's overlay can't hold buttons as it is (`CompanionOverlay.kt:92` `FLAG_NOT_TOUCHABLE`), so questions need a touchable window that's kept out of the operator's screenshots.
**Depends on.** F4.
**Size.** L.
**First step.** A native Send / Cancel notification for the message and call approval, using an action that requires the phone to be unlocked, resolving the same decision the on-screen dialog resolves.

### 7. Pocket Jarvis: hands-free, for real
**What it is.** Run your day with the phone in your pocket. A follow-up window after each spoken reply (no second "Hey Jarvis"), barge-in to cut Jarvis off, a short spoken line the moment a long task starts ("On it, opening Spotify") and at milestones, live captions you can fix ("no, I said Priya"), earbuds as the main surface (wake and capture from the earbud mic, replies in your ear, long-press to talk), and a driving profile when the car's Bluetooth connects. Later, a realtime speech-to-speech "Live" mode for read-only chat.
**Why it matters.** "Hey Jarvis" is the headline, and today each exchange is walkie-talkie: wake, wait, silence, answer, mic closed.
**Backed by.** All four: ux bet and 1, 7, 11, 15; world 5 and 6; moonshot 7; brain 18.
**Grounding (verified).** `useVoice.js` already reopens the mic mid-chain; no Kotlin code reads the audio route today (no `AudioDeviceInfo` anywhere). Earbuds make barge-in much easier because there's little echo, so ship barge-in for earbuds first.
**Depends on.** F4 for voice approvals; speaker verification later before voice can approve sends (SECURITY M2).
**Size.** L, shipped in parts.
**First step.** The follow-up window: after a spoken reply in conversation mode, reopen the mic for 5 seconds and measure how often it catches a real follow-up.
**Status, 2026-12-16.** The follow-up window and the "On it" line are built (quick wins 4 and 5). The earbuds slice is built, not yet run on a phone: the audio route read natively (`AudioRoute.kt`, `poll_audio_route`), the core's `voice` domain deciding what each route allows, barge-in on earbuds and wired headsets (untuned energy onset), an 8 s follow-up after every spoken reply with earbuds in, a driving profile on a car's Bluetooth, and a route chip, all behind an off-by-default switch. Still to do: the earbud mic as the wake source, long-press to talk, live captions you can fix, milestone lines, voice approvals (F4 plus speaker verification) and the Live mode.

### 8. The chief of staff: Jarvis notices what matters
**What it is.** A salience layer over the Life Log that decides, for each event, "tell now", "save for the brief" or "stay quiet", and attaches a ready action. "Your mock test is at 7:00 and your alarm is 7:15. Move it to 6:15?" "Coaching moved to 5 pm, and your 4:30 reminder no longer makes sense." A home that opens on "what happened, what needs me, what's next" instead of fixed starters, a welcome-back catch-up after you've been away, and a commitment tracker ("what did I promise, and to whom?") built from your own approved sends. Every dismissal lowers that kind of nudge.
**Why it matters.** It's the difference between a voice remote and a chief of staff, and it makes every background feature visible in one place.
**Backed by.** All four: moonshot 2, brain 10 and N1 (commitments), world 3, 4 and 13, ux 12 and 17.
**Grounding (verified).** Home has three fixed starters for everyone (`hud/PhoneHome.jsx`); triggers today are time, home Wi-Fi and message senders (`StandingIntents.kt`). There is no location data at all (STATUS: device GPS never works), so "where you usually are" needs new opt-in sources first.
**Depends on.** F3 (log), F1 (a background model call for ranking), and the package-binding fix (see Risks) before message content can drive anything.
**Size.** L (rules first), XL with learned salience.
**First step.** One rule with no model: "an agenda item tomorrow before your first alarm" posts a notification with a "Move alarm" action. *Built 16 Dec 2026 (`AlarmClash.kt`, core `schedule/alarm_clash.rs`): the button adds the earlier alarm in Clock, since Android can't move another app's alarm.* *26 Dec 2026: grown into `Notices.kt` and the core's `notice` domain (ARCHITECTURE §8, "What JARVIS notices"), with four rules, limits and a page. Next: a class moved in one chosen chat.*

### 9. A front brain that plans: typed intent, any language
**What it is.** One cheap first read turns every request into a typed intent: tool groups, request class, risk, entities ("Priya", "this"), language, one-off or mission, which device should do it. Then a typed plan: the chat loop declares its steps up front, uses them to pick tools and a budget, and the completion check ticks each step's "done when" against receipts. You see a three-line plan preview for long tasks and can correct it before it runs.
**Why it matters.** Eight separate English regex systems steer the brain today, so Hinglish or Gujarati requests silently fall off a cliff. A declared plan makes "did every part happen?" a mechanical check and is what missions and the background runner execute.
**Backed by.** Brain 3, 12 and N3; ux 6 and plan preview; moonshot (local model for this job).
**Grounding (verified).** Speech-to-text is forced to English (`platform/stt.ts:204` `language "en"`, `:241` `en-US`); request class and tool groups come from English word lists (`core/src/policy.rs`, `TOOL_GROUPS` cues); `phone_task.consequence` already proves a typed model judgment beats word lists. Reply language should be your setting, not an echo of what you spoke.
**Depends on.** Nothing for the first step; it feeds F2 and the arbiter in idea 6.
**Size.** M to L.
**First step.** Add `groups` and `class` fields to the first forced call and log them next to the regex results for a week, measuring disagreements on real requests.

### 10. Earned trust, with undo and "why did you do that?"
**What it is.** A readable list of what Jarvis may do without asking, earned from your own history and proposed, never adopted, by Jarvis: "You approved all 14 'on my way' messages to Mum; stop asking for those?" Each rule has a scope (action, person, app), a daily cap and an undo window ("Sent to Mum. Undo (10 s)"). An action journal records the inverse of everything Jarvis does ("undo that", "undo everything this morning"). Every turn records what shaped it, so "why did you message Priya Shah?" answers with the default, rule or skill used, and a button to change exactly that. Money, passwords and deletes never become delegable.
**Why it matters.** It turns safety from friction into a relationship, and it's the only way proactive features act without becoming naggy or dangerous.
**Backed by.** All four: moonshot 6, N2 (shadow mode), N3 (undo journal); ux 8 and undo windows; brain 7 (personal defaults) and N5 (provenance); world (trust passport).
**Grounding (verified).** R0 to R3 policy and up-front consent in `OperatorCore.kt`; receipts in `workflow.ts`; but approval is enforced in JavaScript and the bridge trusts the WebView (SECURITY N4). The message and call approval dialog lives in `App.jsx`; `DirectActions.kt:498` only runs after it.
**Depends on.** F4 (native approvals) must land before any "stop asking" rule, or auto-approval widens the N4 hole.
**Size.** L.
**First step.** Record every consent decision (kind, contact, app, yes or no) in a local ledger and show a read-only "What you usually approve" page. No behaviour changes until you turn a row into a rule. *Built 16 Dec 2026 (`memory/approvals.ts`, Memory ▸ Approvals); not yet run on a phone.*

### 11. Jarvis tests Jarvis: the learning flywheel
**What it is.** Overnight while charging, Jarvis runs safe scripted checks on the real phone (torch with read-back, a timer set and cancelled, volume, the TV and PC links, the top Atlas skills against their anchors) and writes evidence in the format `docs/acceptance/` already uses. Real failures become sanitised replay cases (opt-in); a nightly reflection turns failures and corrections into at most three typed lessons; a competence ledger tracks what actually works per app and model and routes by it ("this usually takes me 40 seconds"). A weekly developer report groups failures by cause with the replay case attached.
**Why it matters.** The project's bottleneck is no longer writing features, it's knowing they work. It's also how Jarvis visibly improves week to week, and self-testing doubles as the three verified runs that Atlas skills need to be promoted.
**Backed by.** All four by round 2: moonshot 9 and N4, brain 8, 9 and 17, ux "heals itself, visibly", world nightly home check.
**Grounding (verified).** `docs/TESTS-NEEDED.md` has exactly 195 unchecked items; STATUS has 17 "never run on a device" entries; `brain/replay/fixtures.json` and `scripts/foundation-gate.mjs` exist.
**Depends on.** F1 for overnight model calls; the first step needs nothing.
**Size.** L.
**First step.** A Settings ▸ Advanced "Self-test" button that runs ten checks needing no human and saves a JSON file shaped like `foundation-evidence.json`.
**Status.** *The button is built (13 Dec 2026, F0). The overnight run's first slice is built 16 Dec 2026 (`SelfTestNight.kt`, core `setup.overnight_test` over JNI): off by default, once a night 01:00–05:00 while charging and idle, 15 rows (the volume read-back is the one change, put back; torch, timer, TV and PC links and Atlas skills skipped with why), the last 7 nights kept, a morning notification only on a failure. Not run on a phone yet. Built 21 Dec 2026: the ledger and its scorecard in Tasks, model order and task times from it, Save as a test case, nightly lessons (off by default, each needs a tap), and the lab, which runs the real app on an emulator against a fake internet and a stand-in messenger. None of it has run on a phone. The weekly report is still to do.*

### 12. One assistant across phone, PC and TV
**What it is.** Devices become nodes that advertise what they can do and whether you're near them. The phone borrows the PC's reach one tool at a time (its Gmail, Notion, GitHub, Todoist and Home Assistant connectors) instead of handing it whole tasks. "Continue this on my PC", "send this PDF to my phone", "put this on the TV" with "this" resolved from the screen. One plan can span devices: "download the circular on my PC, then send it to the class group from my phone". Later, MCP on the phone and Google Cast for any TV.
**Why it matters.** The devices are paired and signed but don't cooperate on one goal. This is where Jarvis stops being "an app on my phone" and becomes "my system".
**Backed by.** Brain 15, world 8, 9, 17 and "borrow the PC's reach", moonshot 10.
**Grounding (verified).** PC task protocol v2 with ids and idempotency (`remote/pc/tasks.ts`); there is no MCP code anywhere in the phone's `src/`; the Windows companion already has connectors and an MCP client (per the world scout's read of `jarvis-windows`).
**Depends on.** Idea 9's typed intent (to route by device); the artifact manifest in ECOSYSTEM-PLAN Milestone 2.
**Size.** L to XL.
**First step.** A signed listing of the PC's read-only connector tools and one remote call (search mail) returning data labelled untrusted.
**Status, 2026-12-16:** the first step's phone half is built, never run against a PC; the Windows side is not built. Its contract is `contracts/pc-tools-v1` and [PC-TOOLS.md](PC-TOOLS.md) says what the PC must do (STATUS has the entry).
**Status, 2026-12-17 (phone and PC as one, phone half):** built, never run between devices. Over `contracts/devices-v1` ([DEVICES.md](DEVICES.md)): the node list and the `devices` `status` (reads, asks nothing); "continue this on my PC" (a link or text, "this" resolved from the request, a link on screen, the last shared link or the last reply); "send this to my PC" and "get that file from my PC" by opaque id, checksummed, into Download/JARVIS; a hand-off or file from the PC only as a notification; `device_plan` (at most 6 steps, checked whole in the Rust core first, stopping at the first no). Every act asks on the phone first, behind the switch "Let my phone and PC work together" (off by default). The Windows half is its own branch in `jarvis-windows`.
**Status, 2026-12-17:** Google Cast and "put this on the TV" are built, never run on a device: the phone speaks Cast v2 itself (no Play services), "this" comes from the screen, the last share or a QR code JARVIS made, and every cast asks first (ARCHITECTURE §6a, STATUS, TESTS-NEEDED).
**Status, 2026-12-17 (MCP on the phone):** built, never run on a device or against a real server: the user's own MCP servers over Streamable HTTP, added in Settings ▸ Devices ▸ MCP servers (off by default), one `mcp_tool`, read-only tools run unasked and anything else waits for the device decision. Decisions in the core's `remote::mcp`; device checks in TESTS-NEEDED.
**Status, 2026-12-17 (whole idea, both sides):** every piece named above is built and never run between real devices. The Windows half (pc-tools-v1 server with `gmail.search`, read-only MCP tools and `files.recent`; devices-v1 presence, hand-offs and files both ways; the PC's own `send_to_phone` and `continue_on_phone`, asked about on the PC every time) is on branch `claude/one-assistant-devices` in `jarvis-windows`. Still open: the first runs on a phone, a PC and a TV; casting a file from an earlier plan step; choosing between several paired phones on the PC; Cast volume.

### Also strong, outside the top 12
- **Smart home, verified like the TV** (world 7): Home Assistant from the phone, every action read back from the device. M.
- **A camera that understands** (world 10): "what am I looking at?" through the existing gesture camera pipeline. M.
- **Photo and file memory** (world 14): "find the screenshot of the timetable", captioned overnight. L.
- **Living mini-apps** (moonshot 12): artifacts that can read your agenda through a narrow, revocable grant. L.
- **Show-me-how mode** (ux): the operator runs slowly with Blip pointing, so you learn the phone. M.
- **Calls handled** (world 11), **screen time and focus** (world 15), **voice identity** (moonshot 13), **household roles** (moonshot N5), **skill capsules** (moonshot 14).

---

## Roadmap: what unlocks what

**The foundations**
- **F0. Self-test harness.** A tax on everything below: each item ships with on-device checks.
- **F1. Native model calls.** Native code resolves routes and builds requests itself, with a native quota pacer. Keys are already in Keystore, so this is smaller than the scouts feared.
- **F2. Native plan runner** on the existing task store's unused plan field, with a JNI spike of the Rust core alongside.
- **F3. One native event log** (Room) with source, time, verified flag, and people bound to app plus conversation. *Calls, calendar, arrivals, "This" and "forget" (tombstones) built 17 Dec 2026; not yet run on a phone.*
- **F4. Native decision object** (the approval router), with unlock-required notification actions. Also closes part of SECURITY N4. *Edit, questions during a phone task and one-step OKs for phone tasks on a notification built 17 Dec 2026; not yet run on a phone. Spoken approvals wait on speaker verification (M2); PC approvals need the Windows repo.*
- **F5. Typed intent and plan** on the first forced call.
- **F6. Forward operator trace** (anchors recorded at execution time) and a parameter-text selector.

**What each unlocks**
- F1 + F2 → Background Brain (1), native routines, queued Telegram and PC requests, Missions (4), overnight self-test (11), reflection.
- F3 → Life Log views (5), chief of staff (8), commitments, "what did I miss".
- F4 → never busy and approvals anywhere (6), Pocket Jarvis approvals (7), and earned trust (10), which must come after it.
- F5 → planner and plan preview (9), the resource arbiter for parallel jobs (6), device routing (12).
- F6 → App Atlas (2), compiled routines, self-healing skills, skill capsules.

**In order**
1. **Now (days to 2 weeks):** the quick wins below, "This" (3), the self-test button (F0), and the typed-intent logging (F5 first step). None needs a foundation. *All built by 13 Dec 2026; their device checks are in TESTS-NEEDED.*
2. **Next (weeks):** F1, F3 and F4 in parallel. Ship the first visible wins on each: a native read-only routine, "what did I miss", and the native Send / Cancel notification. *F3's and F4's first wins built 13 Dec 2026 (device checks in TESTS-NEEDED). F1 built 13 Dec 2026 with its first win, a routine's read-only briefing (`ModelPlan.kt`, `RoutineBrief.kt`); not yet run on a phone.*
3. **Then:** F2 (plan runner) and F6 (Atlas traces). Ship compiled routines and the first learned skills. *F2 built 13 Dec 2026 with its first win, compiled routines that run with JARVIS closed (`schedule/plan.rs`, `PlanRunner.kt`), and the JNI spike (`core_jni.rs`, `RustCore.kt`: the core's plan reader answers natively, 8 µs warm on a host build); not yet run on a phone.* *F6 built 13 Dec 2026 with App Atlas's first step: forward traces of checker-passed tasks (off by default), a count of how many could compile, a one-tap "Make playbook" in Memory ▸ Playbooks, and the "row whose text equals {parameter}" selector (`OperatorTrace.kt`, `memory/operatorTraces.ts`); not yet run on a phone. Brink replay, self-healing and shadow promotion followed on 17 Dec 2026 (see idea 2).*
4. **After that:** Missions with the JEE goal as the flagship, the chief of staff, the full Pocket Jarvis, earned trust. *Missions' first slice built 16 Dec 2026: read-only, daily, with JARVIS closed (`Missions.kt`, `schedule/mission.rs`); not yet run on a phone.*
5. **Later:** the Life Graph, one assistant across devices, the Rust core moved fully native, a local model as an optional speed-up, mini-apps, household roles.

---

## Quick wins (bugs and small fixes the scouts found)

**Status, 2026-12-12:** all fifteen are built (7 only in its small form: an unanswered approval is no longer a
refusal; parking one to answer later waits for F4). None has run on a device yet: STATUS.md has what each does and
what's open, TESTS-NEEDED.md the checks.

1. **Reminders that ring on a later day.** `brain/tools/handlers/schedule.ts:232` says "Nothing will ring for this reminder", yet `RoutineAlarms.kt` already sets exact alarms that survive reboot. S to M. Do first.
2. **Bind message triggers to the app.** `StandingIntents.kt:124` accepts a message notification from any app and takes the sender from the title, so any app can post one titled "Mum". `WhatsAppInbox.kt:121` already checks the package. S. Security, and every proactive idea depends on it.
3. **Remember which Priya you meant.** `DirectMatch.pickContact` asks every time two contacts match equally; store the answer and offer it first ("as usual"). S.
4. **Follow-up listening window** after spoken replies in conversation mode. S to M.
5. **A spoken line when a long task starts**, built from the tool's own typed goal. S.
6. **Safe direct commands bypass the busy lock**: torch, volume, DND, timers yes; `lock_screen`, `navigate`, `play` and opening apps no, because they take over the screen the operator is driving (`DirectActions.kt:169-171`). S.
7. **Park approvals instead of denying after 90 seconds** (`useTaskCenter.js:34`). S.
8. **Plain-language failures with one fix button** instead of "The request ended without a confirmed result" (`publicChatError`). M.
9. **Undo for direct commands**: store the previous value of volume, brightness, DND, ringer. S to M.
10. **A Quick Settings tile** ("Talk to Jarvis"); there's no `TileService` or widget in the manifest today. S.
11. **"Languages I speak" setting** that stops forcing English in speech-to-text, with a Roman-script hint so the Hinglish direct commands still match. Pair with the typed class (F5) or transcripts improve while behaviour doesn't. S to M.
12. **Notification actions by voice**: "mark the class group as read", "archive that email", using Android's typed semantic actions; the listener already presses other apps' actions safely. S to M.
13. **"Remember this phrasing?" chip** after the first time a phrasing maps to one direct command (today it waits for two identical answers, `CONFIRMATIONS = 2`). S.
14. **Show the operator's existing plan** on the task card (it already rides on its first command). S.
15. **Housekeeping:** the WhatsApp-only contacts fix is still on branch `claude/modest-ptolemy-ko44ab`, unmerged.

---

## Risks and safety issues the scouts raised

- **Spoofable message triggers.** Any app can post a notification titled "Mum" (`StandingIntents.kt:124-147`). Rule for every proactive idea: bind people to app package plus conversation, let message content trigger reads and nudges but never effects, and run delegated effects only for requests you made.
- **Approvals live in JavaScript (SECURITY N4).** Move the decision native (F4) before any auto-approval or earned-trust rule.
- **Anyone in earshot can command Jarvis (SECURITY M2).** Lock-screen sends must require an unlocked phone; voice approvals of sends wait for speaker verification, which needs its own model and enrolment (the wake word's pre-roll is a ring buffer that isn't stored).
- **Live voice sits outside the receipt checks.** A realtime speech session must stay read-only; anything that changes state hands off to the normal turn and comes back as a receipt.
- **Shared skills are a supply-chain risk** on the most privileged service on the phone (accessibility). Imported skills must re-earn three local runs and stay at R0 or R1 until they do.
- **Parallel jobs can collide.** Running a second request beside a phone task needs a small arbiter for screen, audio, TV, PC and quota.
- **Remote owner commands over Telegram** must be approved on a device you hold, never with a code typed into the chat.
- **Screen context and the life log are private by nature.** Opt-in per source, expiry, untrusted-data labelling, password fields filtered, and blocked screens (banking apps that forbid capture) reported plainly as blank.
- **Background jobs lose their routes** when Android restarts the app (`OvernightDigest.kt:149` "lost"). F1 fixes it (13 Dec 2026: the job and its routes now survive a restart; not yet checked on a phone).
- **Verification debt.** 195 open device checks and 17 never-run features. Every new surface adds more, which is why F0 is a tax, not an option.
- **Quota.** A model council triples calls; keep it to checkable maths answers, off-peak.

---

## Disputes settled from the code

1. **Is `embedding_model.onnx` a text model to reuse?** No. It's the wake word's audio embedding (`WakeWordManager.kt:134`). Ux, world and moonshot were right; brain's round-1 grounding was wrong. ONNX Runtime 1.22 is shipped, so a text classifier is possible, but it's a new model.
2. **Can the Atlas be mined from the existing task journal?** No. Journal events store only typed checkpoint JSON, "Never raw UI text" (`AutonomyTaskStore.kt:78-89`), and the operator targets by index. Brain's round-2 challenge was right; world's first step (and brain's own round-1 wording) were wrong. A forward trace is needed.
3. **Can the Atlas learn send, order and book flows?** Not under today's rules: send, pay, share, sign-in steps are refused (`core/src/memory.rs:34`, `demonstration.rs:366`), as are controls several nodes share (`:376`) and text-only controls. Ux was right; brink replay plus a parameter-text selector fixes it.
4. **Are learned workflows callable by the model?** Yes. World said they're "not a model tool"; in fact `run_workflow` is a model tool (`tools/definitions/phone.ts:271`). Only *recording* is button-only (`demonstration.ts:11`). The Atlas needs a reviewed change to recording, not to running.
5. **Does "this" read the sheet instead of the app?** Partly. The snapshot walks all windows (`flagRetrieveInteractiveWindows` is set), but puts the active window first, keeps Jarvis's own window when it's active, and labels the snapshot with its package (`JarvisAccessibilityService.kt:257-280`). Ux's warning is right in effect; the fix is small.
6. **Does native code hold the keys?** Yes, already. Provider keys are Keystore-encrypted natively (`SecureSecretStore.kt`, SECURITY H2 "Closed", `PhonePlugin.kt:1356` `configSecretSet`). Moonshot overstated the gap. World was right about the real blocker: requests are built by each provider's `wire()` in TypeScript (the core's `routing/wire.rs` is unrelated: it's JavaScript number semantics). So F1 is "move request building and pacing native", not "move keys".
7. **Can Blip's bubble hold question buttons?** Not as built: `CompanionOverlay.kt:92` sets `FLAG_NOT_TOUCHABLE` on purpose. Ux was right.
8. **Where is the message approval dialog?** In `App.jsx`; `DirectActions.kt` runs only after approval (line 498). Ux corrected moonshot correctly.
9. **Does the phone have a local model path?** No. The `"local"` kind throws on Android (`providers/index.ts:97-98`), and the plugin carries MediaPipe `tasks-vision` only. Moonshot's round-2 correction was right; brain overstated.
10. **Can voice identity reuse the pre-roll audio?** No. `WakePreRoll.kt` is a ring buffer handed over once per command and not kept. World was right.
11. **Can replies be spoken as they generate?** Not today: replies arrive as a forced tool call, and streaming was decided against on 2026-11-30 (ARCHITECTURE line 356). Ux withdrew its own idea correctly.
12. **Port the whole turn loop native first, or a plan runner?** Plan runner first. Brain, ux and world all argued this; moonshot's own first step (a JNI spike) is compatible. A full port would fork the brain a third time (Python desktop, TypeScript phone, native phone).
13. **Is Gemini Nano available on the test phone?** Not settleable from code. STATUS line 11 confirms the test phone is a budget Samsung SM-E156B, so treat any on-device model as an optional accelerator, not a foundation.

## Challenged and dropped

- **Speak from the first sentence while the reply streams** (ux 1a): dropped; replies don't stream. Kept the follow-up window, barge-in and a spoken intent line instead.
- **Reuse the shipped ONNX model** for a text classifier (brain 12) or voice identity (moonshot 13): dropped as stated; both need new models.
- **Mine the Atlas from saved journals** (world 1 first step): dropped; nothing to compile.
- **On-device LLM as a foundation** (brain 14, moonshot 8): demoted to an optional accelerator on phones that have it.
- **A full Wear OS app** (world 12): deferred; STOP and approve on the ongoing notification already reach the watch.
- **Telegram owner tier with a code typed in the chat** (world 16): dropped; approve on a held device.
- **"Answer in the language spoken"** (ux 6): changed; reply language is your setting.
- **All direct commands run mid-task** (ux 2): narrowed to ones that don't take over the screen.
- **Lock-screen Send for anyone holding the phone** (ux 3): changed to unlock-required.
- **Model council for all hard questions** (brain 13): narrowed to checkable maths answers, off-peak.
- **A community atlas that runs on import** (world 1): dropped; imports re-earn trust locally.
- **"Where you usually are at this hour"** (brain 10): no data source exists; needs opt-in context sources first.
- **Big-bang native rewrite of the turn loop as step one** (moonshot 1 as written): replaced by the staged plan runner.

---

*Sources: the council's round 1 and round 2 files (`jarvis-ideas/`, not in this repository)
and this repository at c67d35e. Scout idea numbers in "Backed by" refer to those files.*
