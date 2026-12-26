//! tauri-plugin-phone — on-phone app control for JARVIS.
//!
//! Exposes the Android AccessibilityService to the in-app brain so the phone operator
//! (src/brain/operator/phone.ts) can read the screen and tap/type/scroll/navigate.
//! Android only; the desktop impl returns "unavailable" so the shared brain still runs.

use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

mod commands;
mod error;
mod models;

pub use error::{Error, Result};
pub use models::*;

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

#[cfg(desktop)]
use desktop::Phone;
#[cfg(mobile)]
use mobile::Phone;

/// Extension trait to access the phone APIs from an `AppHandle`/`Manager`.
pub trait PhoneExt<R: Runtime> {
    fn phone(&self) -> &Phone<R>;
}

impl<R: Runtime, T: Manager<R>> PhoneExt<R> for T {
    fn phone(&self) -> &Phone<R> {
        self.state::<Phone<R>>().inner()
    }
}

/// Initialise the plugin. Register it in the app builder: `.plugin(tauri_plugin_phone::init())`.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("phone")
        .invoke_handler(tauri::generate_handler![
            commands::app_update,
            commands::is_enabled,
            commands::health_status,
            commands::health_export,
            commands::self_test_nightly,
            commands::lessons_nightly,
            commands::artifact_action,
            commands::observe,
            commands::tap,
            commands::tap_xy,
            commands::long_press,
            commands::double_tap,
            commands::set_text,
            commands::type_text,
            commands::scroll,
            commands::back,
            commands::home,
            commands::swipe,
            commands::open_app,
            commands::close_app,
            commands::open_url,
            commands::set_volume,
            commands::set_wake_sensitivity,
            commands::read_clipboard,
            commands::open_system_settings,
            commands::open_accessibility_settings,
            commands::speak,
            commands::stop_speaking,
            commands::poll_speaking,
            commands::poll_audio_route,
            commands::list_voices,
            commands::start_gesture_recognition,
            commands::stop_gesture_recognition,
            commands::poll_gesture_recognition,
            commands::take_gesture_photo,
            commands::start_wake_word,
            commands::stop_wake_word,
            commands::poll_wake_word,
            commands::wake_listen_on,
            commands::show_stop_overlay,
            commands::hide_stop_overlay,
            commands::poll_stop_overlay,
            commands::request_overlay_permission,
            commands::get_device_stats,
            commands::capture_screenshot,
            commands::pick_folder,
            commands::pick_media,
            commands::list_directory,
            commands::read_file,
            commands::clock_action,
            commands::calendar_action,
            commands::task_begin,
            commands::task_checkpoint,
            commands::task_finish,
            commands::task_cancel,
            commands::task_status,
            commands::operator_start,
            commands::operator_status,
            commands::config_secret_set,
            commands::config_secret_get,
            commands::config_secret_delete,
            commands::identity_info,
            commands::identity_sign_auth,
            commands::identity_sign_envelope,
            commands::identity_sign_pairing,
            commands::identity_verify_host_challenge,
            commands::identity_verify_host_envelope,
            commands::tv_shell,
            commands::wol_send,
            commands::tv_capture,
            commands::cast_discover,
            commands::cast_play,
            commands::cast_status,
            commands::cast_stop,
            commands::cast_media,
            commands::media_now,
            commands::arrival_sync,
            commands::home_network,
            commands::poll_share,
            commands::poll_share_file,
            commands::take_share_file,
            commands::notice_sync,
            commands::notice_take,
            commands::notice_heard,
            commands::notice_config,
            commands::study_evening_set,
            commands::study_evening_answers,
            commands::study_evening_done,
            commands::poll_assist,
            commands::assist_close,
            commands::assist_screen,
            commands::companion_config,
            commands::whatsapp_config,
            commands::poll_whatsapp,
            commands::whatsapp_reply,
            commands::telegram_config,
            commands::poll_telegram,
            commands::telegram_reply,
            commands::schedule_routines,
            commands::poll_routine_tap,
            commands::reminder_set,
            commands::reminder_cancel,
            commands::reminder_list,
            commands::intents_sync,
            commands::poll_intent_fires,
            commands::digest_arm,
            commands::digest_take,
            commands::model_plan_sync,
            commands::event_log_query,
            commands::event_log_config,
            commands::event_log_forget,
            commands::decision_edit,
            commands::decision_open,
            commands::decision_answer,
            commands::decision_status,
            commands::decision_take,
            commands::decision_list,
            commands::plan_take,
            commands::background_config,
            commands::background_take,
            commands::mission_save,
            commands::mission_list,
            commands::mission_stop,
            commands::mission_delete,
            commands::mission_run_now,
            commands::device_action,
            commands::comm_action,
            commands::notification_action,
            commands::demonstration,
            commands::workflow_run,
            commands::device_handoff,
            commands::device_file,
        ])
        .setup(|app, api| {
            #[cfg(mobile)]
            let phone = mobile::init(app, api)?;
            #[cfg(desktop)]
            let phone = desktop::init(app, api)?;
            app.manage(phone);
            Ok(())
        })
        .build()
}
