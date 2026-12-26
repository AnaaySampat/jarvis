use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateRequest { pub action: String, pub options: String }

/// A hand-off from the paired PC, shown as a notification the user taps (DeviceLink.kt,
/// devices-v1): its tap opens the http(s) `url`, or copies the `text`. Never opened by itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceHandoffRequest {
    pub handoff_id: String,
    pub kind: String,
    pub title: String,
    pub url: String,
    pub text: String,
}

/// A file arriving from the paired PC (DeviceLink.kt, devices-v1), one step at a time:
/// `begin` a temp file, `append` one base64 chunk at `offset`, `finish` (size and SHA-256
/// checked, then saved under a unique name in Download/JARVIS, with a notification), or
/// `abort`. The name is the receiver's own: never a path.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFileRequest {
    pub op: String,
    pub transfer_id: String,
    pub offset: i64,
    pub data: String,
    pub filename: String,
    pub media_type: String,
    pub sha256: String,
    pub size: i64,
}

/// A command with a verb and JSON options (`demonstration`, `workflow_run`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionOptionsRequest { pub action: String, pub options: String }

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HealthStatusResponse {
    pub ok: bool,
    pub app_version: String,
    pub sdk: i32,
    pub permissions: std::collections::BTreeMap<String, bool>,
    pub battery_exempt: bool,
    pub background_restricted: bool,
    pub wake_listening: bool,
    pub portable_background: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthExportRequest { pub diagnostics_json: String }

/// The overnight self-test's switch (SelfTestNight.kt): get, on or off.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfTestNightlyRequest {
    pub action: String,
}

/// The nightly look at what failed (LessonsNight.kt): get, on, off, sync or take. The lists
/// are JSON text, read natively, and only by "sync".
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonsNightlyRequest {
    pub action: String,
    #[serde(default)]
    pub failures: String,
    #[serde(default)]
    pub active: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactRequest { pub action: String, pub name: String, pub content: String }

/// artifact_action's reply. `save` (Outbox.save) adds the file it wrote: every field the
/// TS reads has to be named here, or serde drops it on the way and the attach fails.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactResponse {
    pub ok: bool,
    #[serde(default)]
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// save: the file's path inside the outbox, passed back to comm_action as `file`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<i64>,
}

/// On-screen bounds in device pixels.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// One actionable element from the accessibility tree (matches the TS A11yNode).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeInfo {
    pub index: i32,
    pub text: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub selector: String,
    #[serde(default, rename = "windowId")]
    pub window_id: i32,
    #[serde(default)]
    pub path: String,
    #[serde(default, rename = "collectionIndex")]
    pub collection_index: i32,
    pub role: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub focused: bool,
    pub clickable: bool,
    pub editable: bool,
    pub scrollable: bool,
    #[serde(default)]
    pub checked: bool,
    #[serde(default)]
    pub selected: bool,
    #[serde(default)]
    pub password: bool,
    #[serde(default)]
    pub actions: Vec<i32>,
    pub bounds: Bounds,
}

/// A screen snapshot (matches the TS Observation).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObserveResponse {
    pub app: String,
    pub nodes: Vec<NodeInfo>,
    pub ready: bool,
    #[serde(default)]
    pub generation: i64,
    #[serde(default, rename = "windowId")]
    pub window_id: i32,
    #[serde(default, rename = "observedAtMs")]
    pub observed_at_ms: i64,
}

/// The result of an action command (matches the TS ToolResult subset the bridge reads).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub generation: Option<i64>,
    #[serde(default)]
    pub verification: Option<serde_json::Value>,
    /// What puts the change back, read before it (`DirectActions.restoring`): a device
    /// action or a media volume. Only on a switch or volume change that worked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IsEnabledResponse {
    pub enabled: bool,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GestureStateResponse {
    pub foreground: bool,
    pub running: bool,
    pub starting: bool,
    pub seq: i32,
    pub gesture: String,
    pub detected_at: i64,
    pub summary: String,
    pub frame: Option<GestureFrameResponse>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GestureFrameResponse {
    pub seq: i32,
    pub observed_at: i64,
    pub pose: String,
    pub score: f32,
    pub landmarks: Vec<[f32; 3]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GestureStartRequest {
    pub hold_ms: i32,
    pub release_ms: i32,
    pub confidence: f32,
}

/// Polled wake-word state. `seq` is a monotonic detection counter (JS reacts when it
/// grows); `listening` reports whether the engine is currently up so JS can restart it
/// if it died. Polling this over the reliable request/response path avoids the Tauri
/// event/Channel bridge, which drops callbacks on this device during startup reloads.
/// `pre_roll` is the base64 WAV of detection `seq`'s clip (the wake plus the command after
/// it), sent once; `speech` is false when nothing past the wake word sounded like speech.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WakeStateResponse {
    #[serde(default)]
    pub seq: i32,
    #[serde(default)]
    pub listening: bool,
    #[serde(default, rename = "preRoll", skip_serializing_if = "Option::is_none")]
    pub pre_roll: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech: Option<bool>,
    /// While a command is recorded: how loud it is, and the room (WakeWordManager.voice).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room: Option<f64>,
}

/// Polled TTS state so JS can hold "speaking" (and anything gated on it, like the
/// phone-control STOP banner) until the utterance actually finishes, instead of an
/// estimated duration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeakingStateResponse {
    #[serde(default)]
    pub speaking: bool,
}

/// Polled tap count for the cross-app floating STOP overlay. `seq` is a monotonic
/// counter (JS reacts when it grows) — same pattern as [`WakeStateResponse`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StopOverlayStateResponse {
    #[serde(default)]
    pub seq: i32,
    /// Actual native window state; absent on older plugins and desktop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
}

// ── Request payloads forwarded to the Kotlin plugin ──

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TapRequest {
    pub index: i32,
    #[serde(default, rename = "observationGeneration")]
    pub observation_generation: i64,
    #[serde(default)]
    pub selector: String,
    #[serde(default, rename = "expectedApp")]
    pub expected_app: String,
    #[serde(default, rename = "windowId")]
    pub window_id: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TapXyRequest {
    pub x: i32,
    pub y: i32,
    #[serde(default, rename = "observationGeneration")]
    pub observation_generation: i64,
    #[serde(default, rename = "expectedApp")]
    pub expected_app: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetTextRequest {
    pub index: i32,
    pub text: String,
    #[serde(default, rename = "observationGeneration")]
    pub observation_generation: i64,
    #[serde(default)]
    pub selector: String,
    #[serde(default, rename = "expectedApp")]
    pub expected_app: String,
    #[serde(default, rename = "windowId")]
    pub window_id: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TypeTextRequest {
    pub text: String,
    pub index: i32,
    #[serde(default, rename = "observationGeneration")]
    pub observation_generation: i64,
    #[serde(default)]
    pub selector: String,
    #[serde(default, rename = "expectedApp")]
    pub expected_app: String,
    #[serde(default, rename = "windowId")]
    pub window_id: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScrollRequest {
    pub direction: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwipeRequest {
    #[serde(rename = "startX")]
    pub start_x: i32,
    #[serde(rename = "startY")]
    pub start_y: i32,
    #[serde(rename = "endX")]
    pub end_x: i32,
    #[serde(rename = "endY")]
    pub end_y: i32,
    pub duration: i64,
    #[serde(default, rename = "observationGeneration")]
    pub observation_generation: i64,
    #[serde(default, rename = "expectedApp")]
    pub expected_app: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskBeginRequest {
    #[serde(rename = "taskId")]
    pub task_id: String,
    #[serde(default, rename = "idempotencyKey")]
    pub idempotency_key: String,
    pub goal: String,
    #[serde(rename = "deadlineAtMs")]
    pub deadline_at_ms: i64,
    pub risk: String,
    /// phone_task's declared consequence (look, change, external, critical), read when
    /// `risk` is blank.
    #[serde(default)]
    pub consequence: String,
    #[serde(default, rename = "sourceDeviceId")]
    pub source_device_id: String,
    #[serde(default, rename = "capabilityProfileJson")]
    pub capability_profile_json: String,
    #[serde(default = "default_retry_budget", rename = "retryBudget")]
    pub retry_budget: i32,
    #[serde(default, rename = "typedPlanJson")]
    pub typed_plan_json: String,
}

fn default_retry_budget() -> i32 {
    3
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskBeginResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(default, rename = "taskId")]
    pub task_id: String,
    #[serde(default)]
    pub state: String,
    #[serde(default, rename = "eventSeq")]
    pub event_seq: i64,
    #[serde(default)]
    pub created: bool,
    #[serde(default)]
    pub idempotent: bool,
    #[serde(default)]
    pub result: String,
    #[serde(default, rename = "cancelRequested")]
    pub cancel_requested: bool,
    #[serde(default)]
    pub verified: bool,
    #[serde(default, rename = "verificationReceipt")]
    pub verification_receipt: String,
    #[serde(default, rename = "verificationDigest")]
    pub verification_digest: String,
    #[serde(default, rename = "verifiedAtMs")]
    pub verified_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskCheckpointRequest {
    #[serde(rename = "taskId")]
    pub task_id: String,
    pub state: String,
    pub step: i32,
    pub receipt: String,
    #[serde(default, rename = "verifiedCheckpoint")]
    pub verified_checkpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskFinishRequest {
    #[serde(rename = "taskId")]
    pub task_id: String,
    pub state: String,
    pub result: String,
    #[serde(default, rename = "verificationReceipt")]
    pub verification_receipt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskIdRequest {
    #[serde(rename = "taskId")]
    pub task_id: String,
}

/// Start the native phone operator on an already-begun journal task.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OperatorStartRequest {
    #[serde(rename = "taskId")]
    pub task_id: String,
    pub goal: String,
    #[serde(default)]
    pub consent: bool,
    /// phone_task's declared consequence (look, change, external, critical); "" asks first.
    #[serde(default)]
    pub consequence: String,
    /// Resolved model routes (url + auth headers + wire format); memory-only natively.
    #[serde(rename = "routesJson")]
    pub routes_json: String,
    /// Stay in the driven app on success instead of bringing JARVIS back.
    #[serde(rename = "stayInApp", default)]
    pub stay_in_app: bool,
    /// Notes from the lessons the user turned on, as JSON by app; "" = none.
    #[serde(rename = "lessonsJson", default)]
    pub lessons_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OperatorStatusRequest {
    #[serde(rename = "taskId")]
    pub task_id: String,
    #[serde(default)]
    pub since: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskEventResponse {
    #[serde(default, rename = "taskId")]
    pub task_id: String,
    #[serde(default)]
    pub seq: i64,
    #[serde(default, rename = "eventType")]
    pub event_type: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub step: i32,
    #[serde(default, rename = "checkpointJson")]
    pub checkpoint_json: String,
    #[serde(default, rename = "evidenceDigest")]
    pub evidence_digest: String,
    #[serde(default, rename = "createdAtMs")]
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskStatusResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(default, rename = "taskId")]
    pub task_id: String,
    // Kotlin's taskStatus sends it; without this field serde dropped it on the way to
    // JS and every recovered task read "Recovered phone task".
    #[serde(default)]
    pub goal: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub step: i32,
    #[serde(default)]
    pub receipt: String,
    #[serde(default)]
    pub result: String,
    #[serde(default, rename = "eventSeq")]
    pub event_seq: i64,
    #[serde(default, rename = "idempotencyKey")]
    pub idempotency_key: String,
    #[serde(default, rename = "sourceDeviceId")]
    pub source_device_id: String,
    #[serde(default, rename = "capabilityProfileJson")]
    pub capability_profile_json: String,
    #[serde(default, rename = "retryBudget")]
    pub retry_budget: i32,
    #[serde(default, rename = "retryCount")]
    pub retry_count: i32,
    #[serde(default, rename = "typedPlanJson")]
    pub typed_plan_json: String,
    #[serde(default, rename = "lastVerifiedCheckpoint")]
    pub last_verified_checkpoint: String,
    #[serde(default, rename = "cancelRequested")]
    pub cancel_requested: bool,
    #[serde(default)]
    pub verified: bool,
    #[serde(default, rename = "verificationDigest")]
    pub verification_digest: String,
    #[serde(default, rename = "verifiedAtMs")]
    pub verified_at_ms: i64,
    #[serde(default, rename = "updatedAtMs")]
    pub updated_at_ms: i64,
    #[serde(default)]
    pub events: Vec<TaskEventResponse>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigSecretNameRequest {
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ConfigSecretSetRequest {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvShellRequest {
    pub host: String,
    pub command: String,
}

/// The "when I get home" routines (a JSON array of names) for ArrivalWatcher.kt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArrivalSyncRequest {
    #[serde(rename = "namesJson")]
    pub names_json: String,
}

/// A reminder on a later day than a Clock alarm can reach (ReminderAlarms.kt): `id` is
/// JS's (the moment and the text), `at_millis` the moment in epoch ms.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReminderSetRequest {
    pub id: String,
    pub text: String,
    #[serde(rename = "atMillis")]
    pub at_millis: i64,
}

/// Drop the later-day reminder with this id (its agenda row was removed).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReminderCancelRequest {
    pub id: String,
}

/// The armed "when I get home" / "when <person> messages" standing intents, as JSON
/// (`schedule.intent_watch`), for StandingIntents.kt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntentsSyncRequest {
    #[serde(rename = "watchJson")]
    pub watch_json: String,
}

/// Standing-intent fires StandingIntents.kt logged after `since` (polled, §5).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IntentFiresRequest {
    pub since: i32,
}

/// Open a native decision (Decisions.kt): a Send / Cancel notification for a message or
/// call (`payload_json` is exactly the comm_action arguments the user approves), or a
/// "which one?" question with a button per person (kind "question").
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionOpenRequest {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub payload_json: String,
}

/// The in-app card's answer to a decision ("send" or "cancel"; a question's "pick:N",
/// "cancel" or "park").
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionAnswerRequest {
    pub id: String,
    pub answer: String,
    /// "list" when the Waiting list answered; absent for the card.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// The row's `shown` as the user read it: a yes to anything else is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shown: Option<String>,
}

/// One decision as it stands.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionStatusRequest {
    pub id: String,
}

/// The event log's notification switch (EventLog.kt): get, on or off.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventLogConfigRequest {
    pub action: String,
    /// Which switch: notifications, calls, calendar, arrivals or screen.
    pub source: String,
}

/// "Forget": delete matching entries from the event log and keep them from coming back.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventLogForgetRequest {
    pub app: String,
    pub person: String,
    pub about: String,
    pub source: String,
    pub hours: i32,
    pub all: bool,
}

/// The in-app card's Edit: an open message's new words (never sends).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionEditRequest {
    pub id: String,
    pub text: String,
}

/// Logged events since a moment, newest first, for an app and a person (read only).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventLogQueryRequest {
    pub since_ms: i64,
    pub app: String,
    pub from: String,
    pub limit: i32,
    /// A comma list of sources to read; "" = every source.
    pub sources: String,
}

/// A new mission for Missions.kt: its JSON, built and checked by the core
/// (`schedule.mission_check`); native checks it again (`schedule.mission_valid`) over JNI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissionSaveRequest {
    pub mission_json: String,
}

/// One mission, by its `ms-…` id (stop, delete, check now).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissionIdRequest {
    pub id: String,
}

/// Tonight's memory-digest call for OvernightDigest.kt: run between `start` and `end`
/// (epoch ms) while charging and online. An empty `user` cancels. No routes: the job
/// uses the synced model plan (`model_plan_sync`), so no key travels with it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DigestArmRequest {
    pub token: String,
    pub night: String,
    pub start: i64,
    pub end: i64,
    pub system: String,
    pub user: String,
}

/// The keyless model plan (ModelPlan.kt, MASTERPLAN F1): routes with the key written as a
/// placeholder plus the Keystore secret and fingerprint that pick it; and the briefing
/// place (RoutineBrief.kt), blank to forget it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPlanSyncRequest {
    pub plan_json: String,
    pub place_json: String,
}

/// Leave the assistant sheet: `full` shows the whole app, otherwise JARVIS steps back.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssistCloseRequest {
    pub full: bool,
}

/// Home Wi-Fi: "mark" the current network as home, "forget", or "status".
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HomeNetworkRequest {
    pub action: String,
}

/// The last text shared to JARVIS from another app (ShareInbox.kt); `seq` bumps once
/// per share (polled, §5).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareResponse {
    #[serde(default)]
    pub seq: i32,
    #[serde(default)]
    pub text: String,
    /// When the app's process started (ms): `seq` restarts with it.
    #[serde(default)]
    pub boot: i64,
}

/// The last PDF shared to JARVIS (ShareInbox.kt), polled like the text: `error` ("too_big",
/// "unreadable", "not_pdf") says why there is nothing to take, empty when there is.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ShareFileResponse {
    #[serde(default)]
    pub seq: i32,
    #[serde(default)]
    pub boot: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub size: i64,
    #[serde(default)]
    pub error: String,
}

/// Take the shared PDF with this `seq`, once.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TakeShareFileRequest {
    pub seq: i32,
}

/// One topic the evening may ask about; `id` is the core's (`study.evening_days`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyTopic {
    pub id: String,
    pub topic: String,
}

/// A day's topics, by its local date (YYYY-MM-DD).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyDay {
    pub date: String,
    pub topics: Vec<StudyTopic>,
}

/// What JARVIS notices (Notices.kt): the coming days, answers and revision, as the core's
/// `notice` domain reads them. Kotlin hands them on to it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoticeSyncRequest {
    pub facts: serde_json::Value,
}

/// Keys of what was said yes to: in the agenda now, or its hour was taken.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoticeTakeRequest {
    pub done: Vec<String>,
    pub taken: Vec<String>,
}

/// What became of notices on the home card: seen, opened, yes or no.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoticeHeardRequest {
    pub notices: Vec<serde_json::Value>,
    pub what: String,
}

/// "get"; "on" or "off" with a kind; "lead" with minutes; "told" once the user has read that a
/// kind went quiet.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoticeConfigRequest {
    pub action: String,
    pub kind: String,
    pub lead: i32,
}

/// The evening question (StudyEvening.kt): its switch, when it asks (minutes since
/// midnight, local) and what it may ask on the coming evenings.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyEveningSetRequest {
    pub on: bool,
    pub ask_at: i32,
    pub days: Vec<StudyDay>,
}

/// An answer the app has: `at` too, so a newer answer to the same question isn't dropped.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyAck {
    pub id: String,
    pub at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyEveningAnswersRequest {
    pub ack: Vec<StudyAck>,
}

/// Questions answered in the app, by id.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyEveningDoneRequest {
    pub ids: Vec<String>,
}

/// Look for Cast devices on the network for about `timeout_ms` (CastDiscovery.kt).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastDiscoverRequest {
    pub timeout_ms: i32,
}

/// One Cast device (its home-network address and Cast port, 8009).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CastTargetRequest {
    pub host: String,
    pub port: i32,
}

/// Play a link on a Cast device (CastClient.play): `receiver` is `media` (the Default
/// Media Receiver, with `content_type` and `kind`) or `youtube` (with `video_id`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastPlayRequest {
    pub host: String,
    pub port: i32,
    pub receiver: String,
    pub url: String,
    pub content_type: String,
    pub video_id: String,
    pub title: String,
    pub start_s: i32,
    pub kind: String,
}

/// Pause or resume (`action`: `pause` / `play`) on a Cast device (CastClient.media).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CastMediaRequest {
    pub host: String,
    pub port: i32,
    pub action: String,
}

/// A screenshot of the TV at `host` (TvAdb.capture).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvCaptureRequest {
    pub host: String,
}

/// A Wake-on-LAN magic packet for `mac`, also sent to the /24 broadcast of `near` (the
/// device's last known address) — see WakeOnLan.kt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WolSendRequest {
    pub mac: String,
    pub near: String,
}

/// Blip's on/off switch and look, for the copy beside the STOP (CompanionOverlay.kt).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompanionConfigRequest {
    pub enabled: bool,
    pub shell: String,
    pub eye: String,
}

/// Settings ▸ "Answer with JARVIS closed" (off by default), the WhatsApp mode ("off",
/// "pc_off", "always") and whether the PC is online, for the background turn
/// (BackgroundTurn.kt) to decide with while the WebView is paused.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackgroundConfigRequest {
    #[serde(rename = "answerClosed")]
    pub answer_closed: bool,
    #[serde(rename = "whatsappMode")]
    pub whatsapp_mode: String,
    #[serde(rename = "pcOnline")]
    pub pc_online: bool,
}

/// WhatsApp on the phone (WhatsAppInbox.kt): on/off and the contacts that may command
/// JARVIS (names or numbers, comma- or line-separated).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatsAppConfigRequest {
    pub enabled: bool,
    pub allowed: String,
}

/// WhatsApp commands queued after `since` (WhatsAppInbox.kt).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatsAppPollRequest {
    pub since: i32,
}

/// The answer to WhatsApp command `seq`, sent through WhatsApp's notification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatsAppReplyRequest {
    pub seq: i32,
    pub text: String,
}

/// Telegram on the phone (TelegramBot.kt): on/off and the Telegram user ids that may
/// command JARVIS. The bot token is not here: TelegramBot reads it from Keystore.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramConfigRequest {
    pub enabled: bool,
    pub allowed: String,
}

/// Telegram commands queued after `since` (TelegramBot.kt, polled, §5).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramPollRequest {
    pub since: i32,
}

/// The answer to Telegram command `seq`, sent to its chat.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramReplyRequest {
    pub seq: i32,
    pub text: String,
}

/// Every timed routine, as JSON: `[{name, hour, minute, days: [0-6, 0 = Sunday], lastRun}]`
/// (see RoutineAlarms.kt). Replaces whatever was scheduled before.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduleRoutinesRequest {
    #[serde(rename = "routinesJson")]
    pub routines_json: String,
}

/// What the phone can really do for a timed routine: `exact` is false when Android may
/// hold the alarm a few minutes; `notifications` false means nothing will show.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduleRoutinesResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(default)]
    pub exact: bool,
    #[serde(default)]
    pub notifications: bool,
    /// Epoch ms of the next routine notification, -1 for none.
    #[serde(default, rename = "nextAt")]
    pub next_at: i64,
}

/// The last routine notification tapped; `seq` bumps once per tap (polled, §5).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutineTapResponse {
    #[serde(default)]
    pub seq: i32,
    #[serde(default)]
    pub name: String,
    /// Local date (YYYY-MM-DD) the notification was for.
    #[serde(default)]
    pub date: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ConfigSecretResponse {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub present: bool,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub summary: String,
}

// ── Android Keystore-backed remote PC identity ──

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentityInfoResponse {
    #[serde(default)]
    pub ok: bool,
    #[serde(default, rename = "deviceId")]
    pub device_id: String,
    #[serde(default, rename = "publicKey")]
    pub public_key: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentitySignedResponse {
    #[serde(default)]
    pub ok: bool,
    #[serde(default, rename = "deviceId")]
    pub device_id: String,
    #[serde(default)]
    pub counter: i64,
    #[serde(default)]
    pub signature: String,
    #[serde(default, rename = "publicKey")]
    pub public_key: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default, rename = "deviceName")]
    pub device_name: String,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentityVerifyResponse {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub verified: bool,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentityAuthRequest {
    #[serde(rename = "hostId")]
    pub host_id: String,
    pub nonce: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentityEnvelopeRequest {
    #[serde(rename = "connectionNonce")]
    pub connection_nonce: String,
    #[serde(rename = "messageType")]
    pub message_type: String,
    #[serde(rename = "taskId")]
    pub task_id: String,
    #[serde(rename = "payloadDigest")]
    pub payload_digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentityPairingRequest {
    #[serde(rename = "hostId")]
    pub host_id: String,
    #[serde(rename = "challengeId")]
    pub challenge_id: String,
    #[serde(rename = "connectionNonce")]
    pub connection_nonce: String,
    #[serde(rename = "deviceName")]
    pub device_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentityVerifyHostChallengeRequest {
    #[serde(rename = "publicKey")]
    pub public_key: String,
    #[serde(rename = "expectedFingerprint")]
    pub expected_fingerprint: String,
    #[serde(rename = "hostId")]
    pub host_id: String,
    pub nonce: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: i64,
    #[serde(rename = "connectionId")]
    pub connection_id: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IdentityVerifyHostEnvelopeRequest {
    #[serde(rename = "publicKey")]
    pub public_key: String,
    #[serde(rename = "expectedFingerprint")]
    pub expected_fingerprint: String,
    #[serde(rename = "hostId")]
    pub host_id: String,
    #[serde(rename = "connectionNonce")]
    pub connection_nonce: String,
    pub counter: i64,
    #[serde(rename = "messageType")]
    pub message_type: String,
    #[serde(rename = "taskId")]
    pub task_id: String,
    #[serde(rename = "payloadDigest")]
    pub payload_digest: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenAppRequest {
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloseAppRequest {
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenUrlRequest {
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeRequest {
    pub level: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemSettingsRequest {
    pub target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeakRequest {
    pub text: String,
    /// An installed voice's exact name (from `list_voices`); none = the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<String>,
}

/// Live HUD telemetry from the native Android layer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceStatsResponse {
    #[serde(default)]
    pub cpu: i32,
    #[serde(default)]
    pub ram: i32,
    #[serde(default)]
    pub disk: i32,
    #[serde(default, rename = "diskUsedGb")]
    pub disk_used_gb: f64,
    #[serde(default, rename = "diskTotalGb")]
    pub disk_total_gb: f64,
    #[serde(default, rename = "ramTotalGb")]
    pub ram_total_gb: f64,
    #[serde(default, rename = "batteryPct")]
    pub battery_pct: Option<i32>,
    #[serde(default)]
    pub charging: bool,
    #[serde(default)]
    pub remaining: String,
    #[serde(default)]
    pub temp: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureScreenshotResponse {
    pub ok: bool,
    #[serde(default)]
    pub base64: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
}

// ── Read-only file access (Storage Access Framework) ──

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileOpRequest {
    pub uri: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PickFolderResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(default)]
    pub uri: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    #[serde(rename = "isDir")]
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ListDirectoryResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(default)]
    pub entries: Option<Vec<FileEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReadFileResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(default)]
    pub content: Option<String>,
}

// ── Clock: alarms and timers in the user's real Clock app ──
// Goes to android.provider.AlarmClock, not an in-app AlarmManager alarm — see
// PhonePlugin.clockAction for why.

// ── Calendar: agenda items in the user's real calendar ──
// CalendarContract when permission allows, else an ACTION_INSERT picker — see
// PhonePlugin.calendarAction.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarActionRequest {
    /// add | remove | show
    pub action: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(rename = "startMillis", default)]
    pub start_millis: i64,
    #[serde(rename = "endMillis", default)]
    pub end_millis: i64,
    /// Event id from a previous `add`, for `remove`.
    #[serde(rename = "eventId", default)]
    pub event_id: i64,
}

/// Like ActionResponse, plus the id of a newly created event so the agenda can
/// delete the real thing later instead of orphaning it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarResponse {
    pub ok: bool,
    pub summary: String,
    #[serde(rename = "eventId", default)]
    pub event_id: Option<i64>,
}

// ── One-step Android actions (DirectActions.kt) ──

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceActionRequest {
    /// flashlight_on | dnd_on | media_next | brightness | navigate | play | … (see PhonePlugin.deviceAction)
    pub action: String,
    /// Brightness 0-100 (-1 = auto) or volume steps.
    #[serde(default)]
    pub value: i32,
    /// navigate: the destination; play: what to play.
    #[serde(default)]
    pub query: String,
    /// play: spotify | youtube_music | "" (first installed).
    #[serde(default)]
    pub app: String,
    /// navigate: driving | walking | bicycling.
    #[serde(default)]
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommActionRequest {
    /// resolve | message | call
    pub action: String,
    /// resolve: the contact name or number the user said.
    #[serde(default)]
    pub to: String,
    /// message: the exact text to send.
    #[serde(default)]
    pub text: String,
    /// whatsapp | sms | phone | another messaging app's name.
    #[serde(default)]
    pub app: String,
    /// message/call: the contact and number `resolve` returned and the user approved.
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub number: String,
    /// message/call: how `resolve` said to reach them; "search" = found only through
    /// WhatsApp's own search (no number), so the chat is opened by searching again.
    #[serde(default)]
    pub route: String,
    /// call on WhatsApp: a video call instead of voice.
    #[serde(default)]
    pub video: bool,
    /// message on WhatsApp: a file JARVIS made, as artifact_action `save` returned its path.
    #[serde(default)]
    pub file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotificationActionRequest {
    /// read | request_access | mark_read | archive | mute
    pub action: String,
    #[serde(default)]
    pub app: String,
    #[serde(default)]
    pub from: String,
    /// For a press: every matching notification, not only the newest.
    #[serde(default)]
    pub all: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClockActionRequest {
    /// alarm | timer | show_alarms | show_timers | dismiss_timer
    pub action: String,
    #[serde(default)]
    pub label: String,
    /// Hour of day 0-23 for an alarm; -1 when not applicable.
    #[serde(default)]
    pub hour: i32,
    #[serde(default)]
    pub minute: i32,
    /// Timer length in seconds.
    #[serde(default)]
    pub seconds: i32,
    /// "daily", "weekdays", "weekends", or "mon,wed,fri".
    #[serde(default)]
    pub days: String,
}

#[cfg(test)]
mod action_response_tests {
    use super::{ActionResponse, ArtifactResponse, CommActionRequest, StopOverlayStateResponse};
    use serde_json::json;

    #[test]
    fn native_verification_survives_the_rust_bridge() {
        let verification = json!({
            "status": "verified", "method": "android_audio_manager_readback",
            "expected": {"streamIndex": 6}, "observed": {"streamIndex": 6}
        });
        let reply: ActionResponse = serde_json::from_value(json!({
            "ok": true, "summary": "Media volume is 40%.", "verification": verification
        })).unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap()["verification"], verification);
    }

    #[test]
    fn legacy_responses_do_not_gain_verification_evidence() {
        let reply: ActionResponse = serde_json::from_value(json!({
            "ok": true, "summary": "Opened an app."
        })).unwrap();
        assert!(reply.verification.is_none());
    }

    #[test]
    fn a_saved_file_survives_the_rust_bridge() {
        let saved = json!({
            "ok": true, "summary": "Saved Calculator.html.",
            "path": "/data/cache/artifacts/outbox/x/Calculator.html",
            "name": "Calculator.html", "bytes": 2048
        });
        let reply: ArtifactResponse = serde_json::from_value(saved.clone()).unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap(), saved);
    }

    #[test]
    fn a_file_to_attach_reaches_kotlin() {
        let ask: CommActionRequest = serde_json::from_value(json!({
            "action": "message", "to": "Papa", "app": "whatsapp", "file": "/outbox/x/a.html"
        })).unwrap();
        assert_eq!(serde_json::to_value(ask).unwrap()["file"], "/outbox/x/a.html");
    }

    #[test]
    fn stop_overlay_visibility_survives_the_rust_bridge() {
        let reply: StopOverlayStateResponse = serde_json::from_value(json!({
            "seq": 3, "visible": false
        })).unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap(), json!({"seq": 3, "visible": false}));
        let legacy: StopOverlayStateResponse = serde_json::from_value(json!({"seq": 2})).unwrap();
        assert!(legacy.visible.is_none());
        assert_eq!(serde_json::to_value(legacy).unwrap(), json!({"seq": 2}));
    }
}
