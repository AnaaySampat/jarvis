use tauri::{command, AppHandle, Runtime};

use crate::models::*;
use crate::PhoneExt;

#[command]
pub(crate) async fn app_update<R: Runtime>(app: AppHandle<R>, action: String, options: String) -> crate::Result<serde_json::Value> {
    app.phone().app_update(AppUpdateRequest { action, options })
}

/// Every command below is a pure pass-through: wrap its positional args into the
/// matching request struct (same field names, so `$req { $($arg),* }` shorthand
/// applies) and forward to the `PhoneExt` method of the same name. One macro
/// covers all of them instead of repeating the wrapper by hand per command.
macro_rules! phone_command {
    ($name:ident ( $($arg:ident : $ty:ty),+ $(,)? ) -> $resp:ty, $req:ident) => {
        #[command]
        pub(crate) async fn $name<R: Runtime>(
            app: AppHandle<R>,
            $($arg: $ty),+
        ) -> crate::Result<$resp> {
            app.phone().$name($req { $($arg),+ })
        }
    };
    ($name:ident () -> $resp:ty) => {
        #[command]
        pub(crate) async fn $name<R: Runtime>(app: AppHandle<R>) -> crate::Result<$resp> {
            app.phone().$name()
        }
    };
}

#[command]
pub(crate) async fn start_gesture_recognition<R: Runtime>(
    app: AppHandle<R>, hold_ms: Option<i32>, release_ms: Option<i32>, confidence: Option<f32>,
) -> crate::Result<ActionResponse> {
    let score = confidence.filter(|value| value.is_finite()).unwrap_or(0.8);
    app.phone().start_gesture_recognition(GestureStartRequest {
        hold_ms: hold_ms.unwrap_or(600).clamp(200, 2000),
        release_ms: release_ms.unwrap_or(400).clamp(200, 1500),
        confidence: score.clamp(0.65, 0.98),
    })
}
phone_command!(stop_gesture_recognition() -> ActionResponse);
phone_command!(poll_gesture_recognition() -> GestureStateResponse);
phone_command!(take_gesture_photo() -> ActionResponse);

/// Optional v2 TaskSpec fields keep older callers source-compatible. Kotlin still
/// validates and derives the authenticated source identity before persistence.
#[command]
pub(crate) async fn task_begin<R: Runtime>(
    app: AppHandle<R>,
    task_id: String,
    goal: String,
    deadline_at_ms: i64,
    risk: String,
    consequence: Option<String>,
    idempotency_key: Option<String>,
    source_device_id: Option<String>,
    capability_profile_json: Option<String>,
    retry_budget: Option<i32>,
    typed_plan_json: Option<String>,
) -> crate::Result<TaskBeginResponse> {
    app.phone().task_begin(TaskBeginRequest {
        task_id,
        idempotency_key: idempotency_key.unwrap_or_default(),
        goal,
        deadline_at_ms,
        risk,
        consequence: consequence.unwrap_or_default(),
        source_device_id: source_device_id.unwrap_or_default(),
        capability_profile_json: capability_profile_json.unwrap_or_default(),
        retry_budget: retry_budget.unwrap_or_else(default_task_retry_budget),
        typed_plan_json: typed_plan_json.unwrap_or_default(),
    })
}

#[command]
pub(crate) async fn task_checkpoint<R: Runtime>(
    app: AppHandle<R>,
    task_id: String,
    state: String,
    step: i32,
    receipt: String,
    verified_checkpoint: Option<String>,
) -> crate::Result<ActionResponse> {
    app.phone().task_checkpoint(TaskCheckpointRequest {
        task_id,
        state,
        step,
        receipt,
        verified_checkpoint: verified_checkpoint.unwrap_or_default(),
    })
}

fn default_task_retry_budget() -> i32 {
    3
}

phone_command!(is_enabled() -> IsEnabledResponse);
phone_command!(health_status() -> HealthStatusResponse);
phone_command!(health_export(diagnostics_json: String) -> ActionResponse, HealthExportRequest);
// The overnight self-test (SelfTestNight.kt, MASTERPLAN idea 11): get, on or off, and the kept nights.
phone_command!(self_test_nightly(action: String) -> serde_json::Value, SelfTestNightlyRequest);
// The nightly look at what failed (LessonsNight.kt): its switch, the failures handed over, the lessons it proposes.
phone_command!(lessons_nightly(action: String, failures: String, active: String) -> serde_json::Value, LessonsNightlyRequest);
phone_command!(artifact_action(action: String, name: String, content: String) -> ArtifactResponse, ArtifactRequest);
phone_command!(observe() -> ObserveResponse);
phone_command!(tap(index: i32, observation_generation: i64, selector: String, expected_app: String, window_id: i32) -> ActionResponse, TapRequest);
phone_command!(tap_xy(x: i32, y: i32, observation_generation: i64, expected_app: String) -> ActionResponse, TapXyRequest);
phone_command!(long_press(index: i32, observation_generation: i64, selector: String, expected_app: String, window_id: i32) -> ActionResponse, TapRequest);
phone_command!(double_tap(index: i32, observation_generation: i64, selector: String, expected_app: String, window_id: i32) -> ActionResponse, TapRequest);
phone_command!(set_text(index: i32, text: String, observation_generation: i64, selector: String, expected_app: String, window_id: i32) -> ActionResponse, SetTextRequest);
phone_command!(type_text(text: String, index: i32, observation_generation: i64, selector: String, expected_app: String, window_id: i32) -> ActionResponse, TypeTextRequest);
phone_command!(scroll(direction: String) -> ActionResponse, ScrollRequest);
phone_command!(back() -> ActionResponse);
phone_command!(home() -> ActionResponse);
phone_command!(swipe(start_x: i32, start_y: i32, end_x: i32, end_y: i32, duration: i64, observation_generation: i64, expected_app: String) -> ActionResponse, SwipeRequest);
phone_command!(open_app(name: String) -> ActionResponse, OpenAppRequest);
phone_command!(close_app(name: String) -> ActionResponse, CloseAppRequest);
phone_command!(open_url(url: String) -> ActionResponse, OpenUrlRequest);
phone_command!(set_volume(level: i32) -> ActionResponse, VolumeRequest);
phone_command!(set_wake_sensitivity(level: i32) -> ActionResponse, VolumeRequest);
phone_command!(read_clipboard() -> ActionResponse);
phone_command!(open_system_settings(target: String) -> ActionResponse, SystemSettingsRequest);
phone_command!(open_accessibility_settings() -> ActionResponse);
phone_command!(speak(text: String, voice: Option<String>) -> ActionResponse, SpeakRequest);
phone_command!(stop_speaking() -> ActionResponse);
phone_command!(poll_speaking() -> crate::models::SpeakingStateResponse);
phone_command!(poll_audio_route() -> serde_json::Value);
phone_command!(list_voices() -> serde_json::Value);
phone_command!(start_wake_word() -> ActionResponse);
phone_command!(stop_wake_word() -> ActionResponse);
phone_command!(wake_listen_on() -> ActionResponse);
phone_command!(poll_wake_word() -> crate::models::WakeStateResponse);
phone_command!(show_stop_overlay() -> ActionResponse);
phone_command!(hide_stop_overlay() -> ActionResponse);
phone_command!(poll_stop_overlay() -> crate::models::StopOverlayStateResponse);
phone_command!(request_overlay_permission() -> ActionResponse);
phone_command!(get_device_stats() -> DeviceStatsResponse);
phone_command!(capture_screenshot() -> crate::models::CaptureScreenshotResponse);
phone_command!(pick_folder() -> PickFolderResponse);
// Android's photo picker; what the user picks is copied into one outbox folder (MediaPick.kt).
phone_command!(pick_media() -> serde_json::Value);
phone_command!(list_directory(uri: String, path: String) -> ListDirectoryResponse, FileOpRequest);
phone_command!(read_file(uri: String, path: String) -> ReadFileResponse, FileOpRequest);
phone_command!(clock_action(action: String, label: String, hour: i32, minute: i32, seconds: i32, days: String) -> ActionResponse, ClockActionRequest);
phone_command!(calendar_action(action: String, title: String, notes: String, start_millis: i64, end_millis: i64, event_id: i64) -> CalendarResponse, CalendarActionRequest);
phone_command!(task_finish(task_id: String, state: String, result: String, verification_receipt: String) -> ActionResponse, TaskFinishRequest);
phone_command!(task_cancel(task_id: String) -> ActionResponse, TaskIdRequest);
phone_command!(task_status(task_id: String) -> TaskStatusResponse, TaskIdRequest);
// The native operator's replies are open-ended JSON (step lines, a result object),
// passed through untouched rather than mirrored field-by-field here.
phone_command!(operator_start(task_id: String, goal: String, consent: bool, consequence: String, routes_json: String, stay_in_app: bool, lessons_json: String) -> serde_json::Value, OperatorStartRequest);
phone_command!(operator_status(task_id: String, since: i32) -> serde_json::Value, OperatorStatusRequest);
phone_command!(config_secret_set(name: String, value: String) -> ActionResponse, ConfigSecretSetRequest);
phone_command!(config_secret_get(name: String) -> ConfigSecretResponse, ConfigSecretNameRequest);
phone_command!(config_secret_delete(name: String) -> ActionResponse, ConfigSecretNameRequest);
phone_command!(tv_shell(host: String, command: String) -> serde_json::Value, TvShellRequest);
phone_command!(wol_send(mac: String, near: String) -> ActionResponse, WolSendRequest);
phone_command!(tv_capture(host: String) -> serde_json::Value, TvCaptureRequest);
// Google Cast (CastClient.kt): open-ended JSON replies (devices, statuses) passed through.
phone_command!(cast_discover(timeout_ms: i32) -> serde_json::Value, CastDiscoverRequest);
phone_command!(cast_play(host: String, port: i32, receiver: String, url: String, content_type: String, video_id: String, title: String, start_s: i32, kind: String) -> serde_json::Value, CastPlayRequest);
phone_command!(cast_status(host: String, port: i32) -> serde_json::Value, CastTargetRequest);
phone_command!(cast_stop(host: String, port: i32) -> serde_json::Value, CastTargetRequest);
phone_command!(cast_media(host: String, port: i32, action: String) -> serde_json::Value, CastMediaRequest);
phone_command!(media_now() -> serde_json::Value);
phone_command!(arrival_sync(names_json: String) -> serde_json::Value, ArrivalSyncRequest);
phone_command!(home_network(action: String) -> serde_json::Value, HomeNetworkRequest);
phone_command!(poll_share() -> ShareResponse);
// A PDF shared to JARVIS (ShareInbox.kt): polled without its bytes, then taken once as base64.
phone_command!(poll_share_file() -> ShareFileResponse);
phone_command!(take_share_file(seq: i32) -> serde_json::Value, TakeShareFileRequest);
// The evening question about today's topics (StudyEvening.kt), asked and answered with JARVIS closed.
phone_command!(notice_sync(facts: serde_json::Value) -> serde_json::Value, NoticeSyncRequest);
phone_command!(notice_take(done: Vec<String>, taken: Vec<String>) -> serde_json::Value, NoticeTakeRequest);
phone_command!(notice_heard(notices: Vec<serde_json::Value>, what: String) -> serde_json::Value, NoticeHeardRequest);
phone_command!(notice_config(action: String, kind: String, lead: i32) -> serde_json::Value, NoticeConfigRequest);
phone_command!(study_evening_set(on: bool, ask_at: i32, days: Vec<StudyDay>) -> serde_json::Value, StudyEveningSetRequest);
phone_command!(study_evening_answers(ack: Vec<StudyAck>) -> serde_json::Value, StudyEveningAnswersRequest);
phone_command!(study_evening_done(ids: Vec<String>) -> serde_json::Value, StudyEveningDoneRequest);
phone_command!(poll_assist() -> serde_json::Value);
phone_command!(assist_close(full: bool) -> serde_json::Value, AssistCloseRequest);
phone_command!(assist_screen() -> serde_json::Value);
phone_command!(companion_config(enabled: bool, shell: String, eye: String) -> ActionResponse, CompanionConfigRequest);
phone_command!(whatsapp_config(enabled: bool, allowed: String) -> serde_json::Value, WhatsAppConfigRequest);
phone_command!(poll_whatsapp(since: i32) -> serde_json::Value, WhatsAppPollRequest);
phone_command!(whatsapp_reply(seq: i32, text: String) -> serde_json::Value, WhatsAppReplyRequest);
// Telegram on the phone (TelegramBot.kt): the bot token stays in Keystore (config_secret_set).
phone_command!(telegram_config(enabled: bool, allowed: String) -> serde_json::Value, TelegramConfigRequest);
phone_command!(poll_telegram(since: i32) -> serde_json::Value, TelegramPollRequest);
phone_command!(telegram_reply(seq: i32, text: String) -> serde_json::Value, TelegramReplyRequest);
phone_command!(schedule_routines(routines_json: String) -> ScheduleRoutinesResponse, ScheduleRoutinesRequest);
phone_command!(poll_routine_tap() -> RoutineTapResponse);
// A reminder on a later day than a Clock alarm can reach (ReminderAlarms.kt).
phone_command!(reminder_set(id: String, text: String, at_millis: i64) -> serde_json::Value, ReminderSetRequest);
phone_command!(reminder_cancel(id: String) -> serde_json::Value, ReminderCancelRequest);
phone_command!(reminder_list() -> serde_json::Value);
phone_command!(intents_sync(watch_json: String) -> serde_json::Value, IntentsSyncRequest);
phone_command!(poll_intent_fires(since: i32) -> serde_json::Value, IntentFiresRequest);
// The overnight memory digest (OvernightDigest.kt): armed when JARVIS steps back, taken on open.
phone_command!(digest_arm(token: String, night: String, start: i64, end: i64, system: String, user: String) -> serde_json::Value, DigestArmRequest);
phone_command!(digest_take() -> serde_json::Value);
// The keyless model plan background calls use (ModelPlan.kt, MASTERPLAN F1), and where a
// routine briefing gets its weather (RoutineBrief.kt). Answers native's benches since.
phone_command!(model_plan_sync(plan_json: String, place_json: String) -> serde_json::Value, ModelPlanSyncRequest);
// Logged events since a moment, newest first, for an app and a person (read only).
phone_command!(event_log_query(since_ms: i64, app: String, from: String, limit: i32, sources: String) -> serde_json::Value, EventLogQueryRequest);
// The event log's switches, one per source (EventLog.kt): get, on or off.
phone_command!(event_log_config(action: String, source: String) -> serde_json::Value, EventLogConfigRequest);
// "Forget": delete matching entries and leave a tombstone so they can't come back.
phone_command!(event_log_forget(app: String, person: String, about: String, source: String, hours: i32, all: bool) -> serde_json::Value, EventLogForgetRequest);
// The native decision router (Decisions.kt): a message or call approval answered on a Send /
// Cancel notification or the in-app card, first answer wins, run natively once approved.
phone_command!(decision_open(kind: String, title: String, body: String, payload_json: String) -> serde_json::Value, DecisionOpenRequest);
phone_command!(decision_answer(id: String, answer: String, by: Option<String>, shown: Option<String>) -> serde_json::Value, DecisionAnswerRequest);
phone_command!(decision_edit(id: String, text: String) -> serde_json::Value, DecisionEditRequest);
phone_command!(decision_status(id: String) -> serde_json::Value, DecisionStatusRequest);
phone_command!(decision_take() -> serde_json::Value);
phone_command!(decision_list() -> serde_json::Value);
// The native plan runner (PlanRunner.kt): routines that ran with JARVIS closed, handed over once.
phone_command!(plan_take() -> serde_json::Value);
// The background turn (BackgroundTurn.kt, MASTERPLAN idea 1): JARVIS answering with its app closed.
phone_command!(background_config(answer_closed: bool, whatsapp_mode: String, pc_online: bool) -> serde_json::Value, BackgroundConfigRequest);
phone_command!(background_take() -> serde_json::Value);
// Missions (Missions.kt, MASTERPLAN idea 4): read-only goals the phone checks once a day
// with JARVIS closed. The store and the progress logs are native; save checks the mission
// again through the Rust core over JNI.
phone_command!(mission_save(mission_json: String) -> serde_json::Value, MissionSaveRequest);
phone_command!(mission_list() -> serde_json::Value);
phone_command!(mission_stop(id: String) -> serde_json::Value, MissionIdRequest);
phone_command!(mission_delete(id: String) -> serde_json::Value, MissionIdRequest);
phone_command!(mission_run_now(id: String) -> serde_json::Value, MissionIdRequest);
// One-step Android actions (DirectActions.kt). comm/notification replies carry
// contact candidates and notification lists, passed through untouched.
phone_command!(device_action(action: String, value: i32, query: String, app: String, mode: String) -> ActionResponse, DeviceActionRequest);
phone_command!(comm_action(action: String, to: String, text: String, app: String, name: String, number: String, route: String, video: bool, file: String) -> serde_json::Value, CommActionRequest);
phone_command!(notification_action(action: String, app: String, from: String, all: bool) -> serde_json::Value, NotificationActionRequest);
// Recorded demonstrations and their replays (DemoRecorder.kt, WorkflowRunner.kt).
phone_command!(demonstration(action: String, options: String) -> serde_json::Value, ActionOptionsRequest);
phone_command!(workflow_run(action: String, options: String) -> serde_json::Value, ActionOptionsRequest);
// Phone and PC as one (DeviceLink.kt, devices-v1): a hand-off notification, a file received.
phone_command!(device_handoff(handoff_id: String, kind: String, title: String, url: String, text: String) -> serde_json::Value, DeviceHandoffRequest);
phone_command!(device_file(op: String, transfer_id: String, offset: i64, data: String, filename: String, media_type: String, sha256: String, size: i64) -> serde_json::Value, DeviceFileRequest);
phone_command!(identity_info() -> IdentityInfoResponse);
phone_command!(identity_sign_auth(host_id: String, nonce: String) -> IdentitySignedResponse, IdentityAuthRequest);
phone_command!(identity_sign_envelope(connection_nonce: String, message_type: String, task_id: String, payload_digest: String) -> IdentitySignedResponse, IdentityEnvelopeRequest);
phone_command!(identity_sign_pairing(host_id: String, challenge_id: String, connection_nonce: String, device_name: String) -> IdentitySignedResponse, IdentityPairingRequest);
phone_command!(identity_verify_host_challenge(public_key: String, expected_fingerprint: String, host_id: String, nonce: String, expires_at: i64, connection_id: String, signature: String) -> IdentityVerifyResponse, IdentityVerifyHostChallengeRequest);
phone_command!(identity_verify_host_envelope(public_key: String, expected_fingerprint: String, host_id: String, connection_nonce: String, counter: i64, message_type: String, task_id: String, payload_digest: String, signature: String) -> IdentityVerifyResponse, IdentityVerifyHostEnvelopeRequest);
