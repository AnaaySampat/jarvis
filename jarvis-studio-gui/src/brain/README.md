# The JARVIS brain (TypeScript)

The on-device assistant brain. The desktop app's brain is a Python backend
(`jarvis-studio-backend/`, a separate repo) reached over a WebSocket; on Android there is no
Python process, so the brain runs inside the app and React calls it through
`hooks/useBrain.js`. System design: [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md).
Device status: [docs/STATUS.md](../../../docs/STATUS.md).

## Port map

Diff against these when phone and PC behave differently. A read-only copy may be kept at
`reference/python-backend-spec/` (gitignored); never edit or import it.

| Here | Python original |
| --- | --- |
| `index.ts`, `ask.ts`, `loop.ts` | `main.py` route loop, `autopilot.py` agent loop |
| `config.ts`, `resolveConfig.ts` | `app_secrets.py` and Settings key handling |
| `providers/` | `llm/gemini_bridge.py`, `llm/groq_bridge.py`, `llm/model_discovery.py` |
| `routes.ts` | `llm/groq_bridge.py` `_model_ladder` |
| `modelCatalog.ts`, `modelRanker.ts` | `llm/model_catalog.py`, `llm/model_ranker.py`; keep the score tables identical |
| `quota.ts` | `llm/quota.py`; the phone currently leads |
| `tools/registry.ts` (+ `tools/definitions/`), `tools/dispatch.ts` (+ `tools/handlers/`) | `llm/live_tools.py`, `actions/__init__.py` |
| `tools/http.ts`, `tools/location.ts` | `weather.py`, `places.py`, `news.py`, web search |
| `agents.ts`, `results.ts` | `agents.py`, `agent_results.py` |
| `memory/store.ts`, `memory/digest.ts`, `memory/sync.ts` | `memory_store.py`, `memory_digest.py`, `memory_sync.py` |
| `schedule/store.ts`, `schedule/reminderTime.ts` | `actions/skills.py`, `reminders.py` |
| `remote/tv.ts`, `remote/tvSight.ts` | `actions/tv.py`, `tv_operator.py` |
| `remote/pc.ts` (+ `remote/pc/`) | the desktop HUD's WebSocket client |
| `OperatorCore.kt` (plugin, Kotlin) | `autopilot.py`, retargeted at AccessibilityService |

## What runs in Rust

The brain's pure decisions live in the Rust core (`../../core/`, ARCHITECTURE §10). These
TypeScript modules are typed facades over it, with the same exports as before:

| Facade (TS) | Rust (`core/src/`) |
| --- | --- |
| `modelPolicy.ts` | `policy.rs` |
| `tools/validation.ts`, `tools/operations.ts` (side-effect rules), `results.ts`, `toolActivity.ts`, `toolMetrics.ts`, `turnTiming.ts`, `orchestration.ts` | `tools/` |
| `memory/store.ts` (keyword recall, tombstones), `memory/digest.ts` (and the overnight night: `memory/overnight.ts`), `memory/profile.ts` (About you, personality), `memory/proceduralValidation.ts`, `skillStore.ts` | `memory/` |
| `schedule/routines.ts`, `schedule/store.ts`, `schedule/intents.ts` (standing reminders), `schedule/missions.ts` (missions; `Missions.kt` asks the same module over JNI) | `schedule/` |
| `turn/state.ts` `repeatCheck`, `stuckOnRepeat` (graded repeated calls) | `tools/repeat.rs` |
| `setupCheck.ts` (Check my setup: rows, fixes, summary) | `setup.rs` |
| `selfTest.ts` (the self-test's verdicts and evidence file; the probes stay TS; the overnight run's, from Kotlin over JNI) | `setup/self_test.rs` |
| `remote/pcTools.ts` (the PC's read-only tools: the listing's checks, freshness, call arguments, the fenced result; the link, cache and timers stay TS) | `remote/pc_tools.rs` |
| `intentLog.ts` (typed intent beside the word lists; storage stays TS) | `policy/intent.rs` |
| `tools/http.ts`, `tools/location.ts` (parsing, formatting, the private-host check) | `info/` |
| `errorClass.ts`, `quota.ts` (the bench ladder on a `QuotaBook` the facade holds and persists), `modelRemap.ts`, `modelCatalog.ts`, `modelRanker.ts` (the ranking's rows, the tier-first ladder order, the estimate prompt and parsing), `routes.ts` (the ladder's shape per config: head, stretch order, built-in tiers), `ask.ts` `fastFirst` (the order) | `routing/` |
| `directCommands.ts`, `oneStep.ts`, `conversation.ts`, `schedule/reminderTime.ts` (the words; `Date` stays TS), `taskGuidance.ts`, `agents.ts` `mention`, `replyChecks.ts` (re-exported by `loop.ts`) | `language/` |
| `artifacts.ts` (writer prompt, reply clean-up, receipts, file names, the viewer's error bar), `attachments.ts` (`fileKind`, `fileNote`), `assistScreen.ts` (which kept screen a request points back at, its note), `remote/tv.ts` (`shellQuote`, saved addresses, MACs, picking an installed package) | `content/` |
| `providers/catalog.ts` (the extra providers' pickers), `providers/models.ts` (Settings model filters), `providers/gemini.ts` `genConfig` and which calls get the thought-signature bypass (`unsignedSteps`), `providers/openaiCompat.ts` (`reasoning_effort`, `wordsInsteadOfCall`) | `providers/` |
| `resolveConfig.ts` `resolveBrainConfig` (which provider and model a stored config starts from; it is told which credentials exist, never the keys) | `routing/tier.rs` |
| `mobile/screenConfig.ts` (the home screen's look: `cleanLook`, `matchTheme`, a patch's merge with presets, `moveInColumn`, what a `customize_screen` call changes) | `hud.rs` |
| `handsFree.ts` (hands-free with earbuds: what an audio route allows, the barge-in onset) | `voice.rs` |
| `../pet/pet.ts` (Blip, the home screen's companion: its look per install, mood, idle acts, reactions; not the brain, but the same kind of decision) | `pet.rs` |

The route ladder runs every turn, so its facades cache: `ladder` keeps the core's order
per ranking (a counter bumped on every save) and per question (tier, tools, which
providers `allowed` admits), and `routesFor` keeps the plan per config and turn class.
A turn's quota reads, remaps, dead pooled models and the chain's de-duplication stay in
`routes.ts`; `compute`'s best-first sort stays TS (its tie-break is `localeCompare`), as
do `parseEstimates`' `JSON.parse` and its `String()`/`Number()` coercions, and
`fastFirst`'s which-routes-were-slow (it skips the core when none was).
From the `hud` and `tier` ports: `screenConfig.ts` keeps the storage, `reset`, the top bar
(`topBarConfig.ts`) and the tables Customize draws (`THEMES`, `SCREEN_PRESETS`,
`DEFAULT_LOOK`, `panelShown`; its tests check `hud.rs` agrees); `resolveConfig.ts` keeps
`splitKeys` and the Vertex project read, so no secret crosses the bridge.
Deliberately staying TS: `memory/vectorStore.ts` (embeddings would cross the bridge as
megabytes of JSON), `canonical`/`operationKey` (persisted hashes depend on JS number and
ICU ordering), the provider request bodies and reply parsing (a body is the whole palette
plus history: ~10× slower through the bridge on every model call; reply parsing needs
`parseToolArguments`, which stays TS), `agents.ts` `routeFor` (a lookup in the `AGENTS` table the UI reads while
modules load, returning its `ReadonlySet`), `conversation.ts` `withToolTrace` (it
reshapes the whole stored history every turn), and everything async: the turn loop,
providers' fetches, storage. From the
`content` port: `formatting.ts` (the chat renderer calls `inlineMarkdownSegments` per
paragraph and per table cell and `splitMarkdownTables` per segment on every render, and
the visible and spoken parses must stay one parser) with `artifacts.ts`'s `documentHtml`
(it prints the same blocks the app shows); `wmoCodes.ts` (a table lookup called per
forecast hour, plus `Intl.Locale`); `attachments.ts`'s `textFile` (the whole file as read,
before the cap); and `remote/tv.ts`'s `parseLink` with `linkSeconds`/`linkUrl`/`clock`
(the WHATWG URL parser; their numbers can be `Infinity`, which JSON can't carry) and the
Netflix page readers `titleNameIn`/`netflixTitleIn`/`findEpisode` (a ~1 MB page each).

`hooks/useBrain.js` is now a composition of domain hooks in `hooks/brain/` (its header
lists them). `loop.ts` and `index.ts` are split into phases in `turn/` and `requests/`
(table below). Structure still to split: `remote/tv.ts`'s `Tv` class.

### Porting another module

ARCHITECTURE §10 has the rules. On top of them:

- Rust goes in `core/src/<domain>.rs` and `core/src/<domain>/*.rs`, one `dispatch` arm per
  operation via `bridge::run` / `bridge::try_run`; a new domain also needs a line in
  `bridge.rs` and `lib.rs`.
- Things JSON can't carry (Map, Set, Date, Error, class instances, functions, NaN) are
  converted in the facade. No caller and no test expectation changes.
- Optional TS fields are `#[serde(default, skip_serializing_if = "Option::is_none")]` (a
  `null` where TS had `undefined` breaks `toEqual`). ICU `localeCompare` sorts stay TS.
  Keep a TS bug for parity and list it below, unless it's a security hole.
- Parity-check each port against the original TS with throwaway differential tests (random
  inputs; for persisted state, the stored bytes) before deleting that scaffolding. If the
  port measures slower than the TS it replaces, keep the TS.
- Before merging: from `core/`, `cargo fmt --check`, `cargo test` and both clippy passes;
  from `jarvis-studio-gui/`, `npm test`, `npm run typecheck`, `npm run lint`,
  `npm run build` and `npm run test:contracts`. A `tools/registry.ts` restructure: dump
  `toolPalette()` for several key/pairing configs before and after and compare byte for
  byte. Anything touching startup: boot `npm run dev` and `vite preview` in Chromium and
  check the `.wasm` loads and the app renders.

### Open points

- `js.rs` now has `string_of` (`String(x)`), `number_of` / `string_to_number` (`Number(x)`)
  and `math_round`; move the private copies onto them. Still to promote: the other JS-parity
  helpers each domain wrote privately (`js_num`, `to_fixed` with JS
  rounding, `encode_uri_component`, `cmp_utf16`, `truthy`, `String(x)`, in
  `core/src/tools/jsval.rs`, `info/fmt.rs`, `schedule.rs`, `memory/procedural.rs`,
  `language/jsval.rs`, `providers/json.rs`) into `js.rs`, and make `js::re`'s `i` flag fold
  case as JavaScript does: today `ſ` matches `s` and the Kelvin sign matches `k`.
- The model-id tables `routes.ts` used (`GOOGLE_FAST`, `GOOGLE_SMART`, …) live in
  `core/src/routing/ladder.rs`: update them there.
- `modelRanker.compute` takes ~2.8 ms on 300 listed models (the TS took ~1 ms): the `regex`
  crate is built without its perf engines to keep the `.wasm` small. It runs only when a
  provider's listing changes.
- Where the Rust answers differently: `mention("@constructor hi")` no longer returns JS's
  `Object` function as an agent (nor does `matchTheme("constructor")` return it as a
  theme), and a lone surrogate becomes U+FFFD crossing the bridge
  (so a title cut mid-pair ends in U+FFFD, not half a character).
- TS bugs kept for parity: `tools/location.ts` (the Overpass name filter strips `"` but not
  `\`; `stripGeoQuestion` leaves "to Goa" in "how long does it take to get to Goa");
  `schedule/store.ts` (the `"~"` meant to sort untimed items last sorts them first under
  ICU; `applyRoutineChanges` keeps a string `ts` as `updatedAt`); `remote/pc/` (task-id
  extraction duplicated in `session.ts`, `outbox.ts`, `tasks.ts`); `attachments.ts`
  `fileNote` (a file containing `FILE>>>` closes the data block early); `artifacts.ts`
  `runnablePage` (`<head[^>]*>` also matches `<header>`).

## Rest of the directory

| Files | Concern |
| --- | --- |
| `requests/` (`index.ts` `createBrain`) | One request: `context` (the brain's stores, one `BrainContext` per brain, one `LocationService` reused 10 minutes while the pin is unchanged), `deps` (dispatcher deps, consultations), `standalone` (one action without a model), `directPaths` (a direct command, a chain of them step by step, a plain read, a picture), `turnContext` + `systemPrompt` (what a model turn is sent), `turn` (one request start to finish), `history`, `entryPoints` (ask, PC, WhatsApp, Telegram, resume) |
| `turn/` (`loop.ts` `runTurn`) | One model turn's phases: `setup` (workflow, scoped deps), `reconcile` (late native receipts), `state` (one `TurnState` per turn), `model` (one ask), `answerChecks` (a reply with no tool call), `calls` + `execute` (screening and running tool calls), `roundEnd` (one-step settling, the round budget, the last answer), `finish` (completion review, final status) |
| `directCommands.ts`, `learnedPhrasings.ts`, `agents.ts`, `conversation.ts` | Routing before and around a model turn |
| `workflow.ts`, `recovery.ts`, `completion.ts`, `orchestration.ts`, `results.ts` | Turn checkpoints, recovery, completion review, budgets ([docs/AGENT_WORKFLOWS.md](../../../docs/AGENT_WORKFLOWS.md)) |
| `toolActivity.ts`, `toolMetrics.ts`, `chatActivityStore.ts`, `formatting.ts` | What the chat shows and speaks |
| `tools/availability.ts`, `tools/validation.ts`, `tools/operations.ts`, `tools/httpClient.ts`, `providers/preconnect.ts` | Palette availability, argument checks, effect classification (read or effect, information-only, repeats), transport, opening a model host's connection ahead of the call |
| `configSecrets.ts`, `modelPolicy.ts`, `modelRemap.ts`, `errorClass.ts` | Keystore credentials, Auto-mode classing, retired models, provider errors |
| `memory/vectorStore.ts`, `memory/proceduralLearning.ts` | Embedding recall and verified workflows; separate from keyword recall |
| `skillStore.ts`, `taskGuidance.ts` | Imported user skills ([docs/USER_SKILLS.md](../../../docs/USER_SKILLS.md)), built-in task notes |
| `operator/controller.ts`, `operator/nativeRoutes.ts` | Starts and polls the native operator; the model routes native code may call (the operator, the overnight digest) |
| `platform/` | JS side of the Kotlin plugin, speech, wake word, updates |
| `schedule/routines.ts`, `schedule/intents.ts`, `schedule/missions.ts`, `whatsapp.ts`, `ecosystemHealth.ts`, `setupCheck.ts`, `mobile/` | Routines, standing reminders, missions (read-only goals checked daily on the phone), WhatsApp commands (Telegram's turns run in `hooks/brain/useTelegram.js`), health report, Check my setup, HUD look |
| `memory/overnight.ts`, `memory/profile.ts` | The digest while charging overnight; About you and the personality |
| `replay/` | Recorded model replies played through the real turn loop |

## Phone tools versus desktop

- Each tool is defined once in `tools/definitions/` (declaration, lowering, group, native,
  when it's offered); `tools/registry.ts` assembles the palette (`toolPalette`). Adding one:
  ARCHITECTURE §3, "The advertised palette and the implementation must agree".
- Phone-native tools go through the Kotlin plugin: apps, URLs, volume, screenshot,
  clipboard, files (Storage Access Framework), and the one-step actions `device_control`,
  `send_message`, `call_contact`, `navigate_to`, `play_media`, `read_notifications`.
- `phone_task` is the AccessibilityService operator, the analogue of the desktop's
  `computer_*` tools. The loop is Kotlin; see ARCHITECTURE for why.
- Desktop browser and computer control are not on the phone. `pc_task` forwards the goal
  to the paired PC, and is offered only while that PC is connected (or the request names
  it, so it can be woken first). A web search is `web_search` here, never a PC task.
- Direct recording is not implemented (reported as unavailable).

## Rules carried over from the Python brain

1. **One execution path.** Every tool call lowers to one action spec, then one dispatcher.
   There is no text `[ACTION]` tag parser here, unlike the desktop.
2. **Never claim success you didn't get.** Replies are built from the tool's real result.
3. **The palette follows what the keys can do** (`capabilitiesFor()`).
4. **A spent route is remembered.** `quota.ts` persists its benches.
5. **Only evidence turns a model off.** A model is marked tool-less only when a provider
   says tool calling is not supported; a route is benched by what its error says
   (per-minute, per-day, transient, gone).

## Testing

Tests are colocated (`foo.test.ts` next to `foo.ts`, vitest). The operator loop is tested
on the JVM (`OperatorCoreTest.kt`): run `./gradlew :tauri-plugin-phone:testDebugUnitTest`
from `src-tauri/gen/android`.
