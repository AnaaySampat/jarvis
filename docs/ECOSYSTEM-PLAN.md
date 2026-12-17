# JARVIS ecosystem maturity plan

**Status:** this is a plan, not a description of the app. Milestone 1 code is in the app, with
task cards, health and diagnostics behind Settings → Advanced → Ecosystem Health → Foundation preview
(off by default). Its [acceptance gate](acceptance/FOUNDATION.md) is closed: no live runs are
recorded. Milestones 2–4 are not built; only their shared contract schemas exist, in
`contracts/ecosystem-v1/`. [MASTERPLAN.md](MASTERPLAN.md) (12 Dec 2026) ranks the ideas for the
next few months; several are Milestone 2 and 3 work seen from another side, and it notes where.

## 1. Outcome and agreed approach

Make JARVIS dependable for you and a small beta group, then expand its everyday-work capabilities through gated releases.

The agreed behavior is:

- Prefer the PC when it is connected and can perform the task.
- Otherwise execute supported work on the phone, including background execution.
- Complete portable steps even when Windows-only steps are unavailable; preserve and explain the remaining work.
- Support Google email and calendar first.
- Scheduled workflows may read authorized sources, prepare local outputs, and notify. External writes and interactive actions retain their approval requirements.
- Deliver both workflow packages: capture/meeting preparation/follow-ups, followed by research/documents/spreadsheets.

Keep the existing Android native operator, Windows backend, device authentication, and model-provider choices. Develop against both repositories without replacing their execution engines.

## 2. Delivery sequence

### Milestone 1 — Dependable foundation

**Establish the baseline.** Record the current build, configuration, supported devices, and results for five existing workflows:

1. Voice or typed request → direct phone action.
2. Reminder/calendar request → verified saved result.
3. Research request → sourced answer.
4. Phone request → PC task → result returned.
5. Saved routine → individual step results, including unavailable devices.

Turn these into repeatable acceptance scenarios. Separate deterministic regression tests from live model and device evaluations.

**Improve task recovery and visibility.**

- Extend the existing Tasks view to include conversation workflows alongside phone and PC tasks.
- Present **Queued, Running, Needs you, Completed, Partially completed, Failed, and Cancelled** consistently.
- Show the executing device, completed work, remaining work, last update, and recovery action.
- Reconcile interrupted operations before continuing. Never automatically repeat an operation whose external effect is uncertain.
- Keep STOP available during execution and ensure cancellation cannot affect subsequent tasks.

**Add Ecosystem Health.**

Show connection status, installed versions, compatibility, permission problems, provider availability, connector health, and background-execution readiness. Each actionable problem gets a focused repair action.

Diagnostic exports contain versions, timings, error categories, and opaque task identifiers. Exclude credentials, message bodies, screenshots, document contents, and raw prompts by default.

**Strengthen release checks.**

- Android: typecheck, lint, TypeScript tests, Kotlin unit tests, APK compilation, and instrumented persistence/migration tests.
- Windows: retain frontend, Rust, and backend checks; add shared protocol fixtures and integration tests.
- Test upgrades without deleting settings, memories, paired identities, routines, or unfinished work.
- Add plain-language permission disclosures and verify acceptance, refusal, and revocation behavior.

**Exit gate:** the foundation acceptance suite meets the reliability criteria below. New daily-work features begin only after this gate passes.

### Milestone 2 — Continuous work across devices

**Add capability-aware routing.**

Each device advertises supported operations, available connections, required permissions, and supported contract versions. Route using observed capability and readiness, rather than model guesses about which device can help.

**Make results portable.**

Add shared task summaries, project references, and downloadable generated files. The phone must be able to open a document produced by Windows; a Windows filesystem path alone is insufficient.

**Implement native phone background execution.**

Add a bounded Kotlin runner for portable workflows: source reading, research, synthesis, local document creation, and notifications. Reuse native provider clients, persistence, cancellation, and verification components where possible.

The TypeScript dispatcher starts and observes these jobs through the existing phone bridge. The runner must not depend on a live WebView.

Use WorkManager for durable scheduled execution and checkpointed steps; provide progress and cancellation notifications for active work. Surface OS delays honestly. Android background scheduling and quotas prevent a guarantee of uninterrupted or exact-time execution. [Android background-work guidance](https://developer.android.com/develop/background-work/background-tasks/persistent).

**Add portable Google connections.**

- Implement Google authorization on both platforms using their supported system-browser/native flows.
- Begin with Gmail read access and calendar read access.
- Keep credentials in each platform’s secure storage; never synchronize tokens as ordinary application data.
- Retain existing Windows email connections.
- Phone fallback requires authorization on the phone; missing access appears as a specific setup requirement.
- Draft replies remain local until the user explicitly chooses an external action.

*Phone plan, drafted 2026-11-30 (not built):*

- **Calendar first, through the phone's own calendar.** Google Calendar events synced to the
  phone are in Android's Calendar Provider, which the calendar tool already reads and writes
  with no Google sign-in. What's missing is a device run with the permission granted (an open
  item in STATUS). A Calendar API connector is only worth adding if that falls short.
- **Gmail through the Gmail API, read-only first** (`gmail.readonly`, a restricted scope).
  Bring-your-own OAuth client, like the API keys: each user makes their own Google Cloud
  client and stays its test user, which Google exempts from restricted-scope verification
  and the yearly security assessment (CASA) that one shared published client would need.
  Testing-mode sign-ins are widely reported to expire after 7 days (weekly re-sign-in);
  confirm against Google's current OAuth docs before building.
- **Sign-in in the system browser** (Custom Tabs) with PKCE and a redirect back into the app,
  in Kotlin behind new bridge commands (sign in, sign out, get a token). Tokens go in the
  Android Keystore like provider secrets and are never synced to the PC. `connect-src` gains
  `gmail.googleapis.com` and `www.googleapis.com`.
- **Tools:** search mail, list recent, read one. Email bodies are written by strangers: they
  arrive labelled as untrusted data (as attached files do) and get a SECURITY.md entry.
  Sending stays behind the existing approval; drafts stay local.
- **Where it shows:** a Connections page (from the home bar's + or ☰) listing PC, TV,
  WhatsApp, Calendar and Gmail with their state and setup. No per-chat on/off switches.
- **Order:** this is Milestone 2, after Milestone 1's gate, which is still closed. The
  calendar device run can happen any time.

**Exit gate:** identical portable workflows succeed with the PC connected and with it unavailable; task interruption cannot cause duplicate external actions.

### Milestone 3 — Capture, meeting preparation, and follow-up

**Expand Share to JARVIS.**

Accept text, URLs, images, and PDFs through Android sharing. Preserve the existing TV action for supported media links.

Offer five explicit actions: summarize, extract tasks, draft a reply, create a reminder, and save to a project. Preview proposed reminders and external changes before committing them.

**Introduce Today.**

Combine upcoming calendar events, saved follow-ups, prepared drafts, and tasks needing attention. Every item links to its source and has a useful action. Show stale or unavailable sources explicitly.

Refresh on opening Today and through user-enabled background refresh; avoid continuous polling.

**Ship meeting preparation.**

For a selected event, gather relevant email, attached project material, previous decisions, and outstanding commitments. Produce a brief containing context, talking points, questions, and source links.

Afterward, accept typed notes or a voice memo and prepare action items and a follow-up draft. Recording meetings automatically is outside this milestone.

**Add reusable workflow creation.**

Let users save a successful workflow with named inputs, selected sources, output format, and optional schedule. Keep existing imported skills as instructions; a skill must not silently become an executable automation.

**Exit gate:** the full capture → preparation → review → reminder/follow-up journey passes on both execution routes.

### Milestone 4 — Projects, research, and deliverables

**Add project workspaces.**

Store project instructions, selected documents, sources, decisions, tasks, and generated outputs together. Users explicitly associate content with a project; unrelated private content is not added automatically.

**Improve research completion.**

Preserve source URLs and relevant evidence through research, comparison, synthesis, and export. Distinguish unavailable sources and unsupported claims from verified findings.

**Produce usable files.**

Support text, Markdown, PDF, DOCX, CSV, and XLSX inputs within documented limits. Produce Markdown/PDF/DOCX reports and CSV/XLSX tables.

For the initial version, document output supports headings, paragraphs, lists, and tables; spreadsheets support typed cells, basic formatting, and supported formulas. Advanced presentations, macros, and arbitrary template fidelity are deferred.

Generate files from validated structured content, then verify they can be reopened. The phone supports the same basic report/table outputs; an unsupported requested format must be reported rather than silently substituted.

**Exit gate:** users can compare provided material, inspect supporting evidence, and open/edit the resulting report or spreadsheet from either device.

## 3. Shared interfaces and execution rules

**Shared contracts.** Add versioned JSON schemas and golden fixtures for capability descriptions, portable work requests, task summaries, artifact manifests, and workflow templates. Keep the canonical contract bundle in the Android repository and vendor a version-pinned copy into Windows; CI verifies matching versions and fixture behavior. A second bundle, `contracts/pc-tools-v1`, covers the PC lending the phone its read-only connector tools (MASTERPLAN idea 12; [PC-TOOLS.md](PC-TOOLS.md)); its phone half is built, its Windows half is not.

**Protocol evolution.** Extend the existing signed task protocol through negotiated capabilities. Preserve current task IDs, idempotency keys, event cursors, and verified completion results. Older compatible clients retain existing functionality; new features remain unavailable until both peers support them.

**Routing rule.** At task start, use the PC only when authenticated, responsive, and capable of the required work. Otherwise use the phone. Honor requests naming a particular device. Show the execution choice in the task card.

**Execution ownership.** Once an executor accepts a task, connection loss does not trigger a second execution elsewhere. Reconnect and inspect its recorded status. Safe portable work can continue on another device only after the prior execution is reconciled or explicitly stopped.

**Schedules.** New portable schedules are owned by the phone, which selects the executor when they become due. Windows-only schedules remain PC-owned. Each occurrence has a stable identifier to prevent duplicate runs. Existing routines retain their current ownership and behavior.

**Storage.** Persist portable phone jobs and checkpoints in Room; retain Windows’ SQLite journal. Migrate existing Android conversation checkpoints transactionally, retaining the original data until migration succeeds. Preserve completed outputs and unresolved work across updates.

**Artifacts.** Register files by opaque artifact ID, with filename, media type, size, checksum, producing task, and owning device. Transfer only authorized registered files over the existing TLS or verified Tailscale transport. Support interrupted downloads and checksum verification; reject arbitrary path requests.

**Project synchronization.** Synchronize selected project metadata and attachments over the paired connection. Preserve deletions and surface conflicting edits for selection. Do not silently merge conflicting instructions or overwrite files.

## 4. Validation and release gates

Every milestone includes automated checks, device acceptance evidence, and updated feature-status documentation.

| Area | Required scenarios |
|---|---|
| Routing | PC available, offline, incompatible, missing a connector, and explicitly selected by the user. |
| Recovery | App backgrounding, screen lock, process death, reboot, network switching, and disconnect immediately after an action. |
| Correctness | Duplicate submissions, delayed/reordered events, partial completion, missing evidence, and malformed model responses. |
| Access | Denied/revoked permissions, expired Google authorization, wrong account, disconnected folders, and unavailable sources. |
| Scheduling | Duplicate triggers, time-zone changes, delayed Android execution, cancellation, and missed execution windows. |
| Files | Interrupted transfer, checksum mismatch, unsupported format, insufficient storage, and reopening every generated format. |
| Updates | Fresh installation, upgrade from the current release, preserved pairing/data, and current/previous-version interoperability. |

Proposed beta promotion criteria:

- At least **100 live supported-workflow runs**, distributed across the five foundation workflows.
- At least **95% completion overall**, with no workflow below **90%**.
- Zero observed duplicate external actions, unauthorized actions, data-loss regressions, or false success claims.
- Progress acknowledgement within two seconds for at least 95% of requests.
- STOP prevents dispatch of additional steps within two seconds; already-started external operations are reconciled and reported.
- Battery measurements recorded separately with wake-word listening enabled and disabled; no unexplained regression exceeding one battery percentage point over matched eight-hour runs.
- Validation on the existing Samsung phone and Windows setup, plus a second Android handset before expanding the beta.

Track live model quality separately from scripted tests. Capture elapsed time, tool count, intervention count, execution device, and failure category. Provider cost remains unknown when usage data is unavailable.

## 5. Rollout and boundaries

- Implement each milestone through small, reviewable changes across the two repositories, preserving existing uncommitted work.
- Release features behind explicit beta flags until their milestone gate passes.
- Provide stable and beta update channels, compatible-version information, retained installers, and migration backups. Use forward fixes when a schema downgrade would be unsafe.
- Run a two-week daily-use pilot after the foundation gate; use reported failures to prioritize subsequent fixes.
- Keep bring-your-own model keys and existing pairing. No hosted execution service or new account system is included.
- Preserve current TV and WhatsApp functionality and cover it with regression smoke tests; expand neither during this program.
- Google developer configuration, account consent, signing credentials, and additional test hardware are external prerequisites. Their absence leaves the relevant acceptance gate incomplete.
- Installation acceptance and distribution reviews are tracked separately from code quality. Preserve the currently submitted APK while its review is pending.
- Publish each milestone’s tested capabilities, known limitations, and acceptance results. Progress is determined by passing these gates rather than a fixed calendar deadline.

## 6. Candidates borrowed from OpenClaw

**All six built 2026-12-11, at the developer's request, and none yet run on a device**
(STATUS; the checks are in TESTS-NEEDED). Where each landed is noted after it; the design
is in ARCHITECTURE. They sit outside the foundation milestones above and their gate.

OpenClaw (the open-source personal agent that inspired JARVIS) was read end to end for ideas
worth taking. Its shape differs at the root: a Gateway process on a computer is the brain,
and its phone apps are companion *nodes* that need that Gateway; JARVIS runs its whole brain
on the phone. That is JARVIS's main reach advantage (nothing to host, no computer needed)
and nothing below changes it. In order of value for the cost:

1. **Standing intents.** "Next time I'm at the pharmacy, remind me about the prescription";
   "when Mum messages, tell me to ask about Sunday". OpenClaw matches them by rule, with no
   model call, a cooldown (24 h), a fire limit (3) and an expiry (90 days). The matcher is a
   pure decision and belongs in the Rust core next to `schedule/`; the triggers JARVIS
   already sees (arrival at a place, a WhatsApp notification, a routine) feed it.
   *Built:* core `schedule::intents`, `manage_standing_reminder`, `StandingIntents.kt`.
   Places are home only (the Wi-Fi `ArrivalWatcher` knows); messages come from known
   messaging and email apps (`MESSAGE_APPS`, since 2026-12-12; any app's before).
2. **A one-tap setup check ("doctor").** OpenClaw's `doctor` finds and fixes broken
   configuration. JARVIS has the pieces (the home's "Needs you" rows, Ecosystem Health,
   key checks); one "Check my setup" that walks them and offers each fix would cut the
   support questions a larger audience brings. *Built:* Settings ▸ Check my setup, core
   `setup`.
3. **A graded repeat-call guard.** OpenClaw notes the third identical tool call to the
   model and blocks the twentieth. JARVIS has `stuckOnRepeat` and the duplicate-effect
   guard; a graded ladder with a note to the model first is a small addition, and
   `turn/state.ts`'s helpers are already on the Rust candidate list. *Built:* core
   `tools::repeat`; JARVIS notes from the third and refuses from the sixth (its turns are
   far shorter than OpenClaw's).
4. **An editable "about me" and personality.** OpenClaw's `USER.md` / `SOUL.md` are plain
   files the user edits to shape the assistant. A Settings card for both, stored with the
   keyword memory and quoted into the prompt like imported skills, gives people a sense of
   ownership at almost no cost. *Built:* Settings ▸ About you, core `memory::profile`.
5. **Memory consolidation.** OpenClaw "dreams": a scheduled pass folds daily notes into
   durable memory. JARVIS's `memory/digest.ts` could run while the phone charges overnight.
   *Built:* `memory/overnight.ts` and `OvernightDigest.kt`.
6. **More channels.** JARVIS already answers listed WhatsApp contacts from notifications
   (`WhatsAppInbox.kt`). Telegram (a bot over HTTPS long-polling) is the next most-asked
   channel, but it needs a native poller: a paused WebView can't hold the connection.
   *Built:* `TelegramBot.kt` with the user's own bot; WhatsApp itself is unchanged.

**Not worth taking:** the Gateway itself (it would make JARVIS need a computer), a plugin
runtime that loads third-party code (JARVIS's reviewed, disabled-until-enabled skills are the
safer model), and OpenClaw's per-channel servers.

**Taken already:** a polished start (the boot screen's honest systems check) and a mascot
whose mood follows what really happened (Blip; ARCHITECTURE §8).
