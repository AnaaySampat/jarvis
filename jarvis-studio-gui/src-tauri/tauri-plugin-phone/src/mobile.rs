use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::*;

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.jarvis.phone";

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_phone);

/// Register the native Android (or iOS) plugin and return the handle wrapper.
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<Phone<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "PhonePlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_phone)?;
    Ok(Phone(handle))
}

/// Access to the native phone-control plugin. Each method forwards to the Kotlin
/// @Command of the matching camelCase name.
pub struct Phone<R: Runtime>(PluginHandle<R>);

/// Every method below just forwards a (possibly unit) payload to the Kotlin
/// @Command of the given camelCase name — one macro instead of repeating that
/// `run_mobile_plugin(...).map_err(Into::into)` wrapper by hand per command.
macro_rules! mobile_command {
    ($name:ident ( $arg:ident : $ty:ty ) -> $resp:ty, $js:literal) => {
        pub fn $name(&self, $arg: $ty) -> crate::Result<$resp> {
            self.0.run_mobile_plugin($js, $arg).map_err(Into::into)
        }
    };
    ($name:ident () -> $resp:ty, $js:literal) => {
        pub fn $name(&self) -> crate::Result<$resp> {
            self.0.run_mobile_plugin($js, ()).map_err(Into::into)
        }
    };
}

impl<R: Runtime> Phone<R> {
    mobile_command!(app_update(payload: AppUpdateRequest) -> serde_json::Value, "appUpdate");
    mobile_command!(start_gesture_recognition(payload: GestureStartRequest) -> ActionResponse, "startGestureRecognition");
    mobile_command!(take_gesture_photo() -> ActionResponse, "takeGesturePhoto");
    mobile_command!(stop_gesture_recognition() -> ActionResponse, "stopGestureRecognition");
    mobile_command!(poll_gesture_recognition() -> GestureStateResponse, "pollGestureRecognition");
    mobile_command!(is_enabled() -> IsEnabledResponse, "isEnabled");
    mobile_command!(health_status() -> HealthStatusResponse, "healthStatus");
    mobile_command!(health_export(payload: HealthExportRequest) -> ActionResponse, "healthExport");
    mobile_command!(self_test_nightly(payload: SelfTestNightlyRequest) -> serde_json::Value, "selfTestNightly");
    mobile_command!(lessons_nightly(payload: LessonsNightlyRequest) -> serde_json::Value, "lessonsNightly");
    mobile_command!(artifact_action(payload: ArtifactRequest) -> ArtifactResponse, "artifactAction");
    mobile_command!(observe() -> ObserveResponse, "observe");
    mobile_command!(tap(payload: TapRequest) -> ActionResponse, "tap");
    mobile_command!(tap_xy(payload: TapXyRequest) -> ActionResponse, "tapXy");
    mobile_command!(long_press(payload: TapRequest) -> ActionResponse, "longPress");
    mobile_command!(double_tap(payload: TapRequest) -> ActionResponse, "doubleTap");
    mobile_command!(set_text(payload: SetTextRequest) -> ActionResponse, "setText");
    mobile_command!(type_text(payload: TypeTextRequest) -> ActionResponse, "typeText");
    mobile_command!(scroll(payload: ScrollRequest) -> ActionResponse, "scroll");
    mobile_command!(back() -> ActionResponse, "back");
    mobile_command!(home() -> ActionResponse, "home");
    mobile_command!(swipe(payload: SwipeRequest) -> ActionResponse, "swipe");
    mobile_command!(open_app(payload: OpenAppRequest) -> ActionResponse, "openApp");
    mobile_command!(close_app(payload: CloseAppRequest) -> ActionResponse, "closeApp");
    mobile_command!(open_url(payload: OpenUrlRequest) -> ActionResponse, "openUrl");
    mobile_command!(set_volume(payload: VolumeRequest) -> ActionResponse, "setVolume");
    mobile_command!(set_wake_sensitivity(payload: VolumeRequest) -> ActionResponse, "setWakeSensitivity");
    mobile_command!(read_clipboard() -> ActionResponse, "readClipboard");
    mobile_command!(open_system_settings(payload: SystemSettingsRequest) -> ActionResponse, "openSystemSettings");
    mobile_command!(open_accessibility_settings() -> ActionResponse, "openAccessibilitySettings");
    mobile_command!(speak(payload: SpeakRequest) -> ActionResponse, "speak");
    mobile_command!(stop_speaking() -> ActionResponse, "stopSpeaking");
    mobile_command!(poll_speaking() -> crate::models::SpeakingStateResponse, "pollSpeaking");
    mobile_command!(poll_audio_route() -> serde_json::Value, "pollAudioRoute");
    mobile_command!(list_voices() -> serde_json::Value, "listVoices");
    mobile_command!(start_wake_word() -> ActionResponse, "startWakeWord");
    mobile_command!(stop_wake_word() -> ActionResponse, "stopWakeWord");
    mobile_command!(wake_listen_on() -> ActionResponse, "wakeListenOn");
    mobile_command!(poll_wake_word() -> crate::models::WakeStateResponse, "pollWakeWord");
    mobile_command!(show_stop_overlay() -> ActionResponse, "showStopOverlay");
    mobile_command!(hide_stop_overlay() -> ActionResponse, "hideStopOverlay");
    mobile_command!(poll_stop_overlay() -> crate::models::StopOverlayStateResponse, "pollStopOverlay");
    mobile_command!(request_overlay_permission() -> ActionResponse, "requestOverlayPermission");
    mobile_command!(get_device_stats() -> DeviceStatsResponse, "getDeviceStats");
    mobile_command!(capture_screenshot() -> crate::models::CaptureScreenshotResponse, "captureScreenshot");
    mobile_command!(pick_folder() -> PickFolderResponse, "pickFolder");
    mobile_command!(pick_media() -> serde_json::Value, "pickMedia");
    mobile_command!(list_directory(payload: FileOpRequest) -> ListDirectoryResponse, "listDirectory");
    mobile_command!(read_file(payload: FileOpRequest) -> ReadFileResponse, "readFile");
    mobile_command!(clock_action(payload: ClockActionRequest) -> ActionResponse, "clockAction");
    mobile_command!(calendar_action(payload: CalendarActionRequest) -> CalendarResponse, "calendarAction");
    mobile_command!(task_begin(payload: TaskBeginRequest) -> TaskBeginResponse, "taskBegin");
    mobile_command!(task_checkpoint(payload: TaskCheckpointRequest) -> ActionResponse, "taskCheckpoint");
    mobile_command!(task_finish(payload: TaskFinishRequest) -> ActionResponse, "taskFinish");
    mobile_command!(task_cancel(payload: TaskIdRequest) -> ActionResponse, "taskCancel");
    mobile_command!(task_status(payload: TaskIdRequest) -> TaskStatusResponse, "taskStatus");
    mobile_command!(operator_start(payload: OperatorStartRequest) -> serde_json::Value, "operatorStart");
    mobile_command!(operator_status(payload: OperatorStatusRequest) -> serde_json::Value, "operatorStatus");
    mobile_command!(config_secret_set(payload: ConfigSecretSetRequest) -> ActionResponse, "configSecretSet");
    mobile_command!(config_secret_get(payload: ConfigSecretNameRequest) -> ConfigSecretResponse, "configSecretGet");
    mobile_command!(config_secret_delete(payload: ConfigSecretNameRequest) -> ActionResponse, "configSecretDelete");
    mobile_command!(tv_shell(payload: TvShellRequest) -> serde_json::Value, "tvShell");
    mobile_command!(wol_send(payload: WolSendRequest) -> ActionResponse, "wolSend");
    mobile_command!(tv_capture(payload: TvCaptureRequest) -> serde_json::Value, "tvCapture");
    mobile_command!(cast_discover(payload: CastDiscoverRequest) -> serde_json::Value, "castDiscover");
    mobile_command!(cast_play(payload: CastPlayRequest) -> serde_json::Value, "castPlay");
    mobile_command!(cast_status(payload: CastTargetRequest) -> serde_json::Value, "castStatus");
    mobile_command!(cast_stop(payload: CastTargetRequest) -> serde_json::Value, "castStop");
    mobile_command!(cast_media(payload: CastMediaRequest) -> serde_json::Value, "castMedia");
    mobile_command!(media_now() -> serde_json::Value, "mediaNow");
    mobile_command!(arrival_sync(payload: ArrivalSyncRequest) -> serde_json::Value, "arrivalSync");
    mobile_command!(home_network(payload: HomeNetworkRequest) -> serde_json::Value, "homeNetwork");
    mobile_command!(poll_share() -> ShareResponse, "pollShare");
    mobile_command!(poll_share_file() -> ShareFileResponse, "pollShareFile");
    mobile_command!(take_share_file(payload: TakeShareFileRequest) -> serde_json::Value, "takeShareFile");
    mobile_command!(notice_sync(payload: NoticeSyncRequest) -> serde_json::Value, "noticeSync");
    mobile_command!(notice_take(payload: NoticeTakeRequest) -> serde_json::Value, "noticeTake");
    mobile_command!(notice_heard(payload: NoticeHeardRequest) -> serde_json::Value, "noticeHeard");
    mobile_command!(notice_config(payload: NoticeConfigRequest) -> serde_json::Value, "noticeConfig");
    mobile_command!(study_evening_set(payload: StudyEveningSetRequest) -> serde_json::Value, "studyEveningSet");
    mobile_command!(study_evening_answers(payload: StudyEveningAnswersRequest) -> serde_json::Value, "studyEveningAnswers");
    mobile_command!(study_evening_done(payload: StudyEveningDoneRequest) -> serde_json::Value, "studyEveningDone");
    mobile_command!(poll_assist() -> serde_json::Value, "pollAssist");
    mobile_command!(assist_close(payload: AssistCloseRequest) -> serde_json::Value, "assistClose");
    mobile_command!(assist_screen() -> serde_json::Value, "assistScreen");
    mobile_command!(companion_config(payload: CompanionConfigRequest) -> ActionResponse, "companionConfig");
    mobile_command!(whatsapp_config(payload: WhatsAppConfigRequest) -> serde_json::Value, "whatsappConfig");
    mobile_command!(poll_whatsapp(payload: WhatsAppPollRequest) -> serde_json::Value, "pollWhatsapp");
    mobile_command!(whatsapp_reply(payload: WhatsAppReplyRequest) -> serde_json::Value, "whatsappReply");
    mobile_command!(telegram_config(payload: TelegramConfigRequest) -> serde_json::Value, "telegramConfig");
    mobile_command!(poll_telegram(payload: TelegramPollRequest) -> serde_json::Value, "pollTelegram");
    mobile_command!(telegram_reply(payload: TelegramReplyRequest) -> serde_json::Value, "telegramReply");
    mobile_command!(schedule_routines(payload: ScheduleRoutinesRequest) -> ScheduleRoutinesResponse, "scheduleRoutines");
    mobile_command!(poll_routine_tap() -> RoutineTapResponse, "pollRoutineTap");
    mobile_command!(reminder_set(payload: ReminderSetRequest) -> serde_json::Value, "reminderSet");
    mobile_command!(reminder_cancel(payload: ReminderCancelRequest) -> serde_json::Value, "reminderCancel");
    mobile_command!(reminder_list() -> serde_json::Value, "reminderList");
    mobile_command!(intents_sync(payload: IntentsSyncRequest) -> serde_json::Value, "intentsSync");
    mobile_command!(poll_intent_fires(payload: IntentFiresRequest) -> serde_json::Value, "pollIntentFires");
    mobile_command!(digest_arm(payload: DigestArmRequest) -> serde_json::Value, "digestArm");
    mobile_command!(digest_take() -> serde_json::Value, "digestTake");
    mobile_command!(model_plan_sync(payload: ModelPlanSyncRequest) -> serde_json::Value, "modelPlanSync");
    mobile_command!(event_log_query(payload: EventLogQueryRequest) -> serde_json::Value, "eventLogQuery");
    mobile_command!(event_log_config(payload: EventLogConfigRequest) -> serde_json::Value, "eventLogConfig");
    mobile_command!(event_log_forget(payload: EventLogForgetRequest) -> serde_json::Value, "eventLogForget");
    mobile_command!(decision_edit(payload: DecisionEditRequest) -> serde_json::Value, "decisionEdit");
    mobile_command!(decision_open(payload: DecisionOpenRequest) -> serde_json::Value, "decisionOpen");
    mobile_command!(decision_answer(payload: DecisionAnswerRequest) -> serde_json::Value, "decisionAnswer");
    mobile_command!(decision_status(payload: DecisionStatusRequest) -> serde_json::Value, "decisionStatus");
    mobile_command!(decision_take() -> serde_json::Value, "decisionTake");
    mobile_command!(decision_list() -> serde_json::Value, "decisionList");
    mobile_command!(plan_take() -> serde_json::Value, "planTake");
    mobile_command!(background_config(payload: BackgroundConfigRequest) -> serde_json::Value, "backgroundConfig");
    mobile_command!(background_take() -> serde_json::Value, "backgroundTake");
    mobile_command!(mission_save(payload: MissionSaveRequest) -> serde_json::Value, "missionSave");
    mobile_command!(mission_list() -> serde_json::Value, "missionList");
    mobile_command!(mission_stop(payload: MissionIdRequest) -> serde_json::Value, "missionStop");
    mobile_command!(mission_delete(payload: MissionIdRequest) -> serde_json::Value, "missionDelete");
    mobile_command!(mission_run_now(payload: MissionIdRequest) -> serde_json::Value, "missionRunNow");
    mobile_command!(device_action(payload: DeviceActionRequest) -> ActionResponse, "deviceAction");
    mobile_command!(comm_action(payload: CommActionRequest) -> serde_json::Value, "commAction");
    mobile_command!(notification_action(payload: NotificationActionRequest) -> serde_json::Value, "notificationAction");
    mobile_command!(demonstration(payload: ActionOptionsRequest) -> serde_json::Value, "demonstration");
    mobile_command!(workflow_run(payload: ActionOptionsRequest) -> serde_json::Value, "workflowRun");
    mobile_command!(device_handoff(payload: DeviceHandoffRequest) -> serde_json::Value, "deviceHandoff");
    mobile_command!(device_file(payload: DeviceFileRequest) -> serde_json::Value, "deviceFile");
    mobile_command!(identity_info() -> IdentityInfoResponse, "identityInfo");
    mobile_command!(identity_sign_auth(payload: IdentityAuthRequest) -> IdentitySignedResponse, "identitySignAuth");
    mobile_command!(identity_sign_envelope(payload: IdentityEnvelopeRequest) -> IdentitySignedResponse, "identitySignEnvelope");
    mobile_command!(identity_sign_pairing(payload: IdentityPairingRequest) -> IdentitySignedResponse, "identitySignPairing");
    mobile_command!(identity_verify_host_challenge(payload: IdentityVerifyHostChallengeRequest) -> IdentityVerifyResponse, "identityVerifyHostChallenge");
    mobile_command!(identity_verify_host_envelope(payload: IdentityVerifyHostEnvelopeRequest) -> IdentityVerifyResponse, "identityVerifyHostEnvelope");
}
