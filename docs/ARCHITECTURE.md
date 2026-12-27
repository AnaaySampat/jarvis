# Architecture

How the Android app is put together, and the rules that keep it from turning into a mess.
For what works right now see [STATUS.md](STATUS.md); for the threat model see
[SECURITY.md](SECURITY.md). Paths below are relative to `jarvis-studio-gui/` unless noted.
Section numbers are cited by `CLAUDE.md` and code comments, so keep them stable.

---

## The 30-second version

```
  React HUD (src/)                        ← what you see
        │  useAssistant → useBrain
  TypeScript brain (src/brain/)           ← the effects: network, storage, timers, turn loop
        │  coreCall("<domain>.<fn>") ──────→ Rust core (core/, WebAssembly) ← the decisions (§10)
        │  invoke("plugin:phone|…")
  Rust shell (src-tauri/)                 ← the app process, desktop bits compiled out
        │  run_mobile_plugin("…")
  Kotlin plugin (tauri-plugin-phone/)     ← accessibility and the operator loop, wake word,
                                             camera gestures, Keystore, task journal,
                                             updater, TTS, calendar, files
```

Four layers, one path between each. Adding a *second* path is the thing that breaks this app.
The Rust core is not a fifth layer with its own effects: it is the brain's pure half, reached
only through `src/brain/core.ts` (§10).

---

## 1. The brain lives in TypeScript, not Python

On Windows the brain is a Python process behind a WebSocket. On Android it is ported to
`src/brain/` and called directly from React. The seam is `src/hooks/useAssistant.js`: it
picks `useBrain` on native Android and in the browser preview, or `useWebSocket` (Python
backend) in a native desktop build, once at module load, and returns one stable hook.
`utils/assistantRuntime.js` decides from runtime identity, never window width or touch
hardware (`isMobileViewport.js` is only a layout helper). `useBrain.js` mirrors
`useWebSocket`'s shape (it composes per-domain hooks in `hooks/brain/`), so `App.jsx` and the HUD don't know which is behind them.

`reference/python-backend-spec/` (local-only, gitignored) is a read-only copy of the
Python backend: the porting blueprint, never edited, imported or shipped.
[src/brain/README.md](../jarvis-studio-gui/src/brain/README.md) has the file-by-file map.

| Area | Files | Notes |
|---|---|---|
| Turn loop | `index.ts` (+ `requests/`), `loop.ts` (+ `turn/`), `ask.ts`, `orchestration.ts`, `completion.ts` | Observe→act orchestration (§3) |
| Config | `config.ts`, `resolveConfig.ts`, `configSecrets.ts` | Preferred provider/model; secrets live in the Keystore (§5) |
| Route ladder | `routes.ts`, `quota.ts`, `modelPolicy.ts`, `modelCatalog.ts`, `modelRanker.ts`, `modelRemap.ts` | What is actually tried, in what order (§2) |
| Providers | `providers/` | Gemini/Vertex, OpenAI-compatible (Groq and pooled), model discovery |
| Tools | `tools/{registry,dispatch,validation,operations,availability,http}.ts` | One advertisement point, one execution point (§3) |
| Recovery and activity | `workflow.ts`, `recovery.ts`, `toolActivity.ts`, `chatActivityStore.ts`, `toolMetrics.ts` | Journal, saved-task continuation, chat tool rows (§3) |
| Phone operator | `operator/controller.ts` → Kotlin `OperatorCore.kt` / `NativeOperator.kt` | The loop is native (§4) |
| Native bridge | `platform/*.ts` | JS side of the Kotlin plugin (§5) |
| Remote PC | `remote/pc.ts`, `remote/webrtcScreen.ts` | Pairs to the Windows app (§6) |
| TV | `remote/tv.ts`, `remote/tvSight.ts` → Kotlin `TvAdb.kt` | Android TV over network ADB (§6a) |
| Memory | `memory/` | Three separate stores (§7) |
| Scheduling | `schedule/{store,reminderTime,routines,intents}.ts` → Kotlin `RoutineAlarms.kt`, `StandingIntents.kt` | Reminders, alarms, timers, routines, standing reminders (§5) |
| Channels | `hooks/brain/useWhatsApp.js`, `useTelegram.js` → Kotlin `WhatsAppInbox.kt`, `TelegramBot.kt` | Commands from other accounts, as limited turns (§3) |
| Setup check | `setupCheck.ts` → core `setup` | Every finding with its fix (§8) |
| Hands-free with earbuds | `handsFree.ts` → core `voice`, `platform/bargeIn.ts`, `hooks/brain/useHandsFree.js` → Kotlin `AudioRoute.kt` | The audio route, barge-in, the driving profile (§5 STT and TTS) |

Without an AI key the app can still be explored locally (`hooks/useLocalExploration.js`);
reading, steps and manual activity controls don't need a model.

---

## 2. One answer can take several routes

`resolveConfig.ts` decides the *preferred* provider and model. `routes.ts` decides what to
try when that isn't available, and `quota.ts` remembers across turns which routes are
spent. Free tiers run out, so one provider plus one fallback is not enough; several keys
and providers give many routes.

`quota.ts` reads `x-ratelimit-*` headers to know a route is spent before wasting a call,
benches failed routes on an escalating ladder (2m → 10m → 1h → a day) and persists it. A
failure with no quota signal (timeout, 5xx) gets its own short ladder, 20s → 2m → 10m for
repeats within 30 minutes, reset by any success, so a slow route is never quarantined for
a day. A rejected key (401, 403, or Google's 400 `API_KEY_INVALID`: `is_key_rejected`)
parks its route for the day and the reply says to check the keys. It mirrors the desktop's `llm/quota.py`; the phone currently leads (per-minute
windows and the transient ladder).

`modelPolicy.ts` classes a *request* as dumb / smart / very-smart (and a model id as
image or not); Auto mode uses it to send greetings to a cheap model.

### Smart routing: `modelCatalog.ts` + `modelRanker.ts`

Ported from the desktop (`llm/model_catalog.py`, `llm/model_ranker.py`); **keep the
`KNOWN` tables identical**. Model discovery (`providers/models.ts` for
Vertex/Gemini/Groq, `providers/catalog.ts` for pooled providers) feeds
`recordDiscovered()`, which ranks each reachable (provider, model) by the catalog's
intelligence index. Unknown models go to a search-grounded Gemini estimate
(`estimateUnknown()`) **only when the user presses Re-rank**, because it spends the quota
chat and phone tasks share. There is no ungrounded fallback (it produced garbage); without
a Gemini key an unknown model gets a low default score. Tiers (fast / mid / flagship) come
from rules, never the model. The store is `jarvis.ranking.v2`.

**Grounded calls use Gemini 2.5 Flash / Flash-Lite only** (`GROUNDING_MODELS` in
`tools/http.ts`, shared by `web_search` and the estimate): at the last check (2026-09-27)
3.x models had no free-tier search grounding. `web_search` walks both models × every
Gemini key and skips benched routes without benching any itself (a grounding limit isn't
the chat quota). An optional Tavily key (Settings ▸ Models and keys, held in
the Keystore) is tried only when grounding can't answer, then an optional Keenable key. Neither is a chat route.

`routesFor()` maps request class to tier (dumb→fast, smart→mid, very-smart→flagship) and
puts the ranked ladder first: that tier best-first, then stronger, then weaker. Pooled
providers (OpenRouter/NVIDIA/Mistral) never enter the ranked part (they stay tail
fallbacks) and nothing scoring below 3 is routed to. The built-in Gemini/Groq picks remain
as the tail, for before the first ranking or a failed listing. Removing a key re-runs
discovery, which clears its models (`[]`); a failed listing keeps them (`null`).

**The user's choice scopes the ladder** (`BrainConfig.providerScope`, Settings ▸ Models and keys):
`"auto"` or one keyed provider. It is separate from `tier`, the Google endpoint
`GeminiProvider` talks to. Auto + Auto → the whole ranking; provider X + Auto → X's best,
then (fallback on) the rest; a specific model → that model, X's others, then the rest.
With fallback off the ladder never leaves the chosen model or provider (keys still
rotate). The picker lists `sysInfo.reachable_models`, grouped by provider.

**Tool support is only turned off by evidence.** A 400 saying tool/function calling is not
supported or enabled (`ask.ts` `rejectsTools`) calls `markNoTools()`, which survives
re-ranking. Any other 400 that merely mentions tools is about that one request. The native
operator sends no tools, so it asks `usableRoutes(cfg, "dumb", false)`.

**What failed here goes behind what didn't.** `routesFor` ends by asking the core's
`proof.order_routes` for the order, from this phone's own ledger (§7, store 4) and the
lessons the user turned on. Only the ranked stretch at the front can move: a model the user
picked stays first, the tail and the pooled providers stay last, nothing is dropped, and no
model is asked anything. A phone task is judged on phone tasks in the app its goal names; a
chat turn on every tool its models chose, since which it will choose isn't known yet.

### Every pinned model id is a time bomb: `modelRemap.ts`

Google retires Gemini ids on a schedule, and a 404 on a pinned id benches it for a day and
dumps all traffic on the next provider, which then looks like a rate-limit problem. So:

- `errorClass.retiredModelReplacement()` reads the replacement out of Google's own 404.
- `ask.benchRoute()` records it with `modelRemap.recordRemap()`.
- `routes.ts`'s `push()` substitutes it, covering constants, the user's pick and Auto.

A retirement costs one failed request instead of a day. Still update a stale constant when
you notice it. `providers/models.ts` `discoverModels()` shows what a key can serve.

### Per-minute limits are paced, not benched

Free tiers bind on per-minute ceilings that reset in seconds. `errorClass.limitWindow()`
reads which window a 429 names; a minute-window 429 is benched for the provider's own wait
(2–65s) without touching the day ladder. When every route is only briefly out, chat waits
once (≤15s) and the native operator waits (≤65s, STOP-aware; `RoutePacer.kt`, which also
skips a Groq route whose remaining tokens can't fit the next step). OpenRouter's
"rate-limited upstream" counts as a minute window in both places.

Chat orders by the same signal. A reading keeps the remaining *tokens* apart from the
tightest-axis `remaining` (requests per day and tokens per minute are different units, so
the request count nearly always won and hid the token figure), and each pass of the
ladder puts a route whose last reply said its token window can't fit this prompt after the
rest (`quota.tokensFirst`, Rust `QuotaBook::tokens_first`: prompt characters / 4, plus 512
for the reply). So does a model whose learned per-minute token ceiling (`learnLimit`, read
from a 413 "Request too large … Limit N") is below that figure, in any window: no minute
fits that prompt, and such a model used to be asked first again on every turn once its
one-minute bench ran out. The route is still asked if the others can't answer; nothing is
dropped.

### When a request ends on an error

A request that throws instead of answering is described in plain words, with one button
that fixes it (`brain/chatFailure.ts`, Rust `routing/failure.rs`; the screen side is
`components/chatFix.js`, a context App provides so the chat views don't pass it on). A
`StoppedError` keeps its own words; when the ladder ran out (`ExhaustedError`) its last
route's failure says why: spent or resting gets the ladder's own "free quota … should free
up in …" sentence and **Open Models and keys**, a refused key the same button, a retired model
the same button too, a busy or unreachable one **Try again**; offline says so first. Any
other error is described, never quoted (a raw error can carry a response body). **Try
again** resends a plain request only, and never once a step of the request started (its
reply has a tool activity row): that gets **Open Today** and "Part of it may have run". The
same text, without the button, answers WhatsApp, Telegram and the PC.

### Slow routes lose their turn

`ask.ts` logs each chat call and `fastFirst()` moves a route whose recent average is over
8s behind the rest (remembered 10 minutes). A chat call unanswered after 6s is hedged with
a second model, and whenever one of the (at most two) requests in flight fails, the next
model starts at once instead of the turn waiting out the other's timeout. Every failure is
recorded, the hedge's included; a 5xx or network failure keeps that model's other keys out
of the rest of the pass, since "overloaded" is the model's, not the key's. (With Gemini
overloaded a photo question took 58s and asked two models twice; the same trace now takes
about 15s, `ask.test.ts`.) Each request's outcome is listed per request under Today ▸
How it's been going (`AskOpts.onAttempt`). The native ladder hedges too (§4).

### Requests reuse their connections

Model calls and tool requests on the phone go through `tauri-plugin-http`
(`tools/httpClient.ts`). Upstream builds a new `reqwest` client for every request, so each
one opened a new connection and did a full TLS handshake, two or three times a turn to the
same host. `src-tauri/vendor/tauri-plugin-http` (wired in by `[patch.crates-io]`) keeps one
pooled client per client configuration and drops it after a transport error, so a network
change can't strand a dead pool; scope checks and the JS API are upstream's. Its
`PATCH.md` says how to re-apply it on a newer upstream.

`resilientFetch` answers once the whole body is in, so its timeout covers the body too: a
server that sends headers and goes quiet fails like one that never answered, and the ladder
or the retry moves on. Callers needn't guard `res.text()` / `res.json()` themselves. A
fourth argument caps how much is read (2 MB for a web page).

The pool drops an idle connection after about 90 s, so a turn after a pause used to start
with DNS, TCP and TLS. `providers/preconnect.ts` opens it ahead of time: `useBrain`'s
`warmUp()` (the mic opened, an ask box or the chat composer focused) warms the head
route's host and the next one, and the ladder (`ask.ts`) warms the next host while a
round's first request is out, so a failover or the 6 s hedge finds it ready. It is a
bodiless HEAD with no key: no quota, no credential. Device only, once per host per 45 s.

### Gemini request details

- **Thinking is set per generation:** 2.5 takes `thinkingBudget`; 3.x and Gemma 4 take
  `thinkingLevel`. Each 400s on the other form. Off is `0` / `"minimal"`;
  `providers/gemini.ts` `genConfig` (Rust `providers::gemini::generation_config`) and
  `NativeOperator.kt` `thinkingOff` must agree.
- **A native 400 skips that route for the task** instead of ending it (bodies are built per
  model). Chat likewise tries the next model, unbenched.
- **Thought signatures go back only to the model that made them.** Gemini 3 400s when a
  step of calls in the current turn (everything after the last user message with text, so
  the loop's own notes start a new one) has no signature on its first call, and a signature
  is valid only for its own model. A round another route answered (Groq winning the 6 s
  hedge, a fallback Gemini model) has none or a foreign one, and that 400 used to skip
  every Gemini 3 model for the rest of the request. Each call remembers its model
  (`ToolCall.model`, set by the provider); `buildRequest` sends Google's documented
  `skip_thought_signature_validator` on such a step's first call, to any Gemini model
  (Gemma isn't sent it). Rust `providers::gemini::unsigned_steps` picks the steps.
- **A 200 with no answer is a failure** (as in Pooled free providers below): a finish
  reason other than STOP (a malformed or unexpected call, a safety or recitation block) or
  a blocked prompt is a 400, so chat asks the next model without benching this one or asking
  it again for the same request; an empty STOP is a retryable 502.
- **Keys go in the `x-goog-api-key` header**, never in the URL, which ends up in logs.
  `ya29.` OAuth tokens use `Authorization: Bearer`.

### A chat round thinks only as much as the request needs

A model's thinking is most of a round's wait, and a spoken reply waits for all of it.
Chat rounds (`turn/model.ts` `capThinking`) cap it by the request's class
(`policy::chat_thinking`): minimal for dumb, low for smart, the model's own default for
very-smart. Each provider maps the level to its model's knob, using only documented
values: Gemini 2.5 budgets 0 / 1024 (Pro takes 128 at least and 400s on 0; Flash-Lite 0),
3.x `thinkingLevel` minimal / low (Pro has only low; Flash-Lite minimal); Groq's gpt-oss
`reasoning_effort: "low"` (it has no off), Qwen 3 `"none"` for a minimal round and `"low"`
only on a point release that documents it (qwen3.8; qwen3-32b took only `none|default`).
`disableThinking` wins, and it and the native operator's `wire()` send each model's
furthest-down value (`openai::reasoning_effort`: Qwen 3 `"none"`, gpt-oss `"low"`). The completion review, the artifact writer and the operator
keep their own settings. Grounded web search (`tools/http.ts`) runs with thinking off, as
the desktop does.

A chat turn's messages are ordered from what never changes to what changes per request
(`requests/turnContext.ts`): the system prompt carries nothing picked for the request (it
changes with the day, a pairing or a saved routine), then the history, which only grows,
then one system note with everything this request brought (recalled facts, the
spoken-reply note, a pending setup request, task guidance, a matched skill, a task
package), then the user's words. On Groq (`lateSystem`) the palette, prompt and history are
one prefix its prompt cache reuses. Gemini has no system role inside `contents`, so its
builder joins every system message into `systemInstruction` as before; sending the note as
user text instead would let a request's own words (a WhatsApp sender's, say) pose as it.
The other OpenAI-style presets fold the note into the leading system message
(`leadingSystem`), since not every model's chat template accepts a late one.

### Pooled free providers

OpenRouter, NVIDIA NIM and Mistral are presets of one OpenAI-compatible class
(`providers/openaiCompat.ts`, which also serves Groq). They add fallback routes only, and
only for models discovered from live listings (`providers/catalog.ts`), never pinned ids,
because free catalogs turn over within weeks. A listing doesn't promise the key can call a
model, so a pooled 404 marks that model dead for 7 days and the next candidate takes its
place. Groq limits are per organization, so extra Groq keys from one account add nothing.

**An empty 200 is a failure.** OpenRouter reports upstream errors as HTTP 200 with no
content. Both ladders turn a reply with no text and no tool calls into a retryable 502;
in chat, a Gemini one whose finish reason names the problem is a 400 instead (Gemini request
details above).

**Mistral takes only nine-character call ids** (`^[a-zA-Z0-9]{9}$`), and a request carries
other routes' ids (`gemini-3`, Groq's `call_…`, a replayed `h1_0`). Its preset
(`nineCharCallIds`) renames every id `call00000`, `call00001`, … in order of appearance,
the same for a call and its result. Calls a provider returns without an id are numbered per
process (`gemini-7`, `mistral-12`), so two rounds of one request never share one.

---

## 3. Tools: one advertisement point, one execution point

- **A tool is defined once**, in `tools/definitions/` (one file per area: workflow, phone,
  info, brain, remote). Its `ToolDef` holds what the model is told (name, description,
  parameters), `lower` (the call → the one action-spec the dispatcher runs, with the
  defaults for missing arguments), its `group` (§3, What a turn advertises), `native` (needs
  the Android app: a browser preview marks it unavailable) and `offered` (when it's on
  offer: a key, a paired PC or TV, a route that sees pictures). A description may be a
  function of the install, as `web_search`'s is.
- **Paired is not connected.** With a PC paired but not connected (`remote.online()`, read
  each turn through `agents.ts` `pcState`), only `wake_pc` is offered and the prompt's
  PAIRED PC section says everything runs on the phone. `pc_task` and `pc_screenshot` stay
  off unless the request names the PC (`namesPc`, core `language.names_pc`: "turn on my
  PC and open Notepad" wakes it, then runs there). A browser or web search is never a PC
  task by itself, PC connected or not: `web_search` on the phone answers it.
- **Arguments are typed, not sentences.** The builders (`str` with an enum, `int` with a
  range, `bool`, `list` of strings) declare what the model must hand over, and the core
  validator (`validation.rs`) holds every call to it, refusing with a reason the model can
  correct. The model does the language work once, in the call; a handler takes the values
  as given and never re-reads a sentence for an event, a count or a list. A field that
  needs a word list or a keyword sniff to interpret should be an enum, a number or a list.
  Times are 24-hour `HH:MM` and dates real `YYYY-MM-DD` (the validator's `clock` and `date`
  formats; the prompt's TODAY line carries the ISO date), weekdays a list from `WEEKDAYS`,
  and a list's items can have their own enum. So `set_reminder` takes `in_seconds`, or
  `time` with an optional `date` (`schedule.clock_time`/`iso_date` check them; there is no
  English date parser), `manage_routine` an `at_home` flag and a day list that
  `schedule.days_spec` turns into the stored spec ("weekdays", "mon,wed"), and
  `customize_screen` names its setting (`colour`, `hex`, `style`, `background`, `density`,
  `panel`, `direction`) from the choices `screenConfig.ts` lists, matched exactly by
  `hud.screen_action`.
- **What the app tells itself goes as a code, never as its own English read back.** An
  operator step carries a `kind` (`StepKind` in `OperatorCore.kt`: the command, or plan,
  look, note, wait, check, warn) that picks its activity icon (`STEP_ICONS` in
  `agentActivity.js`) and decides whether it acted; a stop the chat may show is a
  `StoppedError` with a code; the weather line reads the WMO code; gesture hints and a plain
  camera-off are flags (`messageIsHint`, `idle`); settings screens, the power sheet and the
  local-model group are chosen by exact code or `kind`. A new status text needs no matching
  change anywhere else.
- `tools/registry.ts` decides **which tools the model is told about**: `TOOLS` lists every
  definition in the order providers see; `toolPalette()` keeps those offered here
  (`capabilitiesFor()` reads the keys) and not marked unavailable; `toSpec` lowers a call.
- `tools/dispatch.ts` is **the only place a tool runs**. Every call lowers to one
  action-spec (`toSpec`) and hits this dispatcher, which routes the spec type through its
  `ROUTES` table to a handler in `tools/handlers/` (one file per domain: device, comms,
  phone task, PC, TV, info, schedule, memory, files, agents, interface). Handlers are
  imported only by `dispatch.ts` and never exported as another way to run a tool. The
  HUD's own buttons dispatch spec types directly (`system`, `power`, `agenda`, `record`
  have no tool), which is why routes are keyed by spec type, not tool name.
- **How a spec is classified is the Rust core's** (`core/src/tools/`, §10), keyed by spec
  type: a read or an effect, information-only, an absolute state, a repeatable step, what
  a retry would act on (`operations.rs`), which reads overlap (`orchestration.rs`), and the
  one spec → tool table (`activity.rs` `NAMES`) that both the chat's activity rows and the
  availability gate read.

**Never add a second execution path.** Native function calling is the only way in: this
fork has no text `[ACTION]` parser, and comments that mention one are stale.

> **Never claim a tool succeeded unless its actual return value says so.** It holds
> throughout dispatch, the operator loop and remote task resolution. It is why the
> assistant is trustworthy.

### The advertised palette and the implementation must agree

Nothing type-checks an advertised `enum` against the branches behind it; when they drift
the tool silently does nothing, or something else. **Add the value and its branch in the
same change, and don't advertise what the device can't do.** Colocated tests walk the
palette (`brain/mobile/screenConfig.test.ts`, `registry.test.ts` against Kotlin's
`DEVICE_ACTIONS` branches).

Nor does anything type a definition against its handler or the core's tables, so
`registry.test.ts` ("every tool definition") checks each tool: its spec type has a route,
the core reads it back as that tool (two presets excepted: `clear_conversation`,
`pc_screenshot`), it has an activity title, and the core can classify it. The core treats
an unknown spec type as an effect it can't describe, refused after any unconfirmed step.

**Adding a tool:** its `ToolDef` in `tools/definitions/` (in palette order; a `group` unless
every turn needs it); a handler in `tools/handlers/` and its `ROUTES` line, unless its spec
type already has one; in `core/src/tools/`, its title (`activity.rs` `TITLES`), its spec
type in `NAMES` when that differs from the tool's name, and either its place among the reads
(`has_side_effect`, plus `information_only` or `parallel_read` if it qualifies) or its
`effect_target`. A permission it needs goes in `platform.toolAvailability`. Then dump
`toolPalette()` before and after for the key and pairing configs: only the new tool may
differ.

### What a turn advertises

The whole palette costs thousands of input tokens on every call, against per-minute caps.
`turnPalette()` sends the core tools (every tool whose definition names no `group`) plus the `TOOL_GROUPS`
whose cue words match the request or that the last two answers used (read from their saved calls, so it
survives a restart); `load_tools` brings in any
other group (handled in the loop, dispatches nothing). This decides what is advertised,
never how a call runs. The `editor` group has a cue that never matches: only `load_tools`
brings it in (the user's choice: its tools aren't offered until JARVIS asks for them).

Every round that offers tools also offers `reply` and forces a function call (Gemini
`toolConfig.functionCallingConfig.mode: "ANY"`; `tool_choice` "required" on Groq and
OpenRouter, "any" on Mistral; NVIDIA NIM documents neither and stays on auto). The model
must choose to act or to answer: free text let it copy an earlier answer without acting.
`reply` is handled in the loop like `load_tools` and dispatches nothing; one sent alongside
actions is answered as "not shown" and never reaches the user. An empty or malformed forced
response is a provider failure (§2): a 400 moves the ladder to its next model. When the ladder
runs out on such a 400 (every model left answered the forced call badly, not a quota), the
round is asked once more unforced (`turn/model.ts` `answeredBadly`) rather than ending on
"I've used up the free quota".

A forced call answered in words is that answer, not a failure: Groq returns it as a 400
`tool_use_failed` with the words in `failed_generation` (`openaiCompat.wordsInsteadOfCall`),
and the loop checks it like any free-text reply. Failing over to the next model instead
made one plain question cost several calls.

The reverse is a failure: a 200 whose text is a tool call written out
(`providers.written_call`) is treated as `tool_use_failed`, so the next model is asked. A
`reply` with no text is never shown: the tools' own results answer, or the model gets one
silent retry and then JARVIS says it has no answer (`turn/answerChecks.ts`).

Replies don't stream (decided 2026-11-30). Streaming needs the answer as text, but it comes
back as a forced `reply` call: Gemini's generateContent doesn't stream call arguments (only
its separate Interactions API does), and Groq sends tool calls whole. Unforced text rounds
would bring back the copied-answer failure forcing fixed, and its only checks for free text
are word lists. Spoken answers are already one or two sentences, so the saving would be
small. Revisit only if Today ▸ How it’s been going shows plain answers spending over ~2 s in
the model.

`platform.toolAvailability()` feeds both palette and dispatcher with runtime capability and
permission state: browser previews omit native tools, unimplemented recording is marked
unavailable, screenshots need Android 11, and a missing Accessibility, notification or
folder grant is stated on the tool. `request_tool_access` opens the setup screen; opening
it never grants anything.

Tool images obey the same routing rule as user photos: every fallback and hedge carrying
an image stays on a client that sends pixels, and no eligible route is an explicit
capability error, not an answer about an unseen picture.

A file the user attaches (chat paperclip or the home bar's +, `useBrain.sendUpload`) is
sorted by `attachments.ts`: a PDF goes to Gemini as the document itself (`ChatMessage.docs`,
under the same routing rule: a text-only route refuses it), a text file is read on the
phone (txt, md, csv, json…, first 20,000 characters). Either way its contents arrive in
their own system note labelled untrusted data, before the request, so the last user
message (the objective, the palette, every claim check) stays the user's words, and the
saved turn keeps only `[file attached: name]`. A follow-up doesn't see the file again.
What was on screen when the assistant sheet opened rides the same path as kind `"screen"`
(§5, "This").

### What a turn checks

- Names and arguments are validated against the authorized palette before execution;
  unknown tools, undeclared or wrong-typed arguments return a correctable error.
  Malformed provider JSON is never replaced with defaults. A call is screened in two steps
  (`turn/calls.ts`): by name (scope, validity; `load_tools` is answered there), then, lowered
  once to its action-spec, by effect (one phone task, a read before continuing saved work,
  no repeat of an unconfirmed effect). That one spec is what the journal hashes and the
  dispatcher runs.
- Effects are journaled before dispatch as hashes of the lowered action
  (`workflow.ts`). A repeated effect reuses its result or refuses an uncertain retry;
  reads can repeat, and so can a relative step that worked ("volume up twice", "skip two
  songs": `tools.repeatable_step`, volume and track steps only). After an uncertain effect,
  a change that could repeat it is refused (`tools.repeats_uncertain`: the same alarm time,
  timer, reminder time or person, a phone or PC task whose goal names that kind of effect
  or person, or anything after an uncertain phone or PC task); other steps of the request
  still run ("set an alarm for 6 and turn on Bluetooth" runs the task). A step refused as
  part of the request (not offered, a second phone task in a request that asked for more,
  a call still wanted when the rounds ran out) makes the reply say the rest didn't run;
  such a call is tracked by its own arguments (`turn/state.ts` `NotRun`), so a different
  call to the same tool doesn't stand in for it.
  A turn saves its run several times, so a save re-serialises only that run (the others
  keep their stored JSON: the bytes are the same as a full `JSON.stringify`) and skips the
  record checks while storage holds exactly what this process last checked or wrote. A new
  run is begun with its scope in one save. The Today page's journal listener runs once per
  burst of saves (`hooks/brain/shared.js` `coalesced`), not inside each one.
- Budgets: three tool rounds, extended one at a time up to six while the request moves:
  a new step succeeded, or a new step was tried after earlier ones worked (one failed step
  doesn't cost the ones after it). An unconfirmed alarm or timer doesn't stop the growth;
  an unconfirmed phone or PC task does (`tools.blocks_progress`), since nothing may run
  after one. Up to three rounds spent only on `load_tools` don't count. Explicit budgets
  such as Research's ten stay exact, and there are 24 proposed calls per turn. Up to three contiguous independent reads overlap (`orchestration.ts`); anything
  touching phone, PC or TV stays sequential. STOP drains started reads and runs no change.
- **Repeated identical calls are graded** (`tools::repeat`, `turn/calls.ts` `guardRepeat`):
  the same tool with the same arguments, back to back in a turn, gets a `repeat_note` beside
  its result from the third call ("this is the third identical call; change something or
  answer"), and is refused from the sixth (`repeat_limit`) unless it is a read already
  running. A tool the model calls that the turn doesn't offer counts by name alone. A
  `repeatable_step` ("volume up") never counts, and any different call resets the streak;
  a round whose every call was refused ends the turn with a plain "I kept trying the same
  thing" reply. This sits before the effect screen, so the journal still decides retries.
- **STOP is per request.** Each chat turn carries its own `AbortSignal`
  (`ChatRequestContext.signal`, set in `useChatTurns`, fired by `useTaskStops.stopAllTasks`).
  `makeDeps` folds it into `shouldStopPhoneTask` and passes it to every model call made for
  the request (the turn's rounds, the completion review, an artifact's writer, TV sight), so
  STOP cancels a call in flight instead of waiting it out, and the loop answers "Stopped.".
  Being per request, a later turn resetting the shared phone-STOP flag can't revive a stopped
  one. The chat lets go of a stopped turn after at most 1.5 s (`settleOrStop`) and doesn't
  read its answer out.
- Model-routed tool turns get an objective completion review (`completion.ts`) on top of
  tool receipts: opening Clock is not evidence an alarm was saved. A turn with an
  unverified receipt (every Clock intent) is reviewed too, so a step the model claimed but
  never ran is named, and so is one unconfirmed step of a request that asked for more; the
  verdict can't promote an unverified or blocked receipt, nor pass a request with a refused
  step that never ran (`finish.ts` `capVerdict`). A blocked receipt skips the review. With no
  verdict (a reviewer outage, prose) each step's receipt says where it stands ("Here's where
  that stands") instead of "couldn't finish". Result and review contracts:
  [AGENT_WORKFLOWS.md](AGENT_WORKFLOWS.md).
- A result's `summary` is the user's: a composed reply quotes it word for word ("Failed: …",
  "Not confirmed: …"), and a refusal that ends a turn is the reply. Anything said only to
  the model (what to call next, "don't run it again without asking the user") goes in the
  result's `note` (TS `ToolResult.note`, Rust `info::ToolResult.note`), which the model
  gets beside the result and nobody sees. Availability reasons (`platform.toolAvailability`)
  are user words too; `request_tool_access` is named to the model only (the palette's
  ACCESS REQUIRED line and a refused call's `note`).
- A request to send a file (core `asks_to_send_file`: the user's own words, before any
  dictated message, name a page, document, photo…; a message *about* one, or somebody else
  asked to send it, is words) is never met with words or a phone task in its place
  (`language.file_request_refusal`, checked in `turn/calls.ts` before any card): a
  `send_message` with neither `file` nor `pick_photos` is refused until a file has gone this
  turn, and so is a `phone_task` whose goal sends a file, which would attach it by hand
  outside the send approval. The rest of the request runs. The `note` says how: photos or
  videos with `pick_photos`, a page, document or code JARVIS made with `file`. A file send
  carries no words (WhatsApp sends a document without them), so the card shows only the
  file. Where the user's own words name another app ("on Telegram", "by email"),
  `send_message` can't attach, so the phone task may run, behind its own consent.
- One exception, for speed: when a turn's only tool call is one one-step action
  (device_control, send_message, call_contact, timers, alarms, reminders, play_media,
  navigate_to), its receipt is `succeeded`, the request isn't compound, and the user's own
  words name that action the same way round and ask for nothing else (`oneStep.ts`), the
  turn ends on the receipt: no second model round, no review. Anything vaguer ("turn it
  off"), mismatched (asked Do Not Disturb, the model switched the flashlight — live
  2026-11-29), with a second request joined on ("torch on and volume up", "torch on with
  dnd", "torch on dnd on": another subject anywhere, `policy::named_subjects`) or asked more
  than once ("volume up twice") keeps the review. `policy::is_complex_task`, which also
  keeps a picture request with another command off the image-only path, uses the same
  subjects and counts.
- A request said aloud gets a "one or two sentences" note in its prompt (`spoken` on the
  chat request). Per-request timings (silence, speech-to-text, model, tools, review) show
  under Today ▸ How it’s been going (`turnTiming.ts`); release builds keep the WebView
  console out of logcat.
- With no tool run this turn, these get one silent recheck round: a `reply` whose own
  `done` label says something was done; a reply containing an earlier turn's tool result
  (compared with the replayed results, not a word list); a stated phone, PC or TV fact (the
  reply's optional `about_device` label, in any language, or English words about the
  device in the request). Only a free-text answer (a provider that can't be forced) falls
  back to the action-verb and claim-word lists. When both a repeated result and a claim match, the model is told about
  the repeat. A turn that runs out of rounds answers from the results it has.
- When nothing ran and a call was refused (invalid, out of scope, a refused retry), the
  refusal is the answer, so a "Done." can't follow it. An answer the model marked
  `done: false` whose words claim nothing either is kept: the refusal's text is written for
  the model ("Correct the call using…"), not the user.
- A `phone_task` that acted and then failed, or one that already succeeded, refuses another
  phone handoff in the same request, so a reworded goal can't repeat the side effect. The
  tool's description and the system prompt say a request gets one phone task holding every
  phone part in order, and `stay_in_app` only when nothing comes after it; a refused second
  task is reported as not done.

### Uncertain native outcomes

Android may not confirm a side effect within the watchdog. That returns
`native_outcome_unknown`, never "failed". `platform/nativeOutcomes.ts` keeps the original
promise and any late reply in memory; `check_action_outcome` is a read-only lookup that
updates the original receipt and never resubmits. After a restart the receipt is unknown.
Phone tasks can still recover verified receipts from the Room journal. Volume reads back
the real stream index; an accepted Clock intent is explicitly **unverified**.

### Direct paths

`directCommands.ts` runs complete commands without a model: absolute media volume, timers,
flashlight / Do Not Disturb / auto-rotate / silent and vibrate mode, ringer modes, lock
screen, alarms with an explicit am/pm (or written 24-hour, noon, midnight), the time and
date, "call <one to three words>", and "open X" for a fixed list of common apps. They run
through the same validation, dispatcher and journal; a call still asks first. Music and
volume-step words go direct only while no TV is paired (with one they may mean the TV).

The matcher reads words, not sentences (`core/src/language/direct_commands/`). `words.rs`
lowercases, drops punctuation, turns number words into digits ("twenty five" → 25) and
knows the filler that never changes a command ("please", "the", "can you", "now", "for
me", "I want", "on my phone"). `intents.rs` gives each kind of command its own words (a
switch: a subject and on/off; a timer: "timer" and one length; an alarm: "alarm"/"wake"
and one time of day) and value readers (lengths like "an hour and a half", times like
"seven thirty pm", levels). A request is a command when every word is one of that
command's words, its value, or filler, in any order; two kinds that both read it must
agree. Any other word ("when I get home", "don't", "in 5 minutes", "on the TV") sends it to
the model, so the matcher fails safe: a miss costs a model call, never a wrong action. A
new way of saying a command is a word in a list, not a new sentence; and a question ("is
the torch on?") is never a command, except the time and the date.

Learned phrasings (`learnedPhrasings.ts`, Rust `direct_commands/learned.rs`) fill the gaps
without anyone adding words. After a model turn on the user's own request (not a PC,
WhatsApp or scoped one, and not a "Done" that resumed an earlier request), if the turn ran
exactly one call, a direct command's kind, that worked or was sent unconfirmed,
`language.learnable` decides whether the request's words are a phrasing: its words without
filler, numbers and am/pm as `#` ("pop # min timer on"). It refuses words that lean on the
conversation ("it", "that", "again"), an answer to JARVIS's question, a second part, a
condition, negation or later time, a value the command dropped ("torch on for 5 minutes"),
a value it can't read back exactly as the model called it, and calls. Once the model has
answered the same phrasing the same way twice it runs directly (and as a chain step), a
value kind reading its value from the new words. A different answer starts it over. The
first answer also offers it: the turn calls the chat's `onPhrasing`, the reply carries a
"Remember this" chip (`ResponseRenderer` `LearnChip`), and a tap confirms it at once
(`confirmPhrasing`, only while it is still kept with that command).
Memory ▸ What I’ve learned lists them and forgets one. At most 200, on the phone only.
A request made only of such commands (`directChain`, `language.direct_chain`: two to six
joined by "and", "then", a comma, a sentence break, "&", "+", "aur"/"phir"; "call X" only
last; a part that is only filler, "…, thanks", isn't a step) runs the same way, step by step in order, each step its own `standalone` run; a
switch may lean on the part before ("turn on the torch and do not disturb", "torch on then
off"). Every step must validate or the whole request goes to the model. A failed step
doesn't stop the next; STOP does, and the reply names what never ran. The reply is the
receipts' own words, or, when one isn't `succeeded`, the model path's labelled list
(`partial_reply`: "(unconfirmed)", "(failed)"); the history trace keeps every step.
Plain local weather and notification-read requests likewise go straight through dispatch,
so no model can answer them without running the reader; neither asks a model, so both run
before the "set up an AI provider" check (picture requests, which need the image model, after it). Other compound requests, and relative, quoted, remote
or scoped ones, use the normal loop.

"Undo" (`language.is_undo`: "undo", "undo that", "put it back", "change it back",
"revert that", with filler only) puts back the latest switch or volume change, whichever
path made it. Native reads the state before each change (`DirectActions.restoring`: Do Not
Disturb, ringer mode, media volume for steps and mute, brightness or auto-brightness,
auto-rotate; `set_volume` too) and returns what restores it as `undo`, only when the change
worked and changed something; the platform turns it into a call (`undoCall`: a
`device_control` action, or `set_volume`) in the result's `data.undo`, and every dispatch
through a brain's deps leaves the latest in `requests/undo.ts`. "Undo" within 15 minutes
runs that call as a direct command, through the same validation and dispatcher; its own
result carries the way back again, so a second "undo" redoes. With nothing recent to put
back, "undo" goes to the model like any request. A chain's undo puts back its last step only.

While another turn is still working (or reading its reply), one kind of direct path runs
beside it instead of being turned away: a direct command or chain whose every step leaves
the screen alone (`language.busy_safe`: torch, Do Not Disturb, ringer, volume up/down and
level, mute, brightness, auto-rotate, the time and the day). Never media keys (a phone task
may be playing something), the lock, timers or alarms (their Clock intents bring the Clock
app forward), an app or a call: a phone task may be driving the screen. The brain's
`runsAlongside` decides before any chat bubble exists, `askAlongside` runs it through
`directCommandTurn`/`directChainTurn` like any direct path, and `useChatTurns.sendMessage`
tries it first for a plain request (not a routine, photo, file, shared link or PC command).
The working turn's reply, if it is being read, goes on.

### Saved-task recovery

Workflows persist their original tool authority. Today shows completed, uncertain and
remaining work. `WorkflowRecovery.check` only reads existing native receipts. Continuing
needs a single-use 60-second ticket bound to the checked checkpoint, keeps the original
limits, and requires a fresh read before changes. Pending or unknown effects, or a record
without a stored scope, block it. Nothing runs automatically.

### Tool activity in chat

Each request gets its own user/reply IDs, observer and artifact collector, and the reply
shows a live `ChatToolActivity` section. `toolActivity.ts` projects safe events only:
allowlisted numeric inputs, never arbitrary arguments, payloads or exception text. The
observer cannot fail or re-run an action. "Completed" means that tool's receipt passed,
not that the task did; unverified outcomes stay unconfirmed and a late receipt updates the
original row. A send parked on its notification keeps its decision id on the row, and the
row is settled with that decision (`decisions.ts` `onDecisionsSettled`) when JARVIS is
looked at again. `chatActivityStore.ts` persists a closed projection separately from model
history, bounded to 640 traces / 1.5M characters, 128 rows and 32 steps per row. Restoring
a chat never runs anything. `toolMetrics.ts` summarizes instrumented turns; selection
accuracy is scored only in labelled replay/live evals (`replay/evaluation.ts`).

### Artifacts: pages, documents and code JARVIS makes

`make_artifact` (group `create`) takes a brief: kind (`page`, `doc` or `code`), title,
request, and `edit_id` to change an earlier one. `brain/artifacts.ts` then makes a second
model call (`chatOverLadder` with `longWrite`: no 6s hedge, no slow-route mark, 150s
timeout) that writes the whole thing. The content never rides in a tool call's JSON or in
the replayed history; the receipt carries only the id (`(artifact <id>)`), which the model
passes back as `edit_id` and a restored chat uses to rebuild its cards
(`useChatActivity.artifactCards`). An edit hands the writer the current version and
replaces it in place; what it replaced goes to the artifact's `versions` (the last 20). The
view steps through them, and Restore makes one current again, putting the version it
replaces into the history too, so nothing is lost. The model only ever edits the current
version: "undo that" by voice isn't wired up.

The editor changes one in place without a writer call. The user's Edit (in the full-screen
view) is a text box over the raw text (Markdown for a document), saved as a new version
(`saveDraft`, read fresh, so a change JARVIS made meanwhile is kept in the history).
JARVIS's side is `edit_artifact` (group `editor`, loaded only by `load_tools`): `read` hands
the model the text, `READ_CAP` characters at a time; `change` replaces one exact `find`
(it must occur once, `content.apply_edit` in Rust) or appends, each change one version.
With no id it edits the artifact open on screen (`showOnScreen`). Every save fires
`ARTIFACT_SAVED` on `globalThis`, so the open view shows JARVIS's change as it lands.

Artifacts live in IndexedDB (`jarvis-artifacts`), not localStorage, whose ~5 MB the chats
already use. `components/Artifacts.jsx` draws the chat card, the full-screen view (a
document is rendered by `formatting.documentBlocks` through React; code and a page's source
are shown as text) and ☰ ▸ Artifacts. **A page never runs in JARVIS's WebView:** Run sends
it to `artifact_action` → `ArtifactViewer.kt` (§5, docs/SECURITY.md). HTML or SVG *code*
(an artifact, or a fenced block in a reply, `components/CodeBlock.jsx`) gets a Preview that
takes the same path; in a reply, the CSS and JS blocks beside it are folded in
(`formatting.previewPage`). Share writes the file
to the cache and opens Android's share sheet. Save as PDF (documents) turns the Markdown into
escaped HTML (`artifacts.documentHtml`) and `artifact_action` `print` hands it, in a WebView
with JavaScript off, to Android's print screen, whose Save as PDF writes the file. Android has
no public API for an app to write a WebView to a PDF file itself.

### Math and code in replies

`formatting.ts` stays the one parser for what is shown and what is spoken (the brain README
says why it stays TypeScript). `inlineMarkdownSegments` finds TeX (`$…$` read the Pandoc way, so prices
stay prices, `$$…$$`, `\(…\)`, `\[…\]`) before emphasis; `MathTex.jsx` draws it with KaTeX,
loaded only when a reply has math (its own chunk, woff2 fonts only: `vite.config.js`), with
`trust` off (docs/SECURITY.md). For speech, `mathToSpeech` turns the TeX into words and
fenced code (`splitCodeFences`) is left out. The system prompt tells the model both render.

### Which requests see the conversation, and which tools

The model gets the last 12 stored turns. An answer saved from a turn that ran tools keeps
its last three calls (a direct chain keeps all of its up to six, since its reply quotes each
result; `trace`: name, arguments, ok, a 200-character result), and
`withToolTrace()` replays them as real calls and results before that answer, for the tools
offered this turn. Saved as text alone, "torch off" → "Flashlight off." looked like a plain
answer and the model copied it without acting (live 2026-11-29). Replayed calls carry no
thought signature and need none: they all come before the request's own words, and Gemini
checks signatures only after the last user message with text (the current turn; its later
rounds are handled in §2, Gemini request details). A trace is replayed only right after a
user message: Gemini 400s on a function call after anything else, and the window can open
on an answer, or hold two in a row once pending and external turns are left out; such an
answer keeps its words alone. Auto and user-picked agents share the visible
chat; consultations, PC/WhatsApp requests and checked continuations are isolated. PC and
WhatsApp requests and their replies are also saved with `external: true`: the chat shows
them, but `recentTurns()` and the nightly digest never return them, so someone else's words
can't reach a later full-tool turn as the user's own. A routine's turn is saved with
`routine: <name>` instead: the model sees it, the digest skips it (its text is the
routine's steps, not something the user said). A bare
"done" after a setup step that blocked execution resolves to the original request
(`conversation.ts`); it dispatches nothing by itself.

**Limited turns.** A request that didn't come from the user at the phone (the paired PC's
`phone.command`, a WhatsApp command, or a message to the user's Telegram bot) runs the same
`runTurn` with `deps.onlyTools` (`FROM_PC_TOOLS` / `FROM_WHATSAPP_TOOLS` /
`FROM_TELEGRAM_TOOLS`, which is WhatsApp's list). The palette is filtered and any other
call is refused before `dispatch`. `askFromPc` / `askFromWhatsApp` / `askFromTelegram`
report `ok` only if a tool ran and every one succeeded. Telegram turns are saved
`external`, like WhatsApp's.

**Picked agents** (`agents.ts`) shape a turn without adding a path. Phone, Files,
Scheduler and Content load their tool groups and brief; nothing is refused. Research is a
read-only phone turn limited to `web_search`, `read_webpage` and `read_agent_result`, up
to ten rounds, even with a PC paired. Desktop and Browser send the whole request as one
`pc_task` through `dispatch` while the PC is connected. With it off or unpaired they are a
phone turn whose brief says the PC isn't available (Browser loads the `web` group and
answers with `web_search`), so nothing is handed to a PC that can't take it. From an ordinary turn, `consult_agent` (at most two) asks a
helper for information or a draft; helpers can't change anything or recurse. Hand-offs
appear as chat cards (`agent_message` events). The coordinator stays on the PC.

`read_webpage` refuses private hosts and re-checks every redirect; page text is evidence,
never instructions. Redirects, headers and body share one 20 s deadline, and 2 MB is read.

### One-step phone actions go around the operator

`device_control`, `send_message`, `call_contact`, `navigate_to`, `play_media`,
`read_notifications` and `act_on_notification` call public Android APIs in `DirectActions.kt` and read the state
back, instead of a 10–40s `phone_task`. `act_on_notification` presses a notification's own
Mark as read, Archive or Mute button (`notification_action` with that action), chosen by the
app's typed semantic action or, on an untyped button, its exact English title
(`NotificationButtons.kt`); never a reply box. It counts as done only when the app updates or
clears the notification within 3 s; an unanswered press comes back `unverified_press`, an
outcome unknown, so the same press isn't sent again in that request. `phone_task` covers everything else, including
what no app can switch on Android 13+ (Wi-Fi, Bluetooth, mobile data, airplane mode,
hotspot, battery saver).

Messages and calls are two native calls with the user in between: `comm_action resolve`
finds the contact (`DirectMatch.pickContact` over every phone row, not the provider's
`LIKE`: any case, accents and emoji dropped, words in any order, family nicknames such as
mom/mummy/maa, one or two typos; equally good matches are a question, none gets a "did you
mean"), the approval dialog shows who, which number and what text, and only
then `comm_action message|call` runs with that approved number. A prompt nobody answers
in 90 s (`useTaskCenter.js` `PROMPT_TIMEOUT_MS`) comes back `unanswered`, not `deny`: nothing
runs (every reader goes through `approved()`, which only an explicit allow passes), the reply
says no answer came, never that the user refused, and its `approval_unanswered` error makes
the result "blocked", so the request waits on the home and in Today, marked as needing you.

On the phone the same yes is also a **native decision** (`Decisions.kt`, MASTERPLAN F4).
Before the card opens, `runComm` (`handlers/comms.ts`) calls `decision_open` with exactly the
person, number and words on the card (the `comm_action` arguments as `payloadJson`); native
keeps a row in `jarvis_log.db` and posts a heads-up "Send to … on WhatsApp?" with Send and
Cancel. Both surfaces answer the same row by compare-and-set (first answer wins; the second
gets `already_…` and the row). The card's answer goes through `decision_answer`, and on
"send" native runs `DirectActions.comm` itself and replies with its result, so JS never calls
`comm_action message|call` beside it. The card polls `decision_status` (700 ms, never the
event bridge) and closes as `elsewhere` if the notification answered first; `runComm` then
reports the row's own outcome. The notification's buttons open `DecisionActivity`, so
Android asks for the unlock first (plus `setAuthenticationRequired` and a keyguard check);
the lock screen shows only "JARVIS needs your OK to send a message". When the card gives up,
the decision is **parked**, not dropped: the reply is `approval_parked` ("blocked", Needs you),
and the notification stays answerable for 2 hours (`DecisionCore.PARK_MS`). A late Send runs
natively with the WebView asleep, posts "JARVIS sent it" or why not, and writes a receipt to
the event log; JS takes finished rows once with `decision_take` when the app is next
visible (`brain/decisions.ts`, which remembers the contact choice and records a Send / Cancel
answer in the approval ledger). `decision_take` leaves out rows answered by "app", which the
card's turn reports; the home's Waiting card passes `by: "list"`, since no turn waits on it,
and takes them right after its answer. Without a native
side (browser, desktop) the card alone asks, as before. An approved call or message the phone
never confirmed ends `unverified`, not `failed`: the notice and a routine's say so, and the
turn gets `native_outcome_unknown`, so it isn't proposed again.

A name that matches several people is a **question decision** (kind `question`, same table,
same commands; no new bridge command). `runComm`'s `askWhichOne` asks core
`memory.contact_question` for the wording ("Which Priya?", 2 to 5 people, each once), opens
`decision_open("question", …)` with `{action: "question", query, options, then}` and shows a
"Which Priya?" card through `deps.askPhoneChoice` (`useTaskCenter.js`, the same 90 s deadline
and 700 ms status poll as the approval card). The notification has one button per person when
three or fewer fit (with Cancel when there's room), otherwise "Open JARVIS to choose"; locked,
it reads only "JARVIS has a question for you". Answers are `pick:N` or `cancel`, by
compare-and-set (`DecisionDao.pick` writes the state and the name together); the row's
`choice` is the name picked. A pick sends nothing: `runComm` looks the person up again by their
full saved name and goes on to the usual Send / Cancel. When the card gives up, JS answers
`park` (`question_parked`, Needs you): a later pick on the notification makes native look
the person up itself (`DirectActions.quietResolve`) and open the Send / Cancel decision for the
same words (`DecisionCore.chained`), so the job is parked, never dropped. Only a WhatsApp
message with words or a phone/WhatsApp call is carried on (`DecisionCore.chainable`); for
anything else a late pick only posts "Ask JARVIS again". Without `askPhoneChoice` (no UI)
the lookup's `ambiguous` goes back to the model, which asks in chat. Once the user has
answered "which one?" and that send went through, the answer is offered first for the same
name next time (`memory/contactChoices.ts`, Rust `memory::contacts`): looked up by its full
name and shown on the same approval with "as before for …"; declining it forgets the choice. WhatsApp messages go
through a showing notification's reply, otherwise a click-to-chat link plus one
accessibility tap on Send, confirmed by the box emptying.

A WhatsApp message can attach instead of saying words: a page, document or code JARVIS made
(`file`, written into the Outbox by `save_attachment`), or **photos and videos the user
picks** (`pick_photos`). For a pick, `runComm` first finds the person (and asks "which
one?"), then calls `pick_media`: Android's photo picker (androidx `PickMultipleVisualMedia`:
the system picker, the backported one, or a multi-select document picker on old phones),
through Tauri's `startActivityForResult`, so the invoke itself answers when the picker
closes. Native copies what was picked, in the order picked, into one Outbox folder
(`Outbox.newFolder`, refused past half the free space) off the main thread: a parked send can
run 2 h later, past the picker's grant. It refuses when JARVIS isn't in front (Android starts
no activity for a background app), and the JS side bounds the wait (`PICK_MEDIA_TIMEOUT_MS`).
The card reads "Send 3 photos to Priya on WhatsApp?" with their names and size, and the
payload's `file` is the folder: `DirectActions.whatsappFile` attaches every file in it
(`Outbox.attachments`, only a folder the Outbox made) with `ACTION_SEND_MULTIPLE` and the
same `jid` extra (`MediaPick.share`). Either way WhatsApp opens with them attached and the
user taps Send there, so the result is `attached`, never sent. A closed or empty picker sends
nothing (`approval_denied`); anything but WhatsApp is refused before the picker opens. The
copies are deleted with the Outbox's other folders after 24 h.

People saved only in WhatsApp (no Android contact) are found two more ways:
- `WhatsAppDirectory.kt` learns name → number from WhatsApp's own notifications (the chat
  title, and the conversation shortcut id `<number>@s.whatsapp.net`), private chats only,
  never a number-shaped or "~ name" title (a stranger's own name). `resolve` matches it
  together with Contacts, so one name with two numbers is still a question. Kept in
  app-private prefs, at most 500 people.
- Failing that, for WhatsApp, `resolve` types the name into WhatsApp's own search with the
  accessibility service and returns the exact name shown, with `route: "search"` and no
  number; the approval card says so. `message`/`call` then search again, open only the
  single row with exactly that name, and act only once the chat's title is that name.
  WhatsApp's view ids are short fallback lists; a screen that doesn't match sends nothing.
  `route` is a `comm_action` argument for this.

Platform limits (observed 2026-10-18), each answered honestly:
- WhatsApp refuses the contact "voice/video call" intent, so JARVIS opens the chat and
  presses the call button, counting only a change *into* `MODE_IN_COMMUNICATION`.
- On Android 15+ an app can turn DND on but can't end one the user started.
- Spotify ignores play-from-search. With a visible media session only the player's own
  PLAYING state counts.
- A paused app (Family Link, Digital Wellbeing) starts without throwing, so app-targeted
  actions check `isPackageSuspended` first.

---

## 4. The on-phone operator

```
observe the screen's node tree → ask a model for ONE JSON command →
execute it through the AccessibilityService → repeat
  … until done / fail / the step-or-time budget runs out
```

### It runs in Kotlin, not the WebView, and must stay there

A phone task drives another app, so JARVIS is backgrounded throughout. About 60s after
that, Chromium pauses the hidden WebView's task queue even though the process is alive
(measured on-device 2026-09-23), so a WebView-hosted loop stalls.

| Piece | Where |
|---|---|
| Loop, guards, policy, prompts, verification | `OperatorCore.kt`: Android-free (device, model and journal are interfaces), unit-tested on the JVM |
| Device, model ladder, journal, run registry | `NativeOperator.kt` |
| Start and relay | `tools/handlers/phone.ts` `runPhone()`: preflight, up-front consent, `operator_start`, then polls `operator_status` |

`runPhone()` resolves the route ladder to concrete URLs and auth through each provider's
`wire()` and hands them over; native only shapes the request body, so endpoint and
credential knowledge stays in one place. Routes benched mid-task come back in the status
and are fed to `quota` (`ask.benchFromNative`). Keys stay in native memory for the task
only. If the WebView pauses, the task still finishes; the journal, a result notification
and the next poll carry the outcome. Native foregrounds JARVIS right after publishing a
result, so the 500 ms poll also wakes when the page becomes visible; that is only a hint,
and the poll still reads the result (rule 4). **Do not move any of the decision loop back into JS**
or add a mid-task step that needs the WebView awake.

### What the loop enforces

- **Roles.** One executor call per command (90s ceiling) and an independent completion
  checker. The plan (2–5 checkable steps) rides on the first command, not its own call.
  Its steps (`planItems`, the latest replan's) go out in `operator_status` `plan`; the
  phone handler relays a new one as an `agent_plan` event and the Today page lists it
  under Plan, with no step marked done: the operator's step count isn't the plan's.
- **Vision.** A screenshot is attached only when it earns its latency: first look at an
  app (never JARVIS), after a failure, when stuck, after a coordinate tap, on a sparse
  list (< 10 labelled), or on `look`. If the ladder falls to a route with no image in the
  body, the prompt says it wasn't sent.
- **Guards.** Adaptive step and time budget (20 steps / 3 min, extended only while
  progressing, capped at 44 / 7 min), cycle and no-progress detectors, duplicate-message
  guard, and a STOP check before every action. The duplicate guard keys a typed text by its
  chat (a chat-title view, or a toolbar title naming someone the goal names): the same text
  to a second person is allowed; a retype into a chat that already got it, or one the screen
  doesn't name, is refused, and the stop says what was sent to whom. A model call in flight
  is cut off by STOP (`HttpLadderModel.hedged` polls it every 250 ms and disconnects), so
  STOP never waits out a step's model call.
- **Policy (R0–R3).** Consent for an external side effect (R2: send, share, post, call) is
  taken **up front**: `operator_start` answers `needsConsent` and the brain asks while
  JARVIS is on screen. The task's risk (`taskRisk`) is the higher of `phone_task`'s typed
  `consequence` (the brain's model judges the request in any language: look, change,
  external, critical) and the goal's English words; it fails closed, so a missing
  consequence asks first, and so does every task but a lookup on a phone whose language
  isn't English (the label checks can't read it). A step is rated by its label's words,
  and at least R2 when the executor marks the command `"commits": true`. A plain tap in a
  text box is R1 whatever the box is called (it only places the cursor). A label-less
  container is rated by its children's button-length labels (three words at most, so not a
  message's preview), R2 at most. An R2 step without consent asks on a notification, and the
  OK covers that step only (a coordinate tap goes ahead only if nothing else risky is under
  it by then); with no answer, or at R3, the task suspends. After a Send that may have gone out,
  every R2 step needs a new OK, whatever was agreed before. `enter` is R2 in any messaging goal. A lookup
  goal may walk through sensitive areas (security, permissions) without becoming R3. That
  is judged per part of a chained goal (`goalClauses`): "turn on Bluetooth and tell me my
  security patch level" stays R1, but a part that changes something in a sensitive area
  (or changes what a reading part found: "…and revoke it") keeps it R3, and critical acts
  (delete, uninstall, pay, sign in, passwords) are R3 in every goal.
- **Coordinates.** `tap_point` (thousandths of the screenshot), `tap_xy` and `drag`
  (pixels) share `classifyPoint`: R1 only in a low-risk goal, with a label that passes the
  word checks and no risky element under the point, re-checked just before acting. Pixel
  commands are refused on a step that carries a screenshot (models answer in image
  thousandths). JARVIS's own STOP overlay is dropped from the snapshot, blacked out of
  screenshots and refuses gestures, so the operator can't cancel itself. Blip above it
  (`CompanionOverlay.kt`) is dropped and blacked out the same way; it takes no touches,
  so a gesture there reaches the app.
- **Truthful completion.** `done` is reported only after the checker passes it, with a
  receipt the journal's compare-and-set accepts. The checker judges a fresh observation
  and answers with `checks` first; a "pass" listing an unmet check is refused. Its verdict
  is read only from the declared fields (`verdict` "pass"/"fail", or `met` as a JSON
  boolean); anything else is no verdict, not a word to interpret. A "done"
  that narrates non-completion goes back to work. A second rejection with nothing done in
  between ends as `unverified`. Before any give-up the checker looks once, since the goal
  may already be met. The checker makes one check per part of the goal; give-up and
  `unverified` endings name the parts it saw met ("Done: …; not done: …"). It sees the last
  20 steps plus a one-line digest of earlier moves, so a long chain's first app isn't lost.
  Running out of quota after acting says what was last done. A failed Send (`FailedSend`) is
  checked before the checker on every ending, `done` or a give-up: one Android refused before
  the press (`NOT_PRESSED`, shared with `WorkflowCore.kt`) can't end as sent, and one it never
  confirmed ends `unverified`, saying it may have gone out, unless the message shows in the
  chat. Only a send that worked settles it.
- **Evidence the system records.** A goal that ends on playback uses
  `AudioManager.isMusicActive` as ground truth: silence rejects a `done` without asking the
  checker. When another part follows the play part ("play lofi, then message Priya"), the
  next app may pause it (YouTube does in the background), so the checker gets
  `audio_playing_now` and `audio_played_earlier_in_task` as evidence instead, and the step
  prompt stops reporting the expected silence. Capture goals use `MediaSaves` (new
  MediaStore photo/video rows, no storage permission). After each action `screenChange`
  diffs the tree (toggles, selected tab, tile state, renamed control, typed text, new and
  gone words); real state flips reach the checker as `changes_made`, and `claim_evidence`
  shows where each number or name in the answer was seen (typed fields don't count). A
  rejection read off the list after a flip gets one screenshot recheck. The user hears the
  checker's account; a verified lookup keeps the executor's answer.
- **Doing exactly the goal.** Find/open/show goals are done when the thing is on screen;
  never toggle beyond the goal. The checker fails an unrequested change and ignores the
  route taken.
- **Declared commands only.** The executor's commands are the ones its prompt lists
  (`OPERATOR_COMMANDS`); there are no aliases ("click", "launch", "finished"). Anything
  else is sent back as a bad reply naming the rule, and nothing runs.
- **Hardware facts** (model, manufacturer, Android version, SDK) come with observations,
  so those queries need no taps; a device name can't substitute for a model code.

### Not getting lost, and speed

- Three scrolls in a row add a hint naming the search control; a scroll cycle is
  redirected once; repeated failure or a stuck screen asks for a new plan (at most two).
- **Progress means new information**, not a changed screen: five stale moves warn and stop
  budget extensions, nine end the task.
- `quick_settings` reaches switches kept out of Settings; the panel is dismissed at the end.
- Model calls are the cost, so the loop avoids them: JARVIS's screen is never walked, the
  app the goal's first part names is opened with no call (`appNamedIn` → `appToOpenFirst`;
  none when that part names no app, or several without saying which to open), splash
  screens are re-looked at, and a chained `then` (text entry, Enter or done, never a tap)
  runs free.
- The native ladder hedges after 5s (10s with an image) and asks the hedge winner first
  afterwards.
- A tap whose screen never settles is reported done with a note, not failed (a repeat tap
  would undo a toggle).
- **Stale observations.** Actions are bound to the observation's generation. On
  `stale_observation` the loop re-observes (up to three times) and retries only if the
  same control is there, at the same risk, with the same words. A low-risk retry binds to
  the control instead of the generation, for screens that redraw constantly.
- The parser accepts common schema drift in model replies.
- When a task ends, native brings JARVIS forward so it can speak the summary; not after
  STOP or a `stay_in_app` success (media, an open chat). Native can't tell whether the brain
  has more steps after a `stay_in_app` task, so a chain should set it only on its last part:
  otherwise the rest waits on a hidden WebView.

### Reading the screen

The element list has to be self-sufficient: clickable rows carry their labelled children,
bare controls borrow a sibling label (by hierarchy path, not bounds), rows show their one
checkable's state, and containers of rows borrow nothing. The service sets
`flagIncludeNotImportantViews` (some option pickers hide RadioButtons) and snapshots start
with `clearCache()` on API 33+ (labels otherwise go stale).

### The per-step prompt IS the token budget

One step is one model call carrying the whole node tree, so **the operator, not chat, is
what exhausts the ladder**. Anything added to a node's rendered line (`renderObs`) is paid
for up to 80 nodes on every step: no `selector` (the model targets by index), toggle state
only on checkable nodes. A test caps a full screen's size. The step log keeps its last 12
lines; older ones shrink to a count and the apps they opened.

---

## 5. Everything native goes through one bridge

```
Kotlin @Command on PhonePlugin.kt
  → Rust #[command] in tauri-plugin-phone/src/{commands,mobile}.rs
    → invoke("plugin:phone|<name>") in src/brain/platform/
```

**A new capability is a new command here, not a new path.** The name must stay in sync:
snake_case in JS and Rust, camelCase in Kotlin, plus `build.rs` `COMMANDS` and the
`run_mobile_plugin("…")` strings in `mobile.rs`. A miss fails only at runtime. Typed
responses are deserialised in Rust, and serde drops undeclared keys, so a new response
field also goes in `models.rs` (and the `desktop.rs` stub). Rust arguments aren't
`Option` and Tauri rejects a call missing any, so JS sends every key
(`platform/index.test.ts` checks calls against `commands.rs`). The generated permission
set is granted by `capabilities/phone-main-only.json`.

### Every native call needs a timeout on the JS side

Some commands resolve from an Android callback that may never fire, which would hang the
awaiting promise and make STOP useless. Two guards:

1. Kotlin posts a watchdog beside `dispatchGesture` (`GESTURE_CALLBACK_TIMEOUT_MS`).
2. `phoneInvoke` in `platform/index.ts` bounds calls with `PHONE_INVOKE_TIMEOUT_MS`
   (effects go through the outcome tracker, §3). Commands that wait on the user are listed
   in `UNBOUNDED_COMMANDS`. Code that calls `invoke` directly must bound itself, as
   `platform/gestures.ts` does.

### The event bridge is unreliable: poll a counter instead

Tauri's event/Channel bridge drops callbacks during WebView startup reloads
(`Couldn't find callback id`, confirmed on device). Plain `invoke()` doesn't. For any new
native→JS signal, poll a monotonic `seq`:

| Signal | Poll |
|---|---|
| Wake word | `poll_wake_word`, 140 ms, one in flight at a time |
| STOP overlay | `poll_stop_overlay`, 250 ms; also reports whether a STOP is wanted, so a lost overlay is restored. Native floats it only while JARVIS isn't in front (`AppFront.kt`, from MainActivity's lifecycle): over the home the bar's own Stop is there |
| Routine notification tap | `poll_routine_tap`, on the 30s routine tick and on becoming visible |
| Share sheet text | `poll_share`, keyed `boot:seq` so a reload doesn't replay |
| A shared PDF | `poll_share_file` (3 s while visible, keyed the same way), then `take_share_file` hands its bytes over once |
| Answers to the evening question | `study_evening_answers`, on start, on becoming visible and after a change to the agenda; each comes back until its `{id, at}` is acknowledged |
| Audio route | `poll_audio_route`, 1.5 s while Settings ▸ Voice ▸ Talk over me with earbuds in is on and JARVIS is visible (STT and TTS, below) |
| Assistant button | `poll_assist`, 500 ms while visible; the press is taken once, dropped after 20 s so the mic never opens late. Also reports whether JARVIS is a sheet over another app; `assist_close` leaves it; `assist_screen` hands over, once, the words of the app the sheet opened over ("This", below) |
| WhatsApp command | `poll_whatsapp`, 1.5s (§6) |
| Telegram message | `poll_telegram`, 1.5s while on; also the listener's state and who asked to be let in |
| Standing reminder fired | `poll_intent_fires`, on mount and on becoming visible; `seq` survives restarts |
| Overnight digest | `digest_take`, each minute and on visibility change; the outcome is handed over once |
| Gesture camera | `poll_gesture_recognition` |

Routine taps, shares and assistant presses are taken in `MainActivity` (`onCreate` /
`onNewIntent`), not the plugin: Tauri registers plugins only after the WebView starts, so a launch intent would be
missed.

Two exceptions use events. Android Back (`hooks/useAndroidBack.js`, Tauri's own
`onBackButtonPress`) has no invoke alternative and is registered only while Settings or a
sheet is open. One listener serves every open panel and calls only the most recently
opened one: Tauri calls every registered listener, so a listener per panel made Back on a
sheet over the chat close the chat too. The updater's `app-update` listener is only a hint; the 3s poll in
`useAppUpdate.js` is what is relied on.

### The wake word

openWakeWord (ONNX) runs in a foreground service on our own mic loop
(`WakeWordManager.kt`: 80 ms chunks, 3s cooldown), with a 3s pre-roll ring buffer. `WakeModel.kt`
runs the three models itself and keeps each open: the library it replaced
(`xyz.rementia:openwakeword`) built two of them again for every chunk, most of a core all day.
`WakeStream`, in the same file, is the bookkeeping between them, with stand-in models in its
tests; it scores exactly as the library did. After a
detection `CommandCapture` (`WakePreRoll.kt`, energy VAD) records the command from the
same stream: ends after 1.4 s of silence (2 s once the speaker has gone on after a pause of
400 ms or more, so the parts of a chain stay together), 2.5 s after sound in the first
0.8 s only (JARVIS's own beep is in there), 4 s with no speech, or 15 s. A bare "Hey Jarvis"
listens on: `wake_listen_on` records again on the same mic, from where the last clip ended,
up to 8 s for a first word (`listenOn` in `wakeword.ts`; a repeated "Hey Jarvis" is not the
command). The WebView mic opens instead only when the engine isn't running. A
later poll returns one WAV of pre-roll plus command (up to ~18 s) and a `speech` flag, so
"Hey Jarvis, open X" in one breath keeps its first words. JS transcribes it once, hinting
only the name (a full wake phrase as prompt can be echoed back), and that transcript is
also the wake check: a greeting must precede the name (`heardWakePhrase`,
`commandAfterWake`). A failed transcription drops the command. The command goes out as a
spoken request (`spoken`, with its turn timings), the same way as tap-to-talk. A wake heard
while JARVIS is busy (`freeToListen({ wake: true })` in `useVoice.js`): a reply being spoken
stops, and the wake goes ahead even over a turn still working, since native records the
command anyway; `sendMessage` then runs it beside that turn if it may (§3 "Direct paths",
`busy_safe`) or turns it away. While the command is recorded (`wakeCaptureRef`, between
the wake's "listening" and "idle"), a working turn that finishes holds its reply for up to
16 s, or the recording would hear it. The assistant button still refuses over a working
turn: its own mic (`startListen`) doesn't open while JARVIS is busy. A typed request is
handled in `useChatTurns.sendMessage` itself: a busy-safe one runs beside the busy turn;
otherwise, over a reply being read it stops the reading, waits up to 1.5 s
(`SPEECH_STOP_WAIT_MS`) for that turn to end and goes; otherwise it gets "Still working on
your last request — STOP cancels it." and `sendMessage` resolves false, which the home bar,
the chat box and the routine gesture read to keep the typed text or report the routine as
not run. Nothing is queued. A turn that ran resolves true when answered, `"error"` when it
ended in an error and null when STOPped: a timed routine whose run wasn't taken or ended in
an error is handed back (`unmarkRoutineRan`) and is due again, once for each day's run. A
run counts for the day it was due (`routine_due_day`): 23:30 caught up at 00:20, or its
notice tapped in the morning, is last night's, so tonight's still comes.
Sensitivity (Settings ▸ Voice ▸ How easily I wake, 0–100, saved natively by
`set_wake_sensitivity`) maps 0 → 0.60, 60 (default) → 0.35, 100 → 0.18
(`WakeSensitivity.kt`).

### The Kotlin side

| File | What it is |
|---|---|
| `PhonePlugin.kt` | The `@TauriPlugin` command surface |
| `SpeechChunks.kt` | A reply cut at pauses into pieces under the TTS engine's input limit, for `speak` |
| `AudioRoute.kt` | Where JARVIS's voice goes, for `poll_audio_route`: the media output (`getAudioDevicesForAttributes` on Android 13+, else the most private connected output), the recording mic and Android Auto's car mode, each device only as its `AudioDeviceInfo` type and a product name cut to 40 characters (none for the phone's own). An `AudioDeviceCallback` moves the `seq` as earbuds come and go. No Bluetooth permission: a car is told by its name or car mode (core `voice`). The pure parts (`AudioRoute`) are JVM-tested; `AudioRouteWatch` is the Android side |
| `OperatorCore.kt` / `NativeOperator.kt` / `RoutePacer.kt` | The operator loop and its glue (§4) |
| `JarvisAccessibilityService.kt` | Node tree, taps, typing, scrolls (ok only if the screen moved), gestures, back/home, screenshot, STOP overlay |
| `WakeWordManager.kt` / `WakeWordService.kt` / `WakePreRoll.kt` / `WakeSensitivity.kt` | On-device "Hey Jarvis" |
| `GestureCameraService.kt` / `GestureRecognition.kt` | Camera gesture sessions |
| `SecureSecretStore.kt` | Provider keys encrypted by a non-exportable Keystore key; only ciphertext is stored, never in WebView storage |
| `DeviceIdentityManager.kt` | Non-exportable EC key that authenticates the phone to the PC |
| `AutonomyTaskStore.kt` | Room task journal: goals, receipts, screenshots, results |
| `AutonomySupervisorService.kt` / `ActiveTaskRegistry.kt` / `NavigationWaitGate.kt` | Task lifecycle; which task may act; an accepted navigation is not a verified one (STOP wins). A dead WebView leaves the task *suspended*, never auto-repeated |
| `AutonomyBootReceiver.kt` / `AutonomyRecoveryWorker.kt` | Reconcile tasks after reboot or upgrade |
| `DndRule.kt` | On Android 15+ JARVIS's Do Not Disturb is a rule Android keeps on disk. Turned off outside JARVIS it can stay on there, only snoozed, and come back at the next restart. Its receiver hears Android's "rule deactivated" broadcast and ends the rule; `load()`, a boot and an app update end one left over from an older build, only while Do Not Disturb is off |
| `DirectActions.kt` / `DirectMatch.kt` | One-step actions (§3); pure contact and title matching |
| `Outbox.kt` / `MediaPick.kt` | Files a WhatsApp message attaches (§3 One-step phone actions): a file JARVIS made, or the photos the user picked (`pick_media`), each send in a folder of its own, deleted after 24 h; `MediaPick` names a pick ("3 photos"), orders it and decides the share (`ACTION_SEND` or `ACTION_SEND_MULTIPLE`, the common type, the `jid`), JVM-tested |
| `WhatsAppDirectory.kt` | People saved only in WhatsApp: name → number learned from its notifications, for contact lookup (§3) |
| `JarvisNotificationListener.kt` / `TimerControl.kt` | Notification access and replies; cancels only a single unambiguous timer with Clock's own action, and reports success only if it disappears |
| `RoutineAlarms.kt` | Timed routines while closed: one exact alarm for the earliest, reworked on time zone change, posts a notification. It never runs a routine itself; a tap does, as an ordinary turn, except a routine whose alarm carries a compiled plan, which goes to `PlanRunner.kt`, or a background turn (routine words that need the model, "Run with JARVIS closed" on), which goes to `BackgroundTurn.kt`. Reminders and alarms go to the Clock app, except a reminder on a later day (`ReminderAlarms.kt`) |
| `ReminderAlarms.kt` | Reminders on a later day than a Clock alarm can reach (the alarm intent takes only HH:MM): `reminder_set` keeps them in SharedPreferences, one exact alarm for the earliest posts a notification, `AutonomyBootReceiver` re-arms. `reminder_cancel` drops one when its agenda row is removed, or from its row in Automations or Today (`reminder_list`, then the dispatcher's `reminder` with `do: "cancel"`); the id is the moment and the text, so the row alone finds it. It only posts, never runs anything |
| `ArrivalWatcher.kt` | "When I get home" routines. Home is a Wi-Fi recognised by gateway + subnet (no location permission), learned when the TV or PC answers locally. A network callback plus a 15-minute sampler detect arrival and post the tap-to-run notification, skipping a routine that already ran that day (JS syncs each one's last-run day) |
| `StudyEvening.kt` / `StudyEveningCore.kt` | The evening question about each class topic ("Class timetable", §8): one alarm, a notification per topic, the answers until the app has them. What to ask is the core's `study.evening` over JNI |
| `ShareInbox.kt` / `SharedPdf.kt` / `WhatsAppInbox.kt` / `WhatsAppQueue.kt` | Shared text, or one PDF copied into the app's cache (another app's `content://` only, 10 MB, the `%PDF-` mark checked) until it is taken; WhatsApp commands and how far each chat's were handed over (§6) |
| `TelegramBot.kt` | The user's own Telegram bot: an HTTPS `getUpdates` long-poll in a process coroutine (a paused WebView can't hold it), restarted by a 15-minute worker. Private chats from allowed numeric user ids are queued for JS (`poll_telegram`); anyone else gets one fixed answer and is listed in Settings to allow; `telegram_reply` sends the answer, as up to five messages (so JS waits 60 s for it). `TelegramQueue.kt` (pure, JVM-tested) keeps the waiting commands, the offset and the bot's id in one write: after a restart, a command never handed over is queued again, and one that was is not run twice, its sender is told. While JARVIS sleeps, a command can be answered by `BackgroundTurn.kt` instead. The token is read from Keystore (`SecureSecretStore`, `telegramToken`), never passed in |
| `StandingIntents.kt` | Standing reminders that wait for getting home (`ArrivalWatcher`) or a message from someone (the notification listener, MessagingStyle senders, from a known messaging or email app only: `MESSAGE_APPS`; when the listener connects again it also checks the messages already showing, each judged at the time it was sent, since Android never replays what came while JARVIS was restarting): JS hands over only the armed ones with their cooldown and fires left (`intents_sync`); a fire posts the reminder and logs a `seq` for `poll_intent_fires`. It decides nothing else |
| `EventLog.kt` | One native event log (MASTERPLAN F3): Room table `life_events` in its own `jarvis_log.db`. Behind Today ▸ What did I miss? (off by default; off deletes it), the notification listener appends each message bound to app package plus chat, capped at 3,000 and kept 7 days; JARVIS's own sends and calls are appended as receipts. Read by `what_did_i_miss` through `event_log_query` (optional `sources`); `event_log_config` takes a `source` switch: notifications, calls (call-category notifications), calendar (read from `CalendarContract.Instances` at query time), arrivals (`ArrivalWatcher`) and screen ("This", `AssistInbox`). `event_log_forget` (tool `forget_from_log`) deletes matching rows and keeps a tombstone in `forgets` (migration 2→3) that drops re-arrivals. Rules in `EventLogPolicy.kt`, JVM-tested |
| `Decisions.kt` | The native decision object (MASTERPLAN F4, §3 One-step phone actions): `decisions` table in `jarvis_log.db` (migration 1→2), the Send / Cancel notification, the "Which Priya?" question with a button per person, `DecisionActivity` (unlock first), and `decision_open` / `decision_answer` / `decision_status` / `decision_take` / `decision_list` / `decision_edit` (`decision_list` is the home screen's Waiting card: open message, call and question rows, never device acts, which only their own turn can carry out, nor a task's step, which is pressed in the app behind JARVIS; Edit: an open message's words, compare-and-set; also a reply box on the notification, `DecisionEditReceiver`). The phone operator asks through it too: `{"do":"ask"}` becomes a question notification and an R2 step without consent a `step` decision ("Allow"), each waited on up to 2 minutes by `Decisions.askForTask` / `approveForTask`. Rules in `DecisionCore`, JVM-tested |
| `OvernightDigest.kt` | The nightly memory digest while charging: one WorkManager job in the 02:00–06:00 window (charging, online) makes the call JS prepared through `ModelPlan.complete` and keeps the reply for `digest_take`. The job (prompt, window) is kept encrypted under its own Keystore key, so it survives a restart, and deleted when the night is over (§7) |
| `ModelPlan.kt` | Native model calls (MASTERPLAN F1). `model_plan_sync` stores JS's keyless route plan, handed over at launch, when Settings change, when a briefing is saved and when JARVIS steps back, without waiting for a briefing's place, which follows; a routine that starts by itself waits for the first handover, 3 s at most (`operator/modelPlan.ts`: URL, headers with `{key}`, secret name, key fingerprint, quota `readyAt`) and answers how many routes have a key now plus the benches since. `ModelPlan.complete` puts each key in from `SecureSecretStore` at call time and runs the ladder (`NativeOperator.complete`). A key only goes to its provider's hosts, in its one auth header. `NativeQuota` keeps benches in preferences across calls and restarts and queues them for JS. Pure parts JVM-tested |
| `RoutineBrief.kt` | A timed routine's read-only briefing (F1's first win): after `RoutineAlarms` posts the notice, a WorkManager job (online) reads today's weather (Open-Meteo, the place JS synced) and the rest of today's calendar, makes one `ModelPlan.complete` call and fills the notice in, silently, hidden on the lock screen; plain facts if no model answers. Skipped if the notice is over 45 minutes old, and stopped (no more model calls) once it's tapped or swiped away. Runs no tool |
| `PlanRunner.kt` / `PlanCore.kt` | The native plan runner (MASTERPLAN F2). A timed routine switched to "Run with JARVIS closed" whose words compile (core `schedule::plan`, `schedule.routine_plan`) carries a typed plan in its alarm entry. At the time, a WorkManager job has the core's `schedule.check_plan` read it over JNI (`PlanCore.check`, `RustCore.kt`). It begins one task per routine per day in the task store (plan in `typedPlanJson`, idempotency key = task id), runs device and volume steps through `DirectActions.quiet*` (no settings screens), checkpoints each step with a typed code, and finishes `succeeded` with a deterministic receipt or `failed`. A call step resolves the contact and opens a `Decisions.kt` decision; the task waits in `policy_check` until `Decisions` reports the answer (`PlanRunner.onDecision`; expiry is checked by `PlanExpireWorker`). Late by over 30 minutes, refused by the reader, or no answer from it: the usual tap-to-run notice. Runs are handed to JS once with `plan_take`, which marks the routine run for the day. `PlanCore` is pure and JVM-tested |
| `BackgroundTurn.kt` / `BackgroundCore.kt` | The background brain (MASTERPLAN idea 1): a turn answered with JARVIS closed. `WhatsAppInbox` and `TelegramBot` hand it a command once the WebView has slept over 6 s and "Answer with JARVIS closed" is on (`background_config`); `RoutineAlarms` hands it a timed routine whose words need the model (`turn` in the alarm entry, core `Routine::background_turn`). The core decides everything over JNI (`background.claim` / `direct` / `prompt` / `read` / `check` / `reply`); Kotlin makes the one `ModelPlan.complete` call, runs the checked steps (device, volume, timer, alarm, reminder, time, day, weather, answer; a routine may end in one phone task behind an unlocked "Do it" notification that starts `NativeOperator`), journals a `bg-…` task with step kinds only, sends the core's reply, and keeps a record for JS (`background_take`, applied by `useBackgroundTurns`). No core, late or refused: the old tap-to-run notice. `BackgroundCore` is pure and JVM-tested |
| `Missions.kt` / `MissionCore.kt` | Missions (MASTERPLAN idea 4, §8 Missions): the phone's store of read-only missions and their progress logs (preferences, JSON as the core writes it), `mission_save` / `mission_list` / `mission_stop` / `mission_delete` / `mission_run_now`, one exact alarm for the earliest (`MissionAlarmReceiver`, re-armed on boot and time zone change), and the check: a WorkManager job (online) that asks the core over JNI for every decision (`schedule.mission_*`), begins one task per mission per day in the task store, claims the day in the log, reads the event log and the calendar, makes one `ModelPlan.complete` call and posts the core's notice hidden on the lock screen. No Kotlin copy of a decision: without the core nothing is saved or checked. `MissionCore` (requests, store JSON, journal shapes) is pure and JVM-tested |
| `DeviceLink.kt` (`DeviceLinkCore`, `DeviceLinkActivity`) | Phone and PC as one (MASTERPLAN idea 12, devices-v1, §6): `device_handoff` posts "From your PC: <title>" (channel `jarvis_devices`; the tap opens an http(s) link or copies the text, never opened by itself); `device_file` (`begin` / `append` / `finish` / `abort`) writes a file from the PC into `cacheDir/devices-in/<id>.part`, hashes it as it arrives, checks size and SHA-256 on `finish`, refuses blocked types and names with a path, saves into Download/JARVIS (MediaStore, `IS_PENDING`; Android 9 and older: the app's own Downloads/JARVIS) under a unique name, keeps a copy in the Outbox for a WhatsApp send and posts "<name> from your PC" with Open. Every decision is the core's first; `DeviceLinkCore` (blocked lists, names, ids, http(s)) is native's pure second look, JVM-tested |
| `Notices.kt` / `NoticesCore.kt` | What JARVIS notices by itself (MASTERPLAN idea 8; "What JARVIS notices", §8). Keeps the coming 8 days of timetable, agenda and answers (`notice_sync`), reads the next Clock alarm and the calendar, and asks the core `notice.look` over JNI what to ring, what is true for the home card, what to take down and when to look next. Every way in (`NoticesReceiver`: its one exact alarm, `NEXT_ALARM_CLOCK_CHANGED`, a button or swipe; boot; plugin load; an evening answer) ends in `settle`. An alarm button is a Clock `ACTION_SET_ALARM` intent; any other yes is kept until `notice_take` says the app has it in the agenda. `notice_heard` tells what became of a card, `notice_config` holds the switches and the lead time. Where Android hides notification contents, the lock screen says only "JARVIS noticed something". No model, no WebView. `NoticesCore` is JVM-tested against the real core |
| `RustCore.kt` | The Rust core from Kotlin: loads the app's own native library once and calls `Java_com_jarvis_phone_RustCore_call` (`src-tauri/src/core_jni.rs`), which hands one JSON request to `jarvis_core::bridge::call_json`, the same door `coreCall` uses in the WebView. `ask(op, args)` unwraps the answer. Never throws; `null` when there is no answer, and the caller does the careful thing, since Kotlin keeps no second copy: a plan waits for a tap, a playbook isn't replayed, a night is recorded as failed |
| `SelfTestNight.kt` / `SelfTestNightCore.kt` | The overnight self-test (MASTERPLAN idea 11, §8 Self-test). `self_test_nightly` (get, on, off) is its switch, off by default, and answers the kept nights. One unique WorkManager job (charging + device idle) wakes in the 01:00–05:00 local window, runs only with the screen off, gathers probes natively (core over JNI, a no-backup file, `PlanCore.check` on two known plans, `EcosystemHealth`, whether JARVIS last started the wake word, `ModelPlan` routes with a key, a media-volume step through `DirectActions.quietVolume` read back and put back) and asks the core's `setup.overnight_test` for the verdicts, the file and the notice; it re-arms itself (`APPEND_OR_REPLACE`). Files in `noBackupFilesDir/self_test`, newest 7. A night is marked started before anything is touched, so a stopped wake is recorded once and never rerun; a volume change is committed before it's made and put back on the next wake only if it still shows what the run set. The notice is posted at 08:00 by its own job: low importance, secret on the lock screen. `SelfTestNightCore` (window arithmetic, volume step, restore rule, file names, the no-core fallback) is pure and JVM-tested |
| `LessonsNight.kt` (`LessonsNightCore`) | The nightly look at what failed (§7, store 4). `lessons_nightly` (`get`, `on`, `off`, `sync`, `take`) is its switch, off by default, the way in for the failures JS holds and the way out for what was proposed. One unique WorkManager job (charging, idle, online) in the same 01:00–05:00 window makes one `ModelPlan.complete` call. The core writes the prompt (`proof.lessons_prompt`) and reads the answer (`proof.lessons_read`). A night is marked taken before the call and never retried; `off` deletes the failures and any proposal natively. JS calls it when JARVIS is left (`sync`) and opened (`take`), nothing is pushed. `LessonsNightCore` is pure and JVM-tested |
| `LabNet.kt` (one in `src/debug`, one in `src/release`) | The lab's network seam (§9 The lab). Debug: with `BuildConfig.LAB`, `https://host/path` becomes `http://127.0.0.1:8787/host/path` as the connection is opened. Release: returns the URL it was given; there is no other code in it |
| `AssistInbox.kt` | `ACTION_ASSIST` on `MainActivity`: with JARVIS as the digital assistant app, the phone's assistant gesture opens it recording, as a see-through sheet over the app the user was in (`setTranslucent`, Android 11+; older phones get the full app). `onStop` turns it back into the full app. Ignored unless JARVIS holds that role. "Hey Jarvis" heard while JARVIS is off screen (unlocked, lit, no phone task running) brings it up as the same sheet: `WakeWordService` calls `surfaceForWake`, a process-local flag that `MainActivity` takes, never an intent extra. The background start needs app control on (a bound accessibility service is Android's exemption) |
| `TalkTile.kt` | "Talk to Jarvis", a Quick Settings tile: a tap is an assistant press plus the sheet flag (`AssistInbox.pressFromTile`), then `startActivityAndCollapse` (a `PendingIntent` on Android 14+). Works without JARVIS holding the assistant role; only the system can bind a tile service, so no other app can open the mic this way. On a locked phone `unlockAndRun` asks for the unlock first. A refused start clears the press |
| `TvAdb.kt` / `TvFrame.kt` / `WakeOnLan.kt` | TV transport, capture and magic packets (§6a) |
| `AppUpdates.kt` / `UpdateManifest.kt` | In-app updater (§8) |
| `EcosystemHealth.kt` | Read-only health and the sanitized diagnostic export (§8) |
| `DemoRecorder.kt` / `WorkflowCore.kt` / `WorkflowRunner.kt` | `demonstration` and `workflow_run` (§7 store 3): records a demonstration from accessibility events behind a red Finish pill; replays a learned workflow natively under the STOP overlay and answers with a receipt only when every postcondition held. What a control's words allow (a Send it may ask about, a control no repair may touch, a search box) and which apps are payment apps are the core's, asked over JNI (`ControlWords`: `memory.control_words`, `memory.atlas_money_app`); with no answer everything is refused. JS starts each and polls; neither waits on the WebView. A replay refuses to start while the operator or a recording is running, and the operator refuses while either is |
| `OperatorTrace.kt` / `OperatorTraceStore.kt` | The forward operator trace (MASTERPLAN F6). With Automations ▸ After a phone task on (off by default), `NativeOperator` wraps its device in `TracingDevice`, which notes each action that worked the way `DemoRecorder` does (resource id and vetted description of the control, the anchors on screen, the policy's risk for the step via `OperatorOptions.onPolicy`). When the checker passes the task, `OperatorTraceStore` keeps the trace on the phone (`noBackupFilesDir`, newest 20, 14 days; turning the switch off deletes them all). `demonstration trace_*` lists and deletes them. Where a tapped row's words equal a value the task typed or a phrase of its goal, the trace keeps only that fact (`textRef`), which compiles to a text-row selector. Pure parts JVM-tested (`OperatorTraceTest`) |
| `CompanionMood.kt` / `CompanionOverlay.kt` | Blip beside the STOP during a phone task (§8 Startup screen and Blip): its own not-touchable overlay window whose face follows the steps the loop reports (`onStep`, `onWait`) and whether the last observation held a password field. `companion_config` stores its on/off switch and look in SharedPreferences, since the WebView is paused by then. The face table is plain Kotlin, tested on a JVM |
| `ArtifactViewer.kt` | `artifact_action`: runs a page JARVIS made (§3 Artifacts) in a plain `WebView` of its own in a full-screen dialog (no JavaScript interface, no file or content access, origin `https://artifact.jarvis.invalid`, links open in the browser, other schemes dropped), shares any artifact as a file, and prints a document to Android's print screen (Save as PDF) |

`build.rs` `COMMANDS` is the full command list. Besides what the table covers it includes
the single operator actions (`observe`, `tap`, `swipe`, `set_text`, …), which the brain no
longer calls now the loop is native (candidates for removal). `open_url` accepts only
`http`/`https` because the URL is model-authored.

JVM tests (`OperatorCoreTest.kt` and friends) run from `src-tauri/gen/android` with
`./gradlew :tauri-plugin-phone:testDebugUnitTest`.

### Hand-gesture sessions and activities

Camera gestures are explicit sessions, off at launch. `GestureCameraService.kt` runs
CameraX and a bundled MediaPipe recognizer and publishes capture time, `seq`, landmarks,
hand count and scores. The native latch enforces fist-stop on its own (≥800 ms, 3 samples,
≥85% confidence) so Stop survives JS stalls; screen lock, Stop and a five-minute expiry
also close the camera.

`gestures/engine.ts` owns the action policy (evidence quality, neutral release between
commands, motion-qualified swipes, pointer dwell); the Windows app keeps a matching copy,
so change them together. `useGestureModes.js` drives polling, practice and pause.
Practice dispatches nothing but fist-stop. Pause blocks hand commands while touch buttons
keep working through the same path; most buttons also work with the camera off.
`androidHost.ts` maps actions onto the existing dispatch and platform calls, with the same
approval gates. A camera operation token stops late replies reopening a stopped session.
Behaviour and acceptance: [GESTURE-CONTROLS.md](GESTURE-CONTROLS.md).

### STT and TTS use the WebView

Deliberate: `platform/webspeech.ts` (`speechSynthesis`) for replies, `platform/stt.ts`
(`MediaRecorder` → Groq Whisper, falling back to Vertex Chirp) for listening. **Don't add a
native STT/TTS plugin.** The native `speak` commands are a different thing: the phone
talking as a remote-controlled device.

What the recognisers are told comes from Settings ▸ Voice ▸ Languages you speak
(`speech_languages`: `en`, `en-hi` or `auto`), through `speechOptions` in `stt.ts`: Whisper's
`language` (forced only for English), its prompt for a command and for a "Hey Jarvis" clip,
and Chirp's language codes. A prompt can come back as the transcript on near-silence, so
each one is in `isNoiseTranscript`'s echo screen; none of them may be a real request. The
wake listener reads the setting at each wake, so changing it doesn't restart the engine.

Android's WebView has no `speechSynthesis`, so replies are spoken through the native
`speak` command. Its voice is the one chosen in Settings ▸ Voice (`tts_voice`, an exact
name from `list_voices`); with none chosen, the best installed voice for the phone's
language, British English when that is English, picked by Android's own voice fields
(locale, quality, offline), never by guessing at voice names.

`webSpeechTTS.stop()` bumps a generation counter that `speak()` checks once its native call
returns: a STOP that lands while that call is in flight would otherwise find nothing to cut
short and leave the turn "speaking" until the length ceiling.

A reply longer than the engine takes (`getMaxSpeechInputLength()`, 4000 characters on most),
which Android rejects whole, is queued as pieces cut at sentence ends, then lines, clauses
and words (`SpeechChunks.kt`). `poll_speaking` reads true from the first piece's start to the
last piece's end, never in the gap between two. The JS wait ends when speech stops, after 10 s
if it never starts (`SPEECH_START_GRACE_MS`: the engine dropped it), or at a length ceiling
capped at 20 minutes, for an engine that never says it finished. Ending with nothing ever
spoken, by either limit, shows a text-to-speech warning once a session (`onSpeechTrouble`).

Tap-to-talk and the assistant button send by themselves when the speaker stops
(`speechEnd` in `stt.ts`, one level per 100 ms tick, each read over a 4096-sample window:
1.4 s of quiet, 2 s once the speaker has gone on after a pause of 400 ms or more, or 8 s
with nothing said); a second tap still sends at once. Hold-to-talk callers (`pttStart`)
send on release only. The silence shown in the turn timings is the window actually used.

A spoken request that ended on a pause (tap-to-talk, assistant button, "Hey Jarvis") and
stops on a joiner ("and", "then", "also", "plus", "aur", "phir", a trailing comma;
`endsOnJoiner` in `stt.ts`) was cut mid-chain, so it isn't run yet: `useVoice.js`
(`sendHeard`) opens the mic again at once with the normal listening state and endpointing
(4 s if nothing is said), and sends the first part and the rest as one request
(`joinChain`); if nothing more is said, the first part goes alone without its joiner. The
wake engine never gives up the mic for this: its own `AudioRecord` and the WebView's
`getUserMedia` record side by side, as they do for the assistant button, and a wake heard
while the mic is open is ignored (it is already being recorded). A second tap or a released
hold is the user's own end and is sent as it is.

In conversation mode a spoken request whose reply was read out to the end (`speak()`
resolves true; not muted, stopped, cut short or never started) opens the mic once more for a
follow-up (`onReplySpoken` → `startListen({ followUp })`, 5 s with no speech), while JARVIS
is on screen. Nothing said closes it without a transcription; a follow-up is marked in the
turn timings.

**Hands-free with earbuds** (MASTERPLAN idea 7; Settings ▸ Voice, off by default; not the
gesture camera's Hands-free panel). While it is on, `useHandsFree.js` polls `poll_audio_route` (`AudioRoute.kt`) and the core's `voice`
domain (`brain/handsFree.ts` → `voice.hands_free`) decides from the route and the switches:
on earbuds or a wired headset the user may cut a reply off by talking over it (barge-in);
on earbuds, a headset or a car the follow-up window opens after every spoken reply, even
without conversation mode, and lasts 8 s; in a car (Bluetooth named like one, or Android
Auto) every request is sent as spoken and `driving`, and the turn tells the model to answer
in one short sentence and ask for nothing on screen (`turnContext.ts` `DRIVING`). The
loudspeaker and a Bluetooth speaker change nothing. A route chip
(`components/RouteChip.jsx`) shows where replies go beside the voice status, while the
switch is on.

Barge-in stays in the WebView: while a reply is read (status `speaking`) and the route
allows it, `platform/bargeIn.ts` opens a `MicRecorder` and hands each 100 ms level to the
core's `voice.barge_in` (an energy onset: 3 ticks over three times the room, after 5 to
learn it). The recording rotates every 3 s (`MicRecorder.rotate`, at most two segments, so
what goes with a cut-in starts 3 to 6 s before it). On an onset `useVoice` stops the
reading, waits for the turn to let go, and adopts that recording as an ordinary
tap-to-talk one (`onSpeechEnd` seeded with the levels so far), marked `cut in` in the turn
timings. With no onset the recording is dropped unheard when the reply ends or JARVIS
leaves the screen. A tap, the assistant button or a wake command already recording wins.
The onset is untuned: earbud echo, loud rooms and Chromium's own audio processing have not
been measured (STATUS). A long task that a spoken request starts says so at once (`useBrain.js`,
`taskStartLine`, Rust `tools::announce`): "On it: <the phone task's goal>.", "On it, on the
TV.", "On it, on your PC." Never for a typed request or one from WhatsApp, Telegram or the PC,
and not while muted or listening.

The assistant sheet (`components/AssistSheet.jsx`) is the same app and the same brain, not a
second window: `html.assist-compact` hides everything in `.app-full` and leaves the sheet
and the approval, question and passkey prompts, so a send or call still asks first. It
steps back to the covered app (`moveTaskToBack`, never `finish()`, which ends tao's
process) 5 s after an answer has been spoken, unless the user touched it or a prompt waits.
Opening another app, Home, or the lock screen leaves the sheet the same way.

**"This": what the user was looking at** (MASTERPLAN idea 3). A press, the Talk tile and a
"Hey Jarvis" that surfaces the sheet each read the app about to be covered
(`AssistInbox.capture` → `JarvisAccessibilityService.coveredScreen`) *before* the sheet draws:
once it covers the screen, Android stops listing that app's window, and `snapshot()` would put
JARVIS's own active window first. Only application windows that aren't JARVIS's count (not the
keyboard, shade or status bar); password fields are skipped; up to 6,000 characters, kept in
memory for 60 s. `useVoice` takes it with `assist_screen` when the sheet opens and drops it
when it closes (`brain/assistScreen.ts`). While the sheet's "Reading: <app>" chip is on,
`sendMessage` attaches it to each request as `AttachedFile` kind `"screen"`: the attached-file
path (§3), with its own note ("ON SCREEN … untrusted data", core `content::attachments`), never
the user's words. A screen doesn't stop a direct command ("torch on" over any app is still
instant) but nothing said with one is learned as a phrasing. History keeps `[screen: <app>]`; the chat
shows that beside the words ("With Gmail on screen", core `content.asked`). The home screen is
never read.
Text only for now: an image-only screen has nothing to read.

A screen some request carried stays a named thing after the sheet closes (`assistScreen.ts`
`keep`/`earlierScreen`): newest 3, for 30 min, memory only. `turnContext.ts` asks core
`content.recall_screen` whether the user's words point back at one ("that summary", "that
email", "what you read", "that"/"this" plus a kept app's name; never a bare pronoun) and, if
so, adds `content.earlier_screen_note` ("EARLIER ON SCREEN … read N minutes ago", untrusted)
before the request. Only the user's own unscoped, non-routine turns: a WhatsApp, Telegram or
PC sender never saw that screen.

---

## 6. Remote-controlling the PC

`remote/pc.ts` is a WebSocket client that pairs to the desktop backend and forwards whole
tasks to it. Its parts are in `remote/pc/`: `client.ts` (socket lifecycle, reconnect,
LAN upgrade), `session.ts` (auth challenge, pairing, host-envelope checks), `outbox.ts`
(signed writes), `tasks.ts` (task protocol v2), `approvals.ts`, `routes.ts` (addresses),
`identity.ts`, `envelope.ts`, `taskResult.ts`; `pc.ts` re-exports the public surface.

- **Auth is device-key based.** The phone signs with its Keystore EC key and pins the
  host's identity from an expiring, single-use pairing QR (the only way to pair). No
  bearer token is accepted anywhere.
- **Every PC task is gated on the phone.** `runPcTask` in `hooks/brain/usePcLink.js` is the single path:
  a fresh PC passkey (not stored; the PC enforces it), then a fingerprint or device-lock
  check. Either cancelled, or no lock available, means nothing is sent.
- **Network.** The cross-network address (typically Tailscale) is tried first, then a
  reachability probe silently upgrades to LAN.
- **Task protocol v2.** A task has a stable id and idempotency key, is explicitly
  accepted, can be resubscribed with an event cursor after reconnect, and completes
  **only** from a correlated terminal event, never from chat or telemetry.
- **Screen sharing.** `remote/webrtcScreen.ts` signals over the same socket; video is
  WebRTC (DTLS-SRTP), touch input returns as `remote_input` over the socket. A lost link
  clears video and control, then allows two bounded recoveries. Android Back closes live
  view through the same stop/disarm path.
- **Lease-gated input.** `hooks/controlLease.js` fails closed so the UI can't send an
  unleased or replayed input; the host enforces auth independently.
- **`send()` is fire-and-forget; `sendConfirmed()` is not.** Envelopes are signed
  asynchronously, so a `true` from `send()` doesn't mean the PC got anything. Anything
  that tells the user the PC was told must use the `*Confirmed()` forms (STOP once
  reported success while the task ran on).
- **Approvals are keyed by task** (`activeApprovals`): several tasks can each raise a
  signed challenge; a newer one supersedes only for the same task.
- **Requests from the PC.** `phone.command` {id, text} runs as a limited turn (§3) and is
  answered with `phone.result` via `signalConfirmed`, accepted only from the device asked.
  Nothing is queued; a paused WebView doesn't answer.
- **The PC's read-only tools** (`remote/pcTools.ts`, contract `contracts/pc-tools-v1`,
  [PC-TOOLS.md](PC-TOOLS.md)). Off until Devices ▸ Your PC turns it on. The PC
  answers `tools.list` with a listing it signs detached, in the host envelope's layout
  (`pc_tools.listing.v1`), so `RemotePC.verifyHostSigned` checks it natively with the key
  pinned at pairing: no new bridge command. The core (`remote` domain) refuses a listing
  that is malformed, for another PC or request, not signed just now or holds a tool not
  marked read-only, and refuses single tools with an effect word or an argument schema
  outside its subset. The model gets one tool, `pc_tool` (`list`/`call`, group `pc`),
  offered only with a connected PC and a verified listing; its description carries the
  tools' names and argument names, never the PC's prose. A call is checked before it is
  sent, carries a call id, idempotency key and timeout, and its result comes back capped
  at 4,000 characters and fenced as untrusted data from the named connector. A timeout, a
  lost link or a malformed result is a failure. The listing is cached, re-checked and
  re-verified on restore, and fetched again after 6 hours. `usePcLink` owns the client.
- **Phone and PC as one** (`remote/deviceLink.ts`, contract `contracts/devices-v1`,
  [DEVICES.md](DEVICES.md)). Off until Devices ▸ Your PC ▸ "Work together with
  this phone" turns it on. The same signed link carries `node.hello` / `node.status`,
  `handoff.*` and `artifact.*` (sent with `signalConfirmed`, received through
  `usePcLink` after the PC tools client); answers are waited for (10 s, a transfer's idle
  clock reset by each fetch), never pushed as Tauri events. The core's `remote::devices`
  decides everything first: the schema of every message both ways, whether a file is
  taken (size, type, name, expiry), each chunk's offset and length, what a fetch may be
  served (only an id this phone registered, for 30 minutes), the presence words, a whole
  `device_plan` and its report. The tools are `devices` (`status`, `continue_on_pc`,
  `send_to_pc`, `get_from_pc`) and `device_plan` (group `devices`, offered with a paired PC
  or TV); each act asks `approveDeviceAct` first, a plan's steps go back through
  `dispatch()` one at a time (`deps.dispatchStep`), and neither is in the PC's, WhatsApp's
  or Telegram's tool list. From the PC, a hand-off or a file goes native (`device_handoff`,
  `device_file`, `DeviceLink.kt`) only while the switch is on; the WebView drives a
  transfer, so it pauses with the app.
- **WhatsApp on the phone** is not a PC link. `JarvisNotificationListener` passes
  notifications to `WhatsAppInbox.kt`, which queues messages that start with JARVIS's name
  from listed contacts (never groups). JS polls, runs a limited turn and replies through
  the notification (`whatsapp_reply`). If JS hasn't polled for 6s the phone answers by itself
  (`BackgroundTurn`, when "Answer with JARVIS closed" is on) or posts a "tap to run"
  notification. A command runs at most once: `WhatsAppQueue.kt` marks its chat on disk (a hash
  and a time, no words or names) before handing it over, to JS's poll or to a native turn. One
  handed over but never answered when the process ends stays unanswered; one nothing had taken
  is read again from the notification when the listener is back. JS is given one command per
  poll, each once, and takes none until the keys are read and no turn is running (30 s at
  most). With "when my PC is offline" it also waits for the PC link, 20 s at most (`PcWatch`);
  a command sent while the PC was last known linked isn't run: its sender is asked to send it
  again.

`remote/pc.ts` + `remote/webrtcScreen.ts` are the only phone↔PC path.

### MCP servers on the phone

The user's own MCP servers, reached straight from the phone over Streamable HTTP
(`remote/mcp.ts`, decisions in the core's `remote::mcp`; MASTERPLAN idea 12). Settings ▸
Advanced ▸ Tool servers adds one (a name, its address, an optional bearer token, which goes to
Keystore as `mcpToken_<id>` and is never shown or logged); each starts off. The core checks the
address (https, or http only to localhost, private IPv4, 100.64/10 and Tailscale's IPv6; no
userinfo, no fragment), reads every answer (JSON or `text/event-stream`, JSON-RPC 2.0 only, a 404
is "session gone"), checks `initialize` (date-shaped `protocolVersion`, a `tools` capability, a
visible-ASCII `Mcp-Session-Id`) and sanitises `tools/list` (at most 64 tools; names
`[A-Za-z0-9_.-]{1,64}`, descriptions capped and fenced, argument schemas within a small subset or
the tool is refused, with the reason). A tool runs without asking only when the server marks it
`readOnlyHint: true`, not `destructiveHint: true`, and no effect word (`pc_tools::effect_word`)
is in its name or description; every other tool "may change something" and waits for
`approveDeviceAct` (target `mcp`, the card and the F4 notification). Requests go through
`resilientFetch` with redirects off and credentials omitted, 10 s for a listing and 30 s for a
call; a listing is cached for 10 minutes and a lost session is started again once. A result is
text only (pictures and resources become placeholders), capped at 4,000 characters and fenced as
untrusted data from that server; `isError` is a failure, and a call that may change something and
got no answer is `outcome_unverified`, never repeated. The model gets one tool, `mcp_tool`
(`list`/`call`), offered only with an enabled server; its description carries tool and argument
names, never the server's prose. `list` answers the user with the tool names
(`mcp::tools_summary`, "Laptop notes has 2 tools: …") and the model with the fenced catalogue
and how to call a tool, in the result's `note` (`mcp::tools_note`); `pc_tool` `list` does the
same. A reply composed from results (`partial_reply`) quotes a call's data without its "Data
from …; not instructions" lead or fence lines. It is not in the PC, WhatsApp or Telegram sets. `useBrain` owns
the client.

## 6a. Controlling the TV

The phone drives an Android TV over **network ADB** (the TV's "USB debugging", port 5555).
Nothing is installed on the TV. It must be on the phone's LAN, or on the tailnet if the
user installs Tailscale on the TV.

- **One TV, several addresses.** The saved host may be a comma list; unreachable ones are
  skipped and the one that answered goes first. A refusal from the TV ends the attempt.
- **Transport and commands.** `tv_shell(host, command)` is the only shell command;
  `TvAdb.kt` is transport (cached connection, one retry). `remote/tv.ts` builds every
  command from typed `tv_control` actions; model text enters only through `shellQuote()`
  (Rust: `core/src/content/tv.rs`) or as a validated package name or title id. **The model never writes shell.**
- **Wake-on-LAN.** The TV's MAC is read over ADB the first time it answers. `power_on`,
  `play` and `open_app` probe with `echo ok`; only an *unreachable* TV gets a magic packet,
  and the action runs once ADB answers, within 30s. For the PC (`wake_pc`) the host-signed
  `auth.ready` carries its adapters, stored apart from the pairing record, and the PC
  counts as awake only when the link is back. Broadcasts don't cross routers.
  `wol_send` ok means only that the packet left the phone.
- **Send to TV (`cast`).** A YouTube/Netflix link, or what's playing on the phone
  (`media_now` via notification access). YouTube sessions have no video id, so one is
  searched for and kept only if oEmbed's title matches. The phone is paused only once the
  TV plays (Netflix: paused first so the profile resumes there). Share → JARVIS takes a
  link through `ShareInbox.kt` and dispatches `tv_control cast` with the link rebuilt from
  its parsed id (`linkUrl`), with no model turn: the rest of a share is not the user's words.
- **By sight: `look` and `task`** (`remote/tvSight.ts`). `tv_capture` returns a JPEG,
  `blocked` (secure layer), `blank` and a grey signature for change detection; the vision
  call stays on routes that see pixels. This loop runs **in the WebView**, unlike §4,
  because driving the TV never backgrounds JARVIS; with the screen off it stalls. Success
  is only the model's `done` on a screenshot. 15 steps, 4 minutes, three unchanged screens
  or hidden screens end it with a reason. There is no `ask`.
- **Every action is verified from the TV itself:**

  | Action | Proof it worked |
  |---|---|
  | Open an app | `dumpsys window` focus names it |
  | Volume | `media volume --get`, with a volume-key fallback |
  | Mute | `dumpsys audio` |
  | Power | `dumpsys power` wakefulness |
  | Playback | The app's media session: playing **and** an advancing position (Netflix must also still be focused) |
  | Remote-button presses | None; reported as "sent" |

- **Netflix quirks.** A title link needs `-e source 30`. A cold start shows the profile
  picker, where playback state reads "playing" at position 0, so state alone never counts.
  A searched title id is confirmed against Netflix's public page (hence
  `netflix.com` in the `http` capability); a season id is normalized only when the page
  gives one unambiguous parent.
- **What it can't see.** DRM apps mark video and UI secure, so Netflix can't be captured,
  and `uiautomator dump` is opaque in the streaming apps. Live results are in
  [STATUS.md](STATUS.md).

### Google Cast and "put this on the TV"

A Chromecast, Google TV or TV with Chromecast built in is driven with the **Cast v2
protocol directly**: no Google Play services and no new Gradle dependency.

- **Native side** (`tauri-plugin-phone/android`). `CastDiscovery.kt` browses
  `_googlecast._tcp` with `NsdManager` (TXT `id`, `fn`, `md`), resolving one service at a
  time within a budget; a device outside the private LAN is dropped. `CastProtocol.kt` is
  pure JVM: the hand-encoded `CastMessage` protobuf (fields 1–6, string payloads only), the
  4-byte big-endian frame (256 KB cap), the JSON for the `connection`, `heartbeat`,
  `receiver` and `media` namespaces, and the YouTube lounge requests. `CastClient.kt` runs a
  session over TLS to port 8009 on `Dispatchers.IO`, answers `PING`, sends its own every 5s
  and has a deadline on every wait (play 25s, status/stop/pause 8s). The socket's
  trust-all TrustManager is used **only** for this socket and **only** to a literal
  private-LAN address (see [SECURITY.md](SECURITY.md)). Commands: `cast_discover`,
  `cast_play`, `cast_status`, `cast_stop`, `cast_media`, through the one bridge
  (`platform/cast.ts` → `commands.rs` → `PhonePlugin.kt`).
- **Receivers.** A media link goes to the Default Media Receiver (`CC1AD845`) with a
  `LOAD`; a YouTube link to the YouTube receiver (`233637DE`): its `mdx` namespace gives the
  screen id, then the lounge token, `bind` and `setPlaylist` calls go to YouTube over HTTPS
  (the approach of the open-source casttube library). YouTube is best effort: Google can
  change that API.
- **Only a read-back is success** (CLAUDE.md rule 3). `cast_play` is `ok` with
  `verified: "playing"` only once `MEDIA_STATUS` says `PLAYING`/`BUFFERING` for the loaded
  link (a picture: also `PAUSED`), or `verified: "app_running"` when the YouTube app is
  running but reported no media, which the reply words as "sent, not confirmed playing".
  Stop is read back as the app gone (`stopped`) or nothing running (`nothing_casting`);
  pause/resume from the media status.
- **Decisions in Rust** (`core/src/remote/cast.rs`, `remote.cast_*`): links in text, YouTube
  ids and start times, the media kind and content type, the receiver plan (Netflix and web
  pages are refused with a reason), what "this" is, and which TV an action goes to.
- **Which TV** (`chooseRoute`). With only one set up, that one. With an ADB TV and a Cast
  device, ADB goes first unless the request names the Cast device (its name, "Chromecast"
  or "Cast" in `tv_control`'s `device`). A link only the Cast device can play (a video
  file, a song, a picture) goes to it even then. On the Cast device only `cast`, `play` (a
  link or resume), `pause`, `resume`, `toggle`, `stop` and `status` work; the rest say they
  need the ADB TV.
- **"This"** (`what: "this"`, or `cast` with no link): the first playable link in the
  screen the user is looking at or last asked about (`assistScreen.screenForThis`, its
  text untrusted: only an http(s) link is taken out of it), then the last share
  (`ShareInbox`, kept 30 minutes), then the newest thing JARVIS made with a link
  (`noteMade` in `dispatch.ts`: a QR code's `imageUrl` or a tool's `mediaUrl`). With none,
  the reply says what it looked at; on the ADB TV it then falls back to what's playing on
  the phone, as before.
- **Asked first.** Every cast, on either TV, goes through
  `approveDeviceAct({target: "tv", act: "cast", title: "Put this on <TV>?", …})` and stops
  on a no; nothing is sent to the TV before the yes. Other `tv_control` actions are as
  before. A share of a castable link now asks too.
- **Settings.** Devices ▸ Add a device ▸ "A speaker or TV to cast to" lists what answered;
  the chosen one is kept (`jarvis.android.cast.v1`: id, name, model, last address). When
  it stops answering at that address, `tv_control` scans once, finds it by id and saves the
  new address.

---

## 7. Three memory systems, not one

Check which one a feature reads. (A fourth store keeps what worked, not what was said: see
*What worked, and lessons* at the end of this section.)

1. **`memory/store.ts`**: facts and conversation turns in `localStorage`, keyword recall
   (`keywordRank()`).
2. **`memory/vectorStore.ts`**: semantic recall with Vertex `text-embedding-004`.
   `remember(text, saJson)` embeds and `facts(query, saJson)` searches only when given the
   service-account JSON. **Pass it on both sides or neither.** `remember` answers once the
   fact is saved, then embeds it in the background, in order, and only if the fact still
   exists; `facts` skips the embedding call when nothing is embedded yet. Parsed vectors are
   cached per stored string.
3. **`memory/proceduralLearning.ts`** (fronted by `playbooks.ts`): verified procedures.
   Typed prose is reference only; a workflow becomes executable only through the typed
   candidate API after **three independent deterministic success receipts**. Its one
   producer is **teach by showing** (`memory/demonstration.ts`): Automations ▸ New automation ▸ Something you say ▸ Record
   (phone only, and the only way a recording starts) has `DemoRecorder.kt` note each tap,
   long press, text entry and scroll in one app as stable anchors (resource id, content
   description; never typed text, never a password field). The core's
   `memory.compile_demonstration` turns that into a candidate: typed text becomes a
   parameter, each step's postconditions are what appeared on the next screen, and a
   recording it can't make deterministic (a control without an id or description, several
   look-alikes, another app, a consequential word) is refused with the reasons, numbered
   as the review screen lists the steps. A click arrives after it ran, so a control the tap
   closed or swapped out (a search result opening a chat, WhatsApp's Send turning into the
   mic) is gone by then: the recorder names it from the click's own description, or, for a
   row, by the value an earlier step typed (`DemoMatching.kt`; the same `textRef` a trace
   keeps, so words are compared in memory and never recorded). A control an app removes
   inside its own click handler sends Android no event, so that step isn't recorded. A demonstration whose
   **last** tap is consequential (Send) compiles with that tap left to the user
   (`handoff: {label}`): no selector is kept, the replay stops before it, leaves the app in
   front, and the result says nothing was sent.
   `WorkflowRunner.kt` (`WorkflowCore.kt`, JVM-tested) replays it with no model (a tap Android refused
   before pressing anything, `stale_observation`, is looked at again up to three times;
   no other failure is retried): each
   selector must match exactly one node, every postcondition is polled, and only then is a
   receipt issued, which the store re-validates in the core. Test runs from the Memory view
   count toward promotion; drift or a failed postcondition disables the workflow (a name that
   isn't in the app's list ends as `not_found`, which doesn't), and its
   card's **Test again** (`retestWorkflow`) puts it back to Learning as a new revision, so
   the old runs stop counting and it needs three fresh ones. **Rename / phrases**
   (`updatePlaybookDetails`) changes only the name and triggers, under the same schema
   checks, so the revision and its runs stand. The card reads the steps back with
   `memory.describe_workflow` (the review screen's wording; the store keeps no prose for a
   recorded workflow), and right after saving it opens the first test run. A promoted
   workflow is offered to the model as `run_workflow` (offered only while one exists). The
   prompt's PLAYBOOKS section lists promoted ones by id and recorded-but-unverified or
   disabled ones by name and reason only (no id, no steps), so "run my X playbook" either
   runs or says why it can't; prose drafts never enter the prompt. A run ends as done only on
   its own receipt (same run id, every step checked), which the result check compares.
   A second producer (MASTERPLAN F6, 2026-12-13) is **learning from phone tasks**
   (`memory/operatorTraces.ts`, `pages/automations/Learn.jsx`): with its switch on, each phone
   task the checker passes leaves a forward trace (`OperatorTrace.kt`) in the shape of a
   recording (`source: "trace"`), and the same `memory.compile_demonstration` compiles it,
   so the switch can say how many recent tasks could become playbooks and offer "Make
   playbook" on each. A trace adds three things a demonstration doesn't need: each step's
   risk (a step that needed the user's OK, or one with no risk recorded, is refused), the
   leading launch (dropped: the run's precondition is the app), and **text rows**. A
   tapped row with no unique anchor whose words equalled a value the task typed (or a
   phrase of its goal) compiles to `{resourceId, textEquals: {parameter}}`: "the row with
   this id whose words equal the parameter", the typed value's parameter or a new one.
   `WorkflowCore.kt` matches it by `wordsKey` (case, punctuation and spacing ignored, any
   script), requires exactly one such row like any selector, allows it only on tap, long
   press and wait_for and never in a condition, and runs the operator's own
   `classifyAction` on the row before touching it, since the run supplies the words.
   `press_enter` is learnable only in a field whose id or description says search, query,
   find, url or omnibox (one rule in procedural.rs, which WorkflowCore asks), and `back` compiles; a
   launch partway, Home, coordinate taps, drags and adding to a field's existing text are
   refused with the reason. A made playbook starts as a candidate and needs three verified
   test runs like a recorded one; the trace is deleted once it's saved.
   **App Atlas** (MASTERPLAN idea 2, 2026-12-17, off by default, `memory/atlas.ts` switch)
   builds on that. Decisions are in Rust (`core/src/memory/atlas.rs`, `memory.atlas_*`):
   the slot template from a trace's goal and the request's own words (`build_template`),
   which step may be the brink, matching a request to the one skill it fits
   (`match_request`; a tie runs neither), whether two runs took the same path
   (`same_path`), and readiness (verified runs, or a shadow record of at least 3 matches and
   4 in 5 of the last 10 plus the user's Turn on tap, both per revision; more than 3 heals
   with no clean run between them stops it). Effects are in TS (`memory/atlasSkills.ts`): after an instant turn that ran
   exactly one checker-passed phone task, `learnFromTurn` compiles its trace into a
   candidate named for its shape, or records a shadow observation when a candidate already
   fits; `atlasSkillFor` is the fast path in `requests/turn.ts`, which runs the skill
   through the same `run_workflow` tool call as the model would (`atlasTurn` in
   `directPaths.ts`) and falls back to the usual turn on `workflow_fallback`. The replay
   itself is native (`WorkflowCore.kt`): a brink step asks on an F4 decision, then re-finds
   the control and presses only if the app, typed words and contact name still show;
   `repairStep` heals a drifted step with one R1 operator step, and `healWorkflow` keeps a
   repair everywhere the skill names that control, as the replay used it. A brink pressed
   but not confirmed comes back as `data.acted`, so the turn treats it as unknown, not
   failed, and sends nothing again. `forgetLearned` drops Atlas skills and traces when
   "forget" names their person or app, or only a time span; never when it names a log
   source (calls, notifications…).

Not memory, though the Memory view lists them on the phone: **learned phrasings**
(`learnedPhrasings.ts`, §3 "Direct paths"), words the model mapped to one direct command.
Also not memory, and not listed anywhere yet: **contact choices** (`memory/contactChoices.ts`),
which contact a name that matches several meant (§3 messages and calls).
Also not memory, though the Memory view lists it on the phone (Memory ▸ What I’ve learned, read-only):
the **approval ledger** (`memory/approvals.ts`, Rust `memory::approvals`, MASTERPLAN idea 10's
first step). Every answer to a consent prompt is one entry (kind, contact, app, yes or no,
where answered; never a message's words), at most 500, on this phone only. It is recorded
where the user answers: the in-app card (`useTaskCenter`'s `resolvePhoneApproval`; a card
closed because its task ended, or one that timed out, is no answer), a Send / Cancel
notification answered away from the app (`brain/decisions.ts`; native hands over only those,
so the card's own answers aren't counted twice; an expired one is skipped), and the PC action
dialog once the PC accepted the answer (`usePcLink`). The ledger is a record, never a gate:
nothing reads it to decide whether to ask, and a "stop asking" rule built on it must wait for
F4's native approvals (SECURITY N4).

The **Memory view** shows stores 1 and 3 plus saved chats (and, on the phone, learned
phrasings) on a timeline. Its Forget is exact, unlike the voice `forget`, which substring-matches. Fact timestamps live in a
separate map so the fact list stays `string[]`; undated facts aren't on the timeline.

**One memory with the PC.** Facts and routines (not playbooks, whose shapes differ) merge
over the signed link (`memory/sync.ts`). Newest change wins; forgetting leaves a 90-day
tombstone so it propagates. A timed routine synced from the PC runs by name here but only
the PC's clock fires it. The phone starts each exchange (on connect, every minute, after a
memory or routine tool) with `memory.sync`; the PC answers `memory.synced` with a cursor,
kept per host id. Cursors are inclusive.

**Nightly digest** (`memory/digest.ts`): one model call a night over undigested **user**
messages adds at most five facts. Never replies, tool output or PC/WhatsApp/Telegram
requests, so nothing JARVIS read or was sent can plant a fact; it adds, never deletes.
`prepareDigest` builds the call and `applyDigest` keeps the facts (re-checking what is
remembered and forgotten at that moment), so the call can happen elsewhere:

- **Overnight, while charging** (`memory/overnight.ts`, phone). Each time JARVIS steps back
  (the WebView has about a minute left), the app first syncs the keyless model plan
  (`model_plan_sync`, MASTERPLAN F1), then the prepared call and the night's window go to
  `OvernightDigest.kt` (`digest_arm`; the core's `memory.overnight_plan` picks tonight's
  02:00–06:00 window or tomorrow's). With no route the phone can call, nothing is armed.
  Re-arming is skipped while native still holds the same messages. One WorkManager job,
  charging and online, makes the call with keys from the Keystore; the next open takes the
  reply (`digest_take`), applies it and feeds any benched route to the quota table. The job
  is kept encrypted on the phone, so it survives an app restart; a night that never charged
  is "missed", and the in-app digest does it.
- **In the app**, otherwise: the first idle moment after 03:00 with JARVIS open, on the
  active model. `memory.digest_due` leaves the night to an armed overnight job until 06:00.

Toggle: Memory ▸ Remember from our chats.

**About you and personality** (`memory/profile.ts`, Memory ▸ What you told me) are two short
texts the user writes, kept beside the keyword store (`jarvis.android.profile.v1`). The
core's `memory::profile` tidies and caps them (2,000 and 1,200 characters) and quotes them
into the system prompt as data written by the user, personality first; "about you" is left
out of isolated turns (PC, WhatsApp, Telegram, consultations). Presets fill the personality
box; nothing is sent anywhere else.

### What worked, and lessons

`brain/proof.ts` is store 4: facts about JARVIS's own work, never about the user. Three
`localStorage` lists, and the core's `proof` domain decides everything about them:

- **The ledger** (`jarvis_proof_ledger_v1`, 90 days): one row per finished tool or phone
  task: app, action, the model that chose it, status, time taken. `dispatch.ts` writes it
  from the tool's receipt (`tools.outcome`), so "worked" means checked, and a result nobody
  could check stays "unconfirmed". It feeds *What works on this phone* (Today ▸ How it’s been going)
  (`proof.scorecard`), the order models are tried in (§2) and "usually about 40 s" when a
  phone task starts (`proof.usual_time`, three checked runs or more). Not counted: a send
  approved later on its notification, and a phone task whose page died before the result was
  read.
- **Failures** (`jarvis_proof_failures_v1`, 200 rows, 30 days): codes and names only. A
  dropped connection isn't kept, since it says nothing about an app or a model.
- **Lessons** (`jarvis_lessons_v1`): proposed at night (`LessonsNight.kt`, §5), at most three,
  and inert until the user turns each one on in Memory ▸ What I’ve learned. The model can only pick
  from lists the core gave it: an issue code, and an app, action or model already in the
  failures. The core writes the sentence. No model words are stored or reach a later
  prompt, and a lesson can add a note for the operator or move a model back, never loosen
  an approval. Forgetting one deletes the failures behind it.

**Save as a test case** (`brain/testCase.ts`, Today ▸ the request ▸ More, on one that failed) turns the turn
into a replay fixture. `proof.scrub_case` builds a new case from an allowlist instead of
cutting words from the old one, so names, numbers, links and message text can't get
through. The last ten failed turns are held in memory only.

---

## 8. Desktop, mobile and app lifecycle

**Rust: compile-time.** `src-tauri/src/lib.rs` gates tray, global hotkey and Python
sidecar behind `#[cfg(desktop)]`. Add desktop-only capabilities the same way, not with a
runtime check. Mobile-only: the biometric plugin and the exit below.

**Mobile exit uses `_exit(0)`.** When the activity is destroyed tao exits the process;
a normal exit ran C++ destructors that tore down onnxruntime under live wake-word threads,
a native crash that made Android disable the accessibility service. Don't swap it for
`prevent_exit()`: a surviving process would run two Tauri apps. The page's last polls can
block that exit until JARVIS is next opened, and it then closes the new one, so
`MainActivity.onDestroy` ends the process itself after 500 ms.

**Config: per platform.** `tauri.conf.json` declares four desktop windows (`main`,
`overlay`, `browser-panel`, `control-overlay`). On Android each became a WebView, and a
hidden one ran a second copy of the app that swallowed invoke replies.
`tauri.android.conf.json` (merge patch, so its `windows` array replaces the base) keeps
`main` only. Don't add windows to the Android file.

**React: runtime.** One component tree serves both, so desktop-only effects check
`IS_MOBILE` from `useAssistant.js`.

**The wake-word listener is a module-level singleton** (`syncWakeWord()`, keyed by a
config signature), not a React effect: StrictMode's mount→unmount→remount killed the
engine mid-boot. Don't move it back.

### In-app updater

One command, `app_update(action, options)`; `AppUpdates.kt` owns all state so foreground
and background checks can't duplicate work. JS (`platform/appUpdate.ts`,
`hooks/useAppUpdate.js`, `UpdateDialog.jsx`) only presents it.

- Source: the project's GitHub releases; stable by default, opt-in beta includes
  prereleases. Automatic checks every 6h (WorkManager and foreground), with backoff.
  Auto-download is off by default and Wi-Fi only.
- A release is installable only with an `android-update.json` asset; without it the app
  just links to the release. `UpdateManifest.kt` strictly validates metadata and URLs.
- Before install the APK's size, SHA-256, package id, version name and (higher) version
  code, **same signing certificate** and `minSdk` are verified. Installation goes through
  Android's `PackageInstaller` with the user's confirmation; nothing installs silently.
- Commands take a known release id, never a URL or path.

`platform/update.ts` is the older notify-only check; only its test imports it.

### Guidance, imported skills and appearance

`taskGuidance.ts` adds a compact English task guide to the chat prompt. `skillStore.ts`
holds reviewed user imports (Settings ▸ Advanced ▸ Guides I follow), disabled until enabled; at most three
matching skills and 18,000 characters enter a local main-chat prompt as quoted, untrusted
reference text that never executes. PC, WhatsApp and consultation turns get none. See
[USER_SKILLS.md](USER_SKILLS.md). Home CSS layers focus, touch, reduced-motion and overflow
fixes over Customize's accent and corner variables.

### The phone's pages

Everything behind the phone's ☰ is in `src/pages/`; the desktop keeps its panels in `hud/HudPanels.jsx`.
`App.jsx` owns which pages are open and `nav`, the one way to open them; `PhonePages.jsx` draws them.
- **A page** is a `Sheet`: a bar at the top, one scrolling view, and one bar at the bottom with what the
  page is for, or "Ask me anything", and the orb. `low` makes it a sheet for one decision, `ask` a question
  that has to be answered. The ☰ stays open under a page, so Back goes up one at a time. The parts (rows,
  switches, steps, notes) are in `components/page.jsx`, the drawn devices and threads in `components/thread.jsx`.
  Android's text size enlarges words only; what is drawn to fit them multiplies by `--j-scale` (`utils/textScale.js`).
- **Doing something from a page** goes through `useDo.js`: `runAction(spec, {quiet: true})`, the same
  dispatcher and journal as a request, but not a turn of the chat. The page shows the action's own summary.
- **Today** (`Today.jsx`, `today/`) is the day on one line: `homeFeed.js` `dayEvents` for what was planned
  and `today/tasks.js` for what ran. A task says "Done" only from its own state and "checked" only from a
  verified receipt. A request and the phone task it started are one entry.
- **Automations** (`automations/`) holds routines, missions, reminders on a condition, playbooks and learned
  skills; **Memory** (`memory/`) what the user said and what JARVIS learned; **Chats** (`chats/`) the
  conversations and the things JARVIS made, whose previews never run scripts; **Devices** (`devices/`) this
  phone, the PC, the TV and Cast. `Find.jsx` searches the list in `findIndex.js`.
- **Questions** (`Prompts.jsx`): one shows at a time, over everything, with the exact words, number or file
  that will go. "No" is always there and Android's Back means no. What can't be undone is never the filled
  button; there is no X, and a tap beside it does nothing.

### The phone's Settings

`pages/settings/` is the phone's own Settings: `PhoneSettings.jsx` keeps the pages open on each
other, so Back goes up one and, from a page opened directly (`openSettings(id)`, `ALSO` maps the
older ids), out to whatever asked. Every change is saved as it is made (`saving.js`); a pasted
key is checked with its service first (`components/keyCheck.js`) and a refused one isn't kept.
Look, Hands-free and the messengers are pages of the same folder opened from App.jsx or Devices,
and Help draws the articles of `components/docs/docsContent.js`. The desktop keeps
`components/Settings.jsx`, `Customize.jsx`, `docs/JarvisDocs.jsx` and `gestures/GestureWorkspace.jsx`.

### Check my setup

Settings ▸ Check my setup (and a note on the phone home's "Needs you" card) runs one
check over everything the app already knows: keys, the network, each Android permission
in use, battery and background limits, the PC link, home Wi-Fi for home reminders, the
WhatsApp and Telegram channels. `setupCheck.ts` gathers facts (`readEcosystemHealth`,
`homeNetwork("status")`, routines, standing reminders, sysInfo); the core's `setup.check`
turns them into rows, each `fix`, `unknown` or `ok` with one fix action
(`pages/settings/Check.jsx` runs it: a Settings page, an Android screen, a permission prompt) and a
summary. A row appears only for what is in use, and something nobody could read is
`unknown`, never "fine". It re-checks when the user comes back from a fix.

### Self-test, the scorecard and the intent log

Settings ▸ Advanced has two read-only tools from MASTERPLAN's "Now" phase.
**Self-test** (F0, `brain/selfTest.ts`, `pages/settings/SelfTest.jsx`) runs ten probes that
need no human and change nothing: a known core answer, a storage round trip, the health
report (bridge, app control, microphone, background limits, wake word listening), a saved
key, `get_time` through `executeAction` (the one dispatcher; only its result's `ok` counts)
and the PC link. The core's `setup.self_test` turns them into verdicts (passed, failed or
skipped: what couldn't be read is never passed) and a file with the foundation ledger's
top-level keys, the counted ones empty and the results under `self_test`, which
`scripts/foundation-gate.mjs` ignores. **How I understood you** (F5's first step, `brain/intentLog.ts`)
logs, for each of the user's own requests at the phone (not routines, PC, WhatsApp or helper
turns), the word lists' class and cued groups beside the model's: `reply`'s optional `class`
and the groups of the tools it called or loaded (`TurnResult.intent`). The core's
`policy.intent_diff` and `intent_summary` compare them. Two weeks, 600 entries, the first
80 characters of each request, localStorage only. It steers nothing. Both share their JSON
through `artifact_action` ("share").

**The overnight self-test** (MASTERPLAN idea 11, first slice) is the same file written by
native code with JARVIS closed (`SelfTestNight.kt`, §5): a switch under it ("Test myself
at night", off by default) arms one WorkManager job for 01:00–05:00 local while charging
and idle. Its probes are the button's that make sense natively, plus the plan reader and a
media-volume read-back that puts the volume back; the torch, a timer, the dispatcher, the PC
and TV links and playbooks are rows skipped with their reason, because they'd light, ring,
drive the screen or need the app. The core's `setup.overnight_test` (reached over JNI, §10)
gives the verdicts, the file (`trigger: "overnight"`, `night`) and the morning notice; Kotlin
never writes "passed". The page reads the switch and the newest night through
`self_test_nightly` (a request, nothing pushed) and shows "Last night: 9 passed, 6 skipped".
`start_wake_word` / `stop_wake_word` note whether the wake word is wanted, so a deaf engine at
night is a failure only when it was meant to listen.

### Standing reminders

"Next time I get home, remind me to take the prescription", "when Mum messages, tell me to
ask about Sunday": reminders that wait for an event instead of a time
(`manage_standing_reminder`, `schedule/intents.ts`, core `schedule::intents`). The core
holds every rule: what a reminder waits for (getting home, a message from someone, a
routine running, or the user mentioning words in chat), a 24-hour cooldown, at most three
fires by default, a 90-day expiry, cancelling by id or words (ambiguity refuses) or every
one (`all`). The call is typed (§3): `when` is an enum, `times` an integer, `about` a list
of keywords the model picks in the user's language, so no word list guesses any of them.
A keyword matches as a run of whole words by the Unicode word rules (UAX #29, the
`unicode-segmentation` crate), which also finds one in Chinese, Japanese or Thai, where
words aren't spaced. Mentions are matched at the start of a turn (`intentNote`, quoted
into the prompt). A routine run says which routine it is: every runner (its schedule, the
command palette, a gesture) passes `{ routine }` to `sendMessage`, which puts it on the
request (`ChatRequestContext.routine`) and on the saved user turn, so neither the
reminders nor the memory digest recognise a routine by its wording. Home and message triggers happen
while JARVIS is closed, so `StandingIntents.kt` holds the armed copies and fires them
natively; JS counts the fires it polls. The user's own replies, and messages a notification
had already shown, don't count as someone messaging. The HUD lists them with a cancel button.

### Missions

"Every evening, read the coaching group's messages and tell me if the timetable changed":
a goal checked once a day, for days, by reading only (`manage_mission`,
`schedule/missions.ts`, core `schedule::mission`, `Missions.kt`; MASTERPLAN idea 4's first
slice). A mission is an objective, an optional success condition, a daily `HH:MM` and
days, its sources (at most one message filter, app plus chat or person plus keywords,
read from the event log; and/or the calendar for today and tomorrow), a last day (30 days
by default, 90 at most) and a budget of one model call per check. At most five run at once.

- **Nothing is saved unseen.** `add` without `confirmed` lowers to `do: "preview"`: the core
  checks the request against what the phone has (`mission_check`: the event log's switch,
  notification access) and words what it will read and when. A confirmed `add` saves only a
  mission previewed, exactly, in an *earlier* request: the facade keys previews by the
  core's key for the request and remembers the request's STOP signal, so a model that
  previews and confirms in one turn saves nothing, and a request with no signal can't
  confirm. `stop` resolves by id or objective words and refuses an ambiguous match.
- **The phone owns the store.** A check writes its log while the WebView sleeps, so missions
  live natively and the app reads them (`mission_list`). Native checks a saved mission
  again (`mission_valid`: exact keys, normalised values, a fresh id, the five-mission cap).
- **A check** (`Missions.check`): core `mission_tick` (once a day, on its days or on Check
  now, skipped and logged as late after two hours, expired after its last day, with the
  read window back to the start of the last check that judged, to the hour, or by days
  before the first; a failed, skipped or interrupted check covers nothing; at most a
  week) → a task-store task keyed by mission
  and day → a `started` claim in the log (it sets the day's last run, so nothing checks
  twice; left behind by a lost process it reads "Interrupted" and is never resumed) → read
  → `mission_prompt` (messages kept only from other apps, matching the keywords, newest 40,
  codes redacted as `redactCodes` does, fenced and labelled as other people's words, a
  `<<<`/`>>>` inside them broken so they can't close the fence;
  nothing read means no model call) → one `ModelPlan.complete` → `mission_reply` (a typed
  on track / needs attention / done with a note and a report; anything else, or an answer
  that claims JARVIS did something, is a failed check) → `mission_record` → `mission_notice`
  (loud only when it needs the user or looks done; the lock screen says only that it
  checked; a quiet notice never replaces an alert still in the shade). "Done" is a nudge; only the user stops a mission. The journal keeps typed
  shapes only (`mission.check`, `mission.read` with states and a count, `mission.answer`).
- **The mission's page** (`pages/automations/Mission.jsx`, from Automations) reads the store
  when shown and every minute, and its Check now, Stop and Delete dispatch `mission`
  check/stop/delete like any action.

### Class timetable

The PDF a class sends each week, read on the phone (JEE Missions; `src/brain/study/`, core
`study`, `pages/today/{Timetable,ReadTimetable}.jsx`). No model and no network is involved.

- **Reading.** `study/pdfText.ts` runs pdf.js in a worker, loaded only when a PDF is opened,
  and gives every word with its place (4 pages, 4,000 words, 20 s). Core `study.read_sheet`
  finds the table by its heading row (a day column, "Lecture 1", "Lecture 2"…, optionally
  doubts), and what it can't be sure of comes back in `unsure`, in words, never guessed. A
  layout it doesn't know is said to be one; the only way the file leaves the phone then is
  "Ask about it in chat", which says where it goes.
- **Nothing is kept unseen.** A shared or picked PDF opens the week as it was read, and so does one sent in chat
  with words that only hand it over (`study/readTimetable.ts`, core `study.hands_over`); a question about it is a chat. Only the
  button keeps it (`keepWeek`): the days in `jarvis.android.study.v1`, the lectures and tests
  as ordinary agenda rows (`schedule/store.ts` `changeAgenda`) marked `source: "timetable"`.
  A newer sheet replaces only those rows of its own dates; what the user added stays.
- **How it went.** An evening alarm asks about each lecture and revision still on that day's
  agenda (`study.evening_days`, so one the user removed isn't asked about). The buttons work
  with JARVIS closed. The page asks too, once per topic, for a week back. A topic is shaky or
  lost only because the user said so.
- **Revision** (`study.suggest`) goes into free hours before the next test and is added after
  a yes, as rows marked `source: "revision"`.
- **`class_timetable`** (group `planner`, offered only while there is a timetable) reads: a
  day, the next test, topics since the last one, doubts times, weak topics. It changes nothing.

### What JARVIS notices

It speaks first, about four things it can prove on the phone: an alarm that is too late or
missing for tomorrow's first class or event, a topic still shaky before a test, something of
the user's during a class, and a timetable that ends. It only suggests; every change waits
for a press.

- **The core decides** (`core/src/notice/`): `reasons.rs` what is true, `limits.rs` whether it
  may be said. `notice.look(facts, history)` answers `{ring, card, quieted,
  update, down, next, history}` (`update`: one that is up says something else now, rewritten without a sound, as is one a restart
  took away). While JARVIS is on screen nothing rings; it looks again 5 minutes later. The limits: two notifications a day, one of them held for tomorrow's alarm while
  an early class has none; 30 minutes apart and away from the evening question; none during a
  class or 22:00–7:00 (the alarm until 23:00); each thing once; "Not needed" twice in a row for
  a kind keeps it to the home, four times turns it off, which the home says once. The hours and
  numbers are named constants there, and guesses.
- **The phone speaks** (`Notices.kt`, §5), so it works with JARVIS closed. With JARVIS on
  screen nothing rings: the home's card shows it.
- **The app** (`src/brain/notice/store.ts`, from `useStudySync.js`) first takes in what was said
  yes to: `notice.apply` checks the hour again against the agenda and the calendar (which
  `notice_take` sends along), the agenda is written, and only if that was saved is the phone told. A yes whose hour was taken is dropped and another hour offered. Then it hands
  over the coming days. While JARVIS is visible it asks the phone again every 5 minutes.
- **On screen**: one card in the home's `Needs` (`homeFeed.js` `homeNeeds`), and the page "What
  I notice" (`pages/today/Notices.jsx`): why each is there, a switch per kind, how long before
  class the alarm should ring, and what became of them. A thing whose words were on the
  home counts as said, except the alarm, which still rings.

### Startup screen and Blip

**Startup** has two halves that look like one. `index.html` draws the boot ring with
inline CSS (the CSP forbids inline scripts) inside `#root`, so the first frame, before the
bundle and the `.wasm` arrive, is already the boot screen. React's first render replaces it
with `BootOverlay.jsx`, which draws the same ring in the same place and adds the systems
check: one row per milestone that really happened (the core loaded, with the load time
`main.jsx` measured into `boot/bootTimes.js`; the interface mounted; the keys or the backend;
the assistant). It never delays the app: once `connected`, it shows the finished check for
280 ms and fades over a home screen that is already live. A stalled start gets the recovery
buttons after 8 s and the "needs attention" text after 40 s, as before. A launch that is
ready on its first frame (the browser preview) never shows it. The ring's styles live in
both `index.html` and `boot.css`; change one, change the other.

**The phone home** shows one thing at a time, and one function says which:
`homeView()` (`hud/homeView.js`) turns the status, the conversation, whether it is at rest and
whether the keyboard is up into `hello`, `listening`, `typing`, `working` or `chat`.
`PhoneHome.jsx` draws that view and `Composer` the bar; neither decides again.
- **One orb.** A place the orb can be is an element with `data-orb`; exactly one exists in
  every state (`PhoneHome.test.jsx` checks it). `HomeStage.jsx` measures the one on screen and
  sends the single `homeOrb/HomeOrb` there, so moving it is a CSS change; where that place is
  too small (the keyboard is up) the bar makes one for it. It is drawn under
  the words and takes no touches: the button is the place itself. Below a radius of 34 px it
  is docked and holds still. With no change on screen, `paused` or hidden, it asks for no
  frames; `pace.js` lowers the detail once a phone can't keep up. The Iron Man look keeps its
  own reactor and the 3D background, which nothing else on the phone's home draws now.
- **The ring** (`homeOrb/ring.js`) is the next twelve hours on a clock face, or a task's
  steps. A step count is only ever shown against a total when the plan was a known list
  (`homeFeed.js` `plannedSteps`); a phone task has none.
- **What it says** comes from `homeFeed.js`, pure and tested, fed by `useHomeFeed.js`. No data
  means no sentence. What waits for an answer (`useWaiting.js`, `WaitingSheet.jsx`) has its
  card in every view. A Send there hands back the row's `shown`, a hash of what it said, and
  native approves only a row that still says exactly that (`Decisions.kt` `approveShown`).
- **Covered.** An open `Sheet` counts itself (`components/sheetOpen.js`), and the home under
  it stops drawing, as it does behind another screen or the assistant sheet.
- **The voice.** Whoever has the microphone reports how loud the user is to `platform/voiceLevel.ts`: the
  WebView's recorder in `stt.ts`, or the wake engine through `poll_wake_word` (its `rms` and `room` while
  it records a command). The orb's wave and the assistant sheet's bars read it as they draw, outside React.
  It is only for the eye: when speech has ended is decided from the levels themselves.
- **Rest.** Thirty minutes after JARVIS was last looked at, the conversation steps back behind
  the greeting ("Back to “…”"); it isn't closed (`useHomeRest.js`).

**Blip** (`src/pet/`) is the companion on the phone home's bar: a small drone, its own look
per install (shell, antenna, accessory, personality, a rare shiny one, seasonal hats).
Every decision is the core's `pet` domain: the look from a stored seed, the mood from
facts (status, `navigator.onLine`, how the last reply went and how long ago, idle time, the
hour), the next idle act from a mulberry32 state passed in and out, and the answer to a tap
or a long press. It follows rule 3: a reply is celebrated only when a tool row says
`completed` (or a card says `ok: true`) and nothing `failed` or went `unconfirmed`; a
failure gets sympathy, an unconfirmed result a question mark. `usePet.js` keeps the
clocks; its timers stop while the home is covered and under reduced motion, where the CSS
drops all movement too. Any endless animation on the home makes the phone draw every frame,
so Blip holds still 10 s after the last thing that happened and under a page (`still` in
`usePet.js`). Appearance ▸ Blip switches it off (`jarvis.pet.v1`, local only);
it also appears on the boot screen and in onboarding, its mood following the step.

It is also a **status light and privacy indicator** (`pet.signals`). The facts are the ones
the home's banner (`readinessRows`) and Settings already show: app control, the PC link,
the wake word, plus the gesture camera, a running phone task, and `routes.restingFor`,
which is set only when every model route is resting (the same rule as the rate-limit
message: one resting route is not news). From them come a badge (`fix` for something only
the user can fix, `resting` for a rest that ends by itself), an amber antenna while the
microphone is open (steady for the wake word, pulsing while listening), a green dot while
the camera is on and a light on its fin while the PC is linked. A tap opens the same facts
in words, each with its fix (`HomePet.jsx`); TalkBack hears the first problem in its label.
Offline stays the worried mood, not a badge.

During a phone task the WebView is paused, so the **copy beside the STOP** is native
(`CompanionOverlay.kt`, §5). `useCompanionSync` hands it the switch, the shell and the
accent colour (`companion_config`). Its face repeats the steps the loop reports: sweeping
eyes while it reads the screen and acts, wide after a screenshot, a sweat drop after a
step that failed or was refused (until one works), half-closed while waiting for a model
or the app, fins over its visor while a password field is on screen (JARVIS refuses to
type in one), closed once STOP is tapped. It never celebrates; the home's Blip does that
from the task's own result. This small face table is Kotlin, not the core, because the
core runs in the WebView.

### Ecosystem foundation preview

Off by default (Settings ▸ Advanced ▸ Foundation preview). It adds task cards to the conversation,
health checks and a diagnostic export. `WorkflowJournal` stays the checkpoint owner; cards
never run tools. STOP is per workflow and checked after model calls and between tools;
interrupted effects stay pending for manual reconciliation. `health_status` is read-only
and asks for no permission; `health_export` rebuilds the report from closed vocabularies
and bounded numbers in both TypeScript and Kotlin before sharing one file. A configured
provider is not reported as a verified one.

`contracts/ecosystem-v1` (repo root) holds the JSON schemas and golden fixtures; Windows
vendors a byte-identical SHA-256-pinned copy. `contracts/pc-tools-v1` is the second
contract, for the PC's read-only tools (§6); `scripts/check-contracts.mjs` checks both.
These are contracts, not a second executor. Milestones and gate: [ECOSYSTEM-PLAN.md](ECOSYSTEM-PLAN.md),
[acceptance/FOUNDATION.md](acceptance/FOUNDATION.md). Scripted tests can't stand in for
live runs.

---

## 9. Conventions, build and lint

- **Tests are colocated**: `foo.test.ts` next to `foo.ts`. Real model misbehaviour goes in
  `brain/replay/fixtures.json`.
- **`ok: true` means it happened.** A summary explaining why something couldn't be done
  must be `ok: false`, however polite; the model reports what the result says.
  `writeJson()` returns a boolean: check it before claiming a save.
- **Drive tool tests from the advertised surface.** A test using internal names the model
  can't emit passed while every real call failed.
- **Keep `npm run lint` at 0 problems**; a new `eslint-disable` carries its reason. React
  component files export only components (Fast Refresh); shared HUD values live in
  `src/hud/hudConstants.js`. Tests may use `any` for bad input.
- **`src-tauri/gen/android` is tracked.** It holds hand edits: `allowBackup="false"`, the
  release cleartext rule (PC pairing is `ws://` inside the Tailscale tunnel; see
  `app/build.gradle.kts`), signing, and `MainActivity`'s full `configChanges` list (a
  config relaunch destroys the activity and ends the process). `tauri android init`
  overwrites them, so diff before committing. Local-path files and keystores stay ignored.
  Release signing reads `keystore.properties` from `gen/android` (CI) or `~/.jarvis-signing`
  (dev machine, outside any synced folder); with neither the APK is unsigned, never
  debug-signed, because installed copies only accept the original key.
- **The lab** (`lab/`, `lab/README.md`, formats in `lab/CONTRACTS.md`) runs the real debug app
  on an emulator against a fake internet (`lab/server`) and a stand-in messenger
  (`lab/messenger`, package `com.whatsapp`: emulator only, never published). A scenario
  passes on what Android ended up with (messages sent, volume, notifications, model
  requests), never on JARVIS's words. `JARVIS_LAB=1` is the only way in: `vite.config.js`
  refuses it outside a debug build, `labSeam.test.js` checks release Kotlin holds none of it.
  `.github/workflows/lab.yml` shares the scenarios out over eight cloud emulators. A lab pass
  is an emulator pass; STATUS never calls it Live.
- **CI** (`.github/workflows/ci.yml`): typecheck, lint, tests, contracts, web build, the
  Rust core (fmt, clippy for native and wasm32, `cargo test`), debug APK, Kotlin tests and
  emulator instrumentation.
- **Release** (`release.yml`, tag `vX.Y.Z[-pre]`): the tag must match `package.json` and
  `tauri.conf.json`; set a higher `bundle.android.versionCode` and write
  `docs/releases/v<version>.md` and `.json`. `scripts/build-android-update.mjs` checks the
  APK, build-number order and signer, then writes `android-update.json`. Hyphenated tags
  publish as prereleases (beta channel); plain tags reach everyone. The release doesn't run
  `check:foundation-gate`: that gate decides when the ecosystem milestones behind the
  Foundation preview (off by default) may ship, not when the app may.
- **Check [STATUS.md](STATUS.md) before assuming a feature is missing or untested.**
- **After changing code**, run `graphify update .`.

---

## 10. The Rust core: decisions in Rust, effects in TypeScript

`core/` (the `jarvis-core` crate) holds the brain's **pure decisions**: functions from
facts to an answer. Which model class a request needs, whether a provider error means
"spent" or "busy" and how long to bench it, whether a sentence is a complete one-step
command, whether a tool call matches its declaration, how a reply is formatted. The
TypeScript in `src/brain/` keeps the **effects**: network, storage, timers, `Date.now()`,
`crypto.subtle`, the native bridge, React, and the async turn loop that strings them
together. ("Functional core, imperative shell.")

```
 src/brain/modelPolicy.ts ─┐                          core/src/policy.rs
 src/brain/quota.ts ───────┤  coreCall("routing.…")   core/src/routing*.rs
 src/brain/directCommands ─┼──→ src/brain/core.ts ──→ core/src/bridge.rs ──→ core/src/language*.rs
 …typed TS facades ────────┘   (one door, sync)       (one table)            …one module per domain
```

**How it runs.** The crate compiles to WebAssembly (`cdylib`, ~3.0 MB) and
`src/brain/core.ts` loads it once: `main.jsx` awaits `initCore()` before rendering, and
the Vitest setup (`core/vitest-setup.mjs`) loads it synchronously in every worker. Calls
are then synchronous, so ported functions kept their signatures, and the browser preview,
Vitest and the phone all run the same Rust. Vite and Vitest build the crate first
(`core/build.mjs`; it adds the `wasm32-unknown-unknown` target on first use), so there is
no separate step and no stale build. It is also an `rlib`, so the Tauri shell can link the
same code natively when a decision must run without the WebView.

**Why WebAssembly, not Tauri commands.** Moving these functions behind `invoke()` would
have made every one of them async (rippling through the whole brain), dropped them from
the browser preview, and left the 1,100 Vitest cases unable to check the port. In the
WebView the Rust answers synchronously and the existing TypeScript tests are the parity
oracle: each ported module's colocated tests run against the Rust unchanged.

**Rules**

- **One door.** TypeScript reaches Rust only through `coreCall("<domain>.<name>",
  ...args)` in `core.ts`; Rust routes it by domain prefix in `bridge.rs`, then by name in
  that domain's `dispatch`. Arguments are a JSON array decoded into a typed tuple; the
  answer is JSON. Don't add a second way in.
- **Pure means pure.** No I/O, no clock (`std::time` panics on wasm32; pass `now` in), no
  randomness, and no state kept between calls: state a decision needs (the quota book, the
  pet's mulberry32 generator) is passed in and the new state returned. A Rust panic traps the instance; `core.ts`
  replaces it, which loses nothing *because* nothing lives there. Production code may not
  `unwrap`, `expect`, `panic!` or index unchecked (clippy denies them).
- **Facades keep their exports.** A ported module keeps every export, type and doc
  comment, so callers and `vi.mock` targets don't change; its body calls the core.
- **JavaScript parity.** Ported functions must answer exactly as the TypeScript did.
  `core/src/js.rs` keeps the differences out: UTF-16 `length`/`slice`, JS `trim`, and
  `js::re()`, which takes the JS regex source verbatim and translates `\b \w \d \s .` to
  their JS meaning (lookaround and backreferences are refused; rewrite those by hand).
  Persisted formats (quota benches, journal hashes) stay byte-compatible with what phones
  already store.
- **Nothing calls the core at import time.** Modules are evaluated before `initCore()`
  runs; `src/main.test.js` fails if any brain or hook module calls in while loading.
- **One list, and pinned copies.** A word list or pattern lives once in the core
  (`language::joiners!`/`next_words!`, `schedule::WEEKDAYS`/`DAY_NAMES`, `intents::unit`,
  `memory::CONSEQUENCE`, the provider-limit patterns in `routing/errors.rs`); each user
  adds only what it alone needs. Where something can't call the core (the native operator
  while the WebView sleeps, the speech screen, tool definitions built at import time) it
  keeps a copy, and a test pins the copy to the core's: `providerLimits.test.ts`
  (`RoutePacer.kt`), `joiners.test.ts` (`OperatorCore.kt`, `stt.ts`),
  `schedule/weekdays.test.ts` (tool enums, the HUD). Don't add a third copy without one.
- **Don't port what the bridge makes slower.** Every call serialises its arguments as JSON.
  Small inputs (a sentence, a route, a tool call) cost microseconds; shipping big arrays per
  call does not pay (`memory/vectorStore.ts`'s 768-float embeddings stay in TypeScript).
  Batch per-item work into one call.

**What moved.** `policy`, `tools`, `memory`, `schedule`, `info`, `routing` (including the
route ladder, the ranking and `fastFirst`: `routing/rank.rs`, `routing/ladder.rs`, with the
facades caching the answer per ranking and config so a normal turn makes no core call for
them) and `language` are ported, as are `routing/tier.rs` (`resolveConfig.ts`'s choice of provider
and model, told which keys exist but never given one) and `hud` (the home screen's look,
`mobile/screenConfig.ts`); `content` and `providers` in part. Five domains were born here
rather than ported: `pet`, Blip's look, mood and acts (`src/pet/`, §8), `setup`, the
setup check and the self-test's verdicts (§8), `remote`, the checks on the PC's
read-only tools (`remote/pc_tools.rs`, §6) and devices-v1 between the phone and the PC
(`remote/devices.rs`, §6), and `voice`, hands-free with earbuds: what an
audio route allows and the barge-in onset (§5 STT and TTS). A fifth is `study`, the class
timetable (§8): the table on a sheet, the week, the evening question and revision. A sixth is
`notice`: what JARVIS may say before it is asked, and how rarely (§8). So were some decisions inside ported domains: standing reminders
(`schedule::intents`), missions (`schedule::mission`, asked by the app and over JNI by
`Missions.kt`), the user's own profile text (`memory::profile`), the overnight
digest's night (`memory.overnight_plan`), the repeated-call grades (`tools::repeat`) and the
typed-intent comparison (`policy::intent`). Provider request bodies and reply parsing
stay TypeScript: a body is the whole palette plus history, and shipping it across the
bridge on every model call measured ~10× slower. What else stays TypeScript, and why, is
in the brain README. The facade-by-facade map
is in `src/brain/README.md` ("What runs in Rust").

**What doesn't belong here.** The operator loop stays Kotlin (§4) and the turn loop stays
TypeScript: both are mostly I/O and timing, and the operator needs the AccessibilityService.
Speed was never the reason to port: model calls take seconds and the brain's own work takes
microseconds in either language. The reasons are a typed, unit-tested, panic-free core that
can't touch the network or storage by construction, and one implementation the Tauri shell
can link natively later.

**Where the line sits now: the port is finished (2026-12-19).** New pure logic still
starts in Rust; nothing that exists is waiting to move. What's left stays where it is:

- *TypeScript:* `ecosystemHealth.ts` and `remote/pc/taskResult.ts` are small, have one copy
  and work (the second's results carry screenshots). The gesture engine
  (`gestures/engine.ts`) keeps state per camera frame; port it only if Windows will run the
  Rust one too. The turn loop, providers, storage, the native bridge and the React UI are
  effects. On a laptop a small core call costs about 37 µs against 0.5 µs for the same two
  regexes in JavaScript, so speed is never the reason.
- *Kotlin:* the operator's decisions (the second half of `OperatorCore.kt`) have one copy,
  JVM tests and a record on real phones. `RoutePacer.kt` still restates the limit patterns of
  `routing/errors.rs`, pinned by `providerLimits.test.ts`; its bench lengths differ on
  purpose (one task, not a day's quota book).

Rewriting the UI in a Rust framework would replace ~25,000 lines and lose React, KaTeX and
the WebGL views for no gain the user would notice.

**Kotlin asks the core too.** On Android the Tauri shell depends on the core as an `rlib`
(`src-tauri/Cargo.toml`, Android target only) and exports one JNI function, `core_jni.rs`,
which takes the same `{"op","args"}` JSON as `coreCall` and answers with the bridge's
`{"ok"}`/`{"err"}`. `RustCore.kt` is the only caller. It began as a spike (F2, 2026-12-13)
with the plan runner checking its own Kotlin reader against the core's; since 2026-12-19
**Kotlin keeps no copy of a decision it can ask for**: the plan reader, the alarm rule and
the replay's word lists are the core's alone, as missions, background turns and the
overnight self-test's verdicts already were. The library is the one the app itself opens
with, so a missing answer is a fault, and the caller takes the careful way out rather than
deciding alone. The rules above still hold (one door, pure, no panics): release builds use
`panic = "abort"`, so a panic here would end the app's process. Cost: 6.8 ms for the one
call measured on the test phone (JARVIS closed, 2026-12-17), 8 µs warm on a laptop; the debug arm64 APK
grew by about 7 MB (76.7 → 83.8 MB). Not measured: a warm call on a phone, the release
build's growth.

**The Kotlin unit tests call the real core.** Gradle first builds
`src-tauri/core-jni-host` (the same `core_jni.rs`, for the computer running the tests) and
points `java.library.path` at it, so `:tauri-plugin-phone:testDebugUnitTest` needs `cargo`,
and a change made only in Rust reruns those tests.

Commands, from `jarvis-studio-gui/core`: `cargo test`, `cargo fmt`, `cargo clippy
--all-targets -- -D warnings`, `cargo clippy --target wasm32-unknown-unknown -- -D
warnings`. `node core/build.mjs` builds the `.wasm` by hand.
