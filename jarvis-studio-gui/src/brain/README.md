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
| `tools/registry.ts` (+ `tools/declarations/`), `tools/dispatch.ts` (+ `tools/handlers/`) | `llm/live_tools.py`, `actions/__init__.py` |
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
| `memory/store.ts` (keyword recall, tombstones), `memory/digest.ts`, `memory/proceduralValidation.ts`, `skillStore.ts` | `memory/` |
| `schedule/routines.ts`, `schedule/store.ts` | `schedule/` |
| `tools/http.ts`, `tools/location.ts` (parsing, formatting, the private-host check) | `info/` |
| `errorClass.ts`, `quota.ts` (the bench ladder on a `QuotaBook` the facade holds and persists), `modelRemap.ts`, `modelCatalog.ts`, `modelRanker.ts` (the ranking's rows, the tier-first ladder order, the estimate prompt and parsing), `routes.ts` (the ladder's shape per config: head, stretch order, built-in tiers), `ask.ts` `fastFirst` (the order) | `routing/` |
| `directCommands.ts`, `oneStep.ts`, `conversation.ts`, `schedule/reminderTime.ts` (the words; `Date` stays TS), `taskGuidance.ts`, `agents.ts` `mention`, `replyChecks.ts` (re-exported by `loop.ts`) | `language/` |
| `artifacts.ts` (writer prompt, reply clean-up, receipts, file names, the viewer's error bar), `attachments.ts` (`fileKind`, `fileNote`), `remote/tv.ts` (`shellQuote`, saved addresses, MACs, picking an installed package) | `content/` |
| `providers/catalog.ts` (the extra providers' pickers), `providers/models.ts` (Settings model filters), `providers/gemini.ts` `genConfig`, `providers/openaiCompat.ts` (`reasoning_effort`, `wordsInsteadOfCall`) | `providers/` |

The route ladder runs every turn, so its facades cache: `ladder` keeps the core's order
per ranking (a counter bumped on every save) and per question (tier, tools, which
providers `allowed` admits), and `routesFor` keeps the plan per config and turn class.
A turn's quota reads, remaps, dead pooled models and the chain's de-duplication stay in
`routes.ts`; `compute`'s best-first sort stays TS (its tie-break is `localeCompare`), as
do `parseEstimates`' `JSON.parse` and its `String()`/`Number()` coercions, and
`fastFirst`'s which-routes-were-slow (it skips the core when none was).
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

## Rest of the directory

| Files | Concern |
| --- | --- |
| `requests/` (`index.ts` `createBrain`) | One request: `context` (the brain's stores, one `BrainContext` per brain, one `LocationService` reused 10 minutes while the pin is unchanged), `deps` (dispatcher deps, consultations), `standalone` (one action without a model), `directPaths`, `turnContext` + `systemPrompt` (what a model turn is sent), `turn` (one request start to finish), `history`, `entryPoints` (ask, PC, WhatsApp, resume) |
| `turn/` (`loop.ts` `runTurn`) | One model turn's phases: `setup` (workflow, scoped deps), `reconcile` (late native receipts), `state` (one `TurnState` per turn), `model` (one ask), `answerChecks` (a reply with no tool call), `calls` + `execute` (screening and running tool calls), `roundEnd` (one-step settling, the round budget, the last answer), `finish` (completion review, final status) |
| `directCommands.ts`, `agents.ts`, `conversation.ts` | Routing before and around a model turn |
| `workflow.ts`, `recovery.ts`, `completion.ts`, `orchestration.ts`, `results.ts` | Turn checkpoints, recovery, completion review, budgets ([docs/AGENT_WORKFLOWS.md](../../../docs/AGENT_WORKFLOWS.md)) |
| `toolActivity.ts`, `toolMetrics.ts`, `chatActivityStore.ts`, `formatting.ts` | What the chat shows and speaks |
| `tools/availability.ts`, `tools/validation.ts`, `tools/operations.ts`, `tools/httpClient.ts`, `providers/preconnect.ts` | Palette availability, argument checks, effect classification, transport, opening a model host's connection ahead of the call |
| `configSecrets.ts`, `modelPolicy.ts`, `modelRemap.ts`, `errorClass.ts` | Keystore credentials, Auto-mode classing, retired models, provider errors |
| `memory/vectorStore.ts`, `memory/proceduralLearning.ts` | Embedding recall and verified workflows; separate from keyword recall |
| `skillStore.ts`, `taskGuidance.ts` | Imported user skills ([docs/USER_SKILLS.md](../../../docs/USER_SKILLS.md)), built-in task notes |
| `operator/controller.ts` | Starts and polls the native operator |
| `platform/` | JS side of the Kotlin plugin, speech, wake word, updates |
| `schedule/routines.ts`, `whatsapp.ts`, `ecosystemHealth.ts`, `mobile/` | Routines, WhatsApp commands, health report, HUD look |
| `replay/` | Recorded model replies played through the real turn loop |

## Phone tools versus desktop

- The palette is declared in `tools/registry.ts` (`toolPalette`).
- Phone-native tools go through the Kotlin plugin: apps, URLs, volume, screenshot,
  clipboard, files (Storage Access Framework), and the one-step actions `device_control`,
  `send_message`, `call_contact`, `navigate_to`, `play_media`, `read_notifications`.
- `phone_task` is the AccessibilityService operator, the analogue of the desktop's
  `computer_*` tools. The loop is Kotlin; see ARCHITECTURE for why.
- Desktop browser and computer control are not on the phone. `pc_task` forwards the goal
  to the paired PC.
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
