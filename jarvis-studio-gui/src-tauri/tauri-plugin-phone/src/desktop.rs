use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::models::*;

/// Desktop has no AccessibilityService — phone control is Android-only. Every method
/// returns a truthful "unavailable" so the shared brain degrades gracefully.
pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> crate::Result<Phone<R>> {
    Ok(Phone(app.clone()))
}

pub struct Phone<R: Runtime>(#[allow(dead_code)] AppHandle<R>);

fn unavailable() -> ActionResponse {
    ActionResponse {
        ok: false,
        summary: "On-phone control is only available on Android.".into(),
        code: Some("not_on_device".into()),
        generation: None,
        verification: None,
        undo: None,
    }
}

/// Every action command is unreachable on desktop and returns the same
/// `unavailable()` ActionResponse regardless of its (ignored) payload — one
/// macro instead of repeating that stub by hand per command. The handful of
/// read-style commands with their own zero-value response type (is_enabled,
/// observe, the poll_* commands, get_device_stats, capture_screenshot,
/// pick_folder, list_directory, read_file) stay hand-written below since each
/// returns a genuinely different struct, not a repeat of this same one.
macro_rules! unavailable_command {
    ($name:ident ( $ty:ty )) => {
        pub fn $name(&self, _p: $ty) -> crate::Result<ActionResponse> {
            Ok(unavailable())
        }
    };
    ($name:ident ()) => {
        pub fn $name(&self) -> crate::Result<ActionResponse> {
            Ok(unavailable())
        }
    };
}

impl<R: Runtime> Phone<R> {
    pub fn app_update(&self, _p: AppUpdateRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "phase": "unavailable" }))
    }
    unavailable_command!(start_gesture_recognition(GestureStartRequest));
    unavailable_command!(take_gesture_photo());
    unavailable_command!(stop_gesture_recognition());
    pub fn poll_gesture_recognition(&self) -> crate::Result<GestureStateResponse> {
        Ok(GestureStateResponse {
            summary: "Gesture camera is only available on Android.".into(),
            ..Default::default()
        })
    }
    pub fn health_status(&self) -> crate::Result<HealthStatusResponse> {
        Ok(HealthStatusResponse::default())
    }
    unavailable_command!(health_export(HealthExportRequest));
    pub fn self_test_nightly(&self, _p: SelfTestNightlyRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The overnight self-test is only on Android.", "enabled": false, "nights": [] }))
    }
    pub fn lessons_nightly(&self, _p: LessonsNightlyRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Nightly lessons are only on Android.", "enabled": false, "proposed": [] }))
    }
    pub fn artifact_action(&self, _p: ArtifactRequest) -> crate::Result<ArtifactResponse> {
        let off = unavailable();
        Ok(ArtifactResponse { ok: false, summary: off.summary, code: off.code, path: None, name: None, bytes: None })
    }
    pub fn is_enabled(&self) -> crate::Result<IsEnabledResponse> {
        Ok(IsEnabledResponse { enabled: false })
    }
    pub fn observe(&self) -> crate::Result<ObserveResponse> {
        Ok(ObserveResponse {
            app: String::new(),
            nodes: Vec::new(),
            ready: false,
            generation: 0,
            window_id: -1,
            observed_at_ms: 0,
        })
    }
    unavailable_command!(tap(TapRequest));
    unavailable_command!(tap_xy(TapXyRequest));
    unavailable_command!(long_press(TapRequest));
    unavailable_command!(double_tap(TapRequest));
    unavailable_command!(set_text(SetTextRequest));
    unavailable_command!(type_text(TypeTextRequest));
    unavailable_command!(scroll(ScrollRequest));
    unavailable_command!(back());
    unavailable_command!(home());
    unavailable_command!(swipe(SwipeRequest));
    unavailable_command!(open_app(OpenAppRequest));
    unavailable_command!(close_app(CloseAppRequest));
    unavailable_command!(open_url(OpenUrlRequest));
    unavailable_command!(set_volume(VolumeRequest));
    unavailable_command!(set_wake_sensitivity(VolumeRequest));
    unavailable_command!(read_clipboard());
    unavailable_command!(open_system_settings(SystemSettingsRequest));
    unavailable_command!(open_accessibility_settings());
    unavailable_command!(speak(SpeakRequest));
    unavailable_command!(stop_speaking());
    pub fn poll_speaking(&self) -> crate::Result<crate::models::SpeakingStateResponse> {
        Ok(crate::models::SpeakingStateResponse { speaking: false })
    }
    pub fn poll_audio_route(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::Value::Null)
    }
    pub fn list_voices(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "voices": [] }))
    }
    unavailable_command!(start_wake_word());
    unavailable_command!(wake_listen_on());
    unavailable_command!(stop_wake_word());
    pub fn poll_wake_word(&self) -> crate::Result<crate::models::WakeStateResponse> {
        Ok(crate::models::WakeStateResponse { seq: 0, listening: false, pre_roll: None, speech: None, rms: None, room: None })
    }
    unavailable_command!(show_stop_overlay());
    unavailable_command!(hide_stop_overlay());
    pub fn poll_stop_overlay(&self) -> crate::Result<crate::models::StopOverlayStateResponse> {
        Ok(crate::models::StopOverlayStateResponse { seq: 0, visible: None })
    }
    unavailable_command!(request_overlay_permission());
    pub fn get_device_stats(&self) -> crate::Result<DeviceStatsResponse> {
        Ok(DeviceStatsResponse {
            cpu: 0,
            ram: 0,
            disk: 0,
            disk_used_gb: 0.0,
            disk_total_gb: 0.0,
            ram_total_gb: 0.0,
            battery_pct: None,
            charging: false,
            remaining: String::new(),
            temp: None,
        })
    }
    pub fn capture_screenshot(&self) -> crate::Result<crate::models::CaptureScreenshotResponse> {
        Ok(crate::models::CaptureScreenshotResponse {
            ok: false,
            base64: None,
            summary: Some("On-phone control is only available on Android.".into()),
        })
    }
    pub fn pick_folder(&self) -> crate::Result<PickFolderResponse> {
        Ok(PickFolderResponse {
            ok: false,
            summary: "On-phone control is only available on Android.".into(),
            uri: None,
            name: None,
        })
    }
    pub fn pick_media(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({
            "ok": false,
            "summary": "On-phone control is only available on Android.",
            "code": "not_on_device"
        }))
    }
    pub fn list_directory(&self, _p: FileOpRequest) -> crate::Result<ListDirectoryResponse> {
        Ok(ListDirectoryResponse {
            ok: false,
            summary: "On-phone control is only available on Android.".into(),
            entries: None,
        })
    }
    pub fn read_file(&self, _p: FileOpRequest) -> crate::Result<ReadFileResponse> {
        Ok(ReadFileResponse {
            ok: false,
            summary: "On-phone control is only available on Android.".into(),
            content: None,
        })
    }
    unavailable_command!(clock_action(ClockActionRequest));
    pub fn calendar_action(&self, _p: CalendarActionRequest) -> crate::Result<CalendarResponse> {
        Ok(CalendarResponse {
            ok: false,
            summary: "On-phone control is only available on Android.".into(),
            event_id: None,
        })
    }
    pub fn task_begin(&self, _p: TaskBeginRequest) -> crate::Result<TaskBeginResponse> {
        Ok(TaskBeginResponse {
            ok: false,
            summary: "On-phone control is only available on Android.".into(),
            task_id: String::new(),
            state: String::new(),
            event_seq: 0,
            created: false,
            idempotent: false,
            result: String::new(),
            cancel_requested: false,
            verified: false,
            verification_receipt: String::new(),
            verification_digest: String::new(),
            verified_at_ms: 0,
        })
    }
    unavailable_command!(task_checkpoint(TaskCheckpointRequest));
    unavailable_command!(task_finish(TaskFinishRequest));
    unavailable_command!(task_cancel(TaskIdRequest));
    pub fn operator_start(&self, _p: OperatorStartRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "On-phone control is only available on Android.", "error": "not_on_device" }))
    }
    pub fn operator_status(&self, _p: OperatorStatusRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "On-phone control is only available on Android." }))
    }
    pub fn task_status(&self, _p: TaskIdRequest) -> crate::Result<TaskStatusResponse> {
        Ok(TaskStatusResponse {
            ok: false,
            summary: "On-phone control is only available on Android.".into(),
            task_id: String::new(),
            goal: String::new(),
            state: String::new(),
            step: 0,
            receipt: String::new(),
            result: String::new(),
            event_seq: 0,
            idempotency_key: String::new(),
            source_device_id: String::new(),
            capability_profile_json: String::new(),
            retry_budget: 0,
            retry_count: 0,
            typed_plan_json: String::new(),
            last_verified_checkpoint: String::new(),
            cancel_requested: false,
            verified: false,
            verification_digest: String::new(),
            verified_at_ms: 0,
            updated_at_ms: 0,
            events: Vec::new(),
        })
    }
    unavailable_command!(config_secret_set(ConfigSecretSetRequest));
    pub fn config_secret_get(&self, _p: ConfigSecretNameRequest) -> crate::Result<ConfigSecretResponse> {
        Ok(ConfigSecretResponse {
            ok: false,
            present: false,
            value: None,
            summary: "Android Keystore credential storage is only available on Android.".into(),
        })
    }
    unavailable_command!(config_secret_delete(ConfigSecretNameRequest));
    pub fn tv_shell(&self, _p: TvShellRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "output": "", "exitCode": -1, "summary": "TV control is only available on Android." }))
    }
    unavailable_command!(wol_send(WolSendRequest));
    pub fn tv_capture(&self, _p: TvCaptureRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Seeing the TV is only available on Android." }))
    }
    pub fn cast_discover(&self, _p: CastDiscoverRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "devices": [], "summary": "Finding Cast devices is only available on Android." }))
    }
    pub fn cast_play(&self, _p: CastPlayRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "error": "not_on_device", "summary": "Casting is only available on Android." }))
    }
    pub fn cast_status(&self, _p: CastTargetRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "error": "not_on_device", "summary": "Casting is only available on Android." }))
    }
    pub fn cast_stop(&self, _p: CastTargetRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "error": "not_on_device", "summary": "Casting is only available on Android." }))
    }
    pub fn cast_media(&self, _p: CastMediaRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "error": "not_on_device", "summary": "Casting is only available on Android." }))
    }
    pub fn media_now(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Reading what's playing is only available on Android." }))
    }
    pub fn arrival_sync(&self, _p: ArrivalSyncRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "\"When I get home\" is only available on Android.", "homes": 0, "here": false }))
    }
    pub fn home_network(&self, _p: HomeNetworkRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Home Wi-Fi is only known on Android.", "homes": 0, "here": false }))
    }
    pub fn reminder_set(&self, _p: ReminderSetRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Reminders on a later day are only available on Android.", "exact": false, "notifications": false }))
    }
    pub fn reminder_cancel(&self, _p: ReminderCancelRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Reminders on a later day are only available on Android.", "cancelled": false }))
    }
    pub fn reminder_list(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": true, "summary": "listed", "reminders": [] }))
    }
    pub fn intents_sync(&self, _p: IntentsSyncRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Standing reminders for getting home or a message are only available on Android.", "homes": 0, "access": false }))
    }
    pub fn poll_intent_fires(&self, _p: IntentFiresRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "seq": 0, "fires": [] }))
    }
    pub fn digest_arm(&self, _p: DigestArmRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The overnight digest only runs on Android." }))
    }
    pub fn digest_take(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "armed": "", "outcome": null }))
    }
    pub fn model_plan_sync(&self, _p: ModelPlanSyncRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Background model calls only run on Android.", "routes": 0, "usable": 0, "benches": [] }))
    }
    pub fn event_log_query(&self, _p: EventLogQueryRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The event log is only on Android.", "enabled": false, "access": false, "items": [] }))
    }
    pub fn event_log_config(&self, _p: EventLogConfigRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The event log is only on Android.", "enabled": false, "access": false, "count": 0 }))
    }
    pub fn event_log_forget(&self, _p: EventLogForgetRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The event log is only on Android.", "removed": 0 }))
    }
    pub fn decision_edit(&self, _p: DecisionEditRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Approvals from a notification are only on Android." }))
    }
    pub fn decision_open(&self, _p: DecisionOpenRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Approvals from a notification are only on Android.", "id": "" }))
    }
    pub fn decision_answer(&self, _p: DecisionAnswerRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Approvals from a notification are only on Android." }))
    }
    pub fn decision_status(&self, _p: DecisionStatusRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "not_found", "decision": null }))
    }
    pub fn decision_take(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": true, "summary": "taken", "decisions": [] }))
    }
    pub fn decision_list(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": true, "summary": "listed", "decisions": [] }))
    }
    pub fn plan_take(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": true, "summary": "taken", "runs": [] }))
    }
    pub fn background_config(&self, _p: BackgroundConfigRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Answering with JARVIS closed is only available on Android." }))
    }
    pub fn background_take(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": true, "summary": "taken", "turns": [] }))
    }
    pub fn mission_save(&self, _p: MissionSaveRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Missions only run on Android." }))
    }
    pub fn mission_list(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Missions only run on Android.", "missions": [] }))
    }
    pub fn mission_stop(&self, _p: MissionIdRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Missions only run on Android." }))
    }
    pub fn mission_delete(&self, _p: MissionIdRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Missions only run on Android." }))
    }
    pub fn mission_run_now(&self, _p: MissionIdRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Missions only run on Android." }))
    }
    unavailable_command!(companion_config(CompanionConfigRequest));
    pub fn whatsapp_config(&self, _p: WhatsAppConfigRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "WhatsApp on the phone is only available on Android.", "access": false }))
    }
    pub fn poll_whatsapp(&self, _p: WhatsAppPollRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "boot": 0, "seq": 0, "access": false, "commands": [] }))
    }
    pub fn whatsapp_reply(&self, _p: WhatsAppReplyRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "WhatsApp on the phone is only available on Android." }))
    }
    pub fn telegram_config(&self, _p: TelegramConfigRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Telegram on the phone is only available on Android.", "state": "", "bot": "" }))
    }
    pub fn poll_telegram(&self, _p: TelegramPollRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "boot": 0, "seq": 0, "state": "", "bot": "", "commands": [], "strangers": [] }))
    }
    pub fn telegram_reply(&self, _p: TelegramReplyRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Telegram on the phone is only available on Android." }))
    }
    pub fn poll_share(&self) -> crate::Result<ShareResponse> {
        Ok(ShareResponse { seq: 0, text: String::new(), boot: 0 })
    }
    pub fn poll_share_file(&self) -> crate::Result<ShareFileResponse> {
        Ok(ShareFileResponse::default())
    }
    pub fn take_share_file(&self, _p: TakeShareFileRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Files are only shared to JARVIS on Android." }))
    }
    pub fn notice_sync(&self, _p: NoticeSyncRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "What I notice is only on Android." }))
    }
    pub fn notice_take(&self, _p: NoticeTakeRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "What I notice is only on Android." }))
    }
    pub fn notice_heard(&self, _p: NoticeHeardRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "What I notice is only on Android." }))
    }
    pub fn notice_config(&self, _p: NoticeConfigRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "What I notice is only on Android." }))
    }
    pub fn study_evening_set(&self, _p: StudyEveningSetRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The evening question is only on Android.", "on": false, "askAt": 0, "nextAt": 0, "exact": false, "notifications": false }))
    }
    pub fn study_evening_answers(&self, _p: StudyEveningAnswersRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The evening question is only on Android.", "on": false, "askAt": 0, "nextAt": 0, "answers": [] }))
    }
    pub fn study_evening_done(&self, _p: StudyEveningDoneRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "The evening question is only on Android.", "on": false, "askAt": 0, "nextAt": 0, "exact": false, "notifications": false }))
    }
    pub fn poll_assist(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "pressed": false, "compact": false }))
    }
    pub fn assist_close(&self, _p: AssistCloseRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "compact": false }))
    }
    pub fn assist_screen(&self) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false }))
    }
    pub fn schedule_routines(&self, _p: ScheduleRoutinesRequest) -> crate::Result<ScheduleRoutinesResponse> {
        Ok(ScheduleRoutinesResponse {
            ok: false,
            summary: "Routine notifications are only available on Android.".into(),
            exact: false,
            notifications: false,
            next_at: -1,
        })
    }
    pub fn poll_routine_tap(&self) -> crate::Result<RoutineTapResponse> {
        Ok(RoutineTapResponse { seq: 0, name: String::new(), date: String::new() })
    }
    unavailable_command!(device_action(DeviceActionRequest));
    pub fn comm_action(&self, _p: CommActionRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "On-phone control is only available on Android.", "code": "not_on_device" }))
    }
    pub fn notification_action(&self, _p: NotificationActionRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "On-phone control is only available on Android.", "code": "not_on_device" }))
    }
    pub fn demonstration(&self, _p: ActionOptionsRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Recording a demonstration is only available on Android.", "code": "not_on_device" }))
    }
    pub fn workflow_run(&self, _p: ActionOptionsRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Replaying a learned task is only available on Android.", "code": "not_on_device" }))
    }
    pub fn device_handoff(&self, _p: DeviceHandoffRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Hand-offs from the PC are only shown on Android.", "code": "not_on_device" }))
    }
    pub fn device_file(&self, _p: DeviceFileRequest) -> crate::Result<serde_json::Value> {
        Ok(serde_json::json!({ "ok": false, "summary": "Files from the PC are only saved on Android.", "code": "not_on_device" }))
    }
    pub fn identity_info(&self) -> crate::Result<IdentityInfoResponse> {
        Ok(IdentityInfoResponse {
            ok: false,
            device_id: String::new(),
            public_key: String::new(),
            fingerprint: String::new(),
            summary: "Android Keystore identity is only available on Android.".into(),
        })
    }
    pub fn identity_sign_auth(&self, _p: IdentityAuthRequest) -> crate::Result<IdentitySignedResponse> {
        Ok(identity_signed_unavailable())
    }
    pub fn identity_sign_envelope(&self, _p: IdentityEnvelopeRequest) -> crate::Result<IdentitySignedResponse> {
        Ok(identity_signed_unavailable())
    }
    pub fn identity_sign_pairing(&self, _p: IdentityPairingRequest) -> crate::Result<IdentitySignedResponse> {
        Ok(identity_signed_unavailable())
    }
    pub fn identity_verify_host_challenge(&self, _p: IdentityVerifyHostChallengeRequest) -> crate::Result<IdentityVerifyResponse> {
        Ok(identity_verify_unavailable())
    }
    pub fn identity_verify_host_envelope(&self, _p: IdentityVerifyHostEnvelopeRequest) -> crate::Result<IdentityVerifyResponse> {
        Ok(identity_verify_unavailable())
    }
}

fn identity_signed_unavailable() -> IdentitySignedResponse {
    IdentitySignedResponse {
        ok: false,
        device_id: String::new(),
        counter: 0,
        signature: String::new(),
        public_key: String::new(),
        fingerprint: String::new(),
        device_name: String::new(),
        summary: "Android Keystore identity is only available on Android.".into(),
    }
}

fn identity_verify_unavailable() -> IdentityVerifyResponse {
    IdentityVerifyResponse {
        ok: false,
        verified: false,
        summary: "Host verification is only available on Android.".into(),
    }
}
