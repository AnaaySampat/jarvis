# tauri-plugin-phone

The native half of the Android app: a Kotlin ↔ Rust ↔ JS bridge with its own Cargo crate
and Gradle module. Everything the app does *to the phone* goes through here.
System context: [docs/ARCHITECTURE.md](../../../docs/ARCHITECTURE.md). Device status:
[docs/STATUS.md](../../../docs/STATUS.md).

## Adding a command

```
JS      invoke("plugin:phone|set_text")           snake_case
Rust    build.rs COMMANDS[]                       snake_case (drives permission autogen)
        permissions/default.toml                  "allow-set-text"
        src/lib.rs generate_handler!              commands::set_text
        src/commands.rs, models.rs, desktop.rs    handler, payload types, desktop stub
        src/mobile.rs mobile_command!(…, "setText")
Kotlin  PhonePlugin.kt  @Command fun setText()    camelCase
```

A missed spelling can fail only at runtime. This is the only native bridge; don't add a
second path.

## Kotlin (`android/src/main/java/`)

| Files | Role |
|---|---|
| `PhonePlugin` | The `@TauriPlugin` command surface |
| `OperatorCore`, `NativeOperator`, `RoutePacer` | Operator loop (Android-free core, JVM-tested), its device and model I/O, per-minute pacing of model routes |
| `JarvisAccessibilityService` | Screen snapshot, tap/type/scroll/gestures, screenshot |
| `DirectActions`, `DirectMatch`, `TimerControl` | One-step actions (device settings, messages, calls, navigation, media, notifications, timer stop) |
| `JarvisNotificationListener`, `WhatsAppInbox` | Notification access; WhatsApp replies through the notification's reply button |
| `WakeWordManager`, `WakeWordService`, `WakePreRoll`, `WakeSensitivity` | On-device "Hey Jarvis" (openWakeWord ONNX) as a foreground service |
| `GestureCameraService`, `GestureRecognition` | Opt-in hand-gesture camera sessions ([docs/GESTURE-CONTROLS.md](../../../docs/GESTURE-CONTROLS.md)) |
| `SecureSecretStore`, `DeviceIdentityManager` | Keystore-encrypted provider credentials; non-exportable EC identity for PC pairing |
| `AutonomyTaskStore`, `AutonomySupervisorService`, `ActiveTaskRegistry`, `NavigationWaitGate` | Room task journal, foreground task lifecycle, navigation verification gate |
| `AutonomyBootReceiver`, `AutonomyRecoveryWorker` | Suspend uncertain tasks after reboot or upgrade; never replay them |
| `RoutineAlarms`, `ArrivalWatcher`, `ShareInbox`, `SharedPdf` | Timed routines while closed, "when I get home" routines, Share → JARVIS (text, or one PDF) |
| `StudyEvening`, `StudyEveningCore` | The evening question about today's topics, asked and answered with JARVIS closed |
| `StandingIntents` | Standing reminders waiting for getting home or a message from someone |
| `TvAdb`, `TvFrame`, `WakeOnLan` | Network ADB to an Android TV, TV screenshots, magic packets |
| `AppUpdates`, `UpdateManifest` | In-app updates from GitHub releases |
| `EcosystemHealth` | Health status and sanitized diagnostics export |

## Commands

`build.rs` `COMMANDS` is the authoritative list.

- Operator: `operator_start`, `operator_status`; primitives `is_enabled`, `observe`, `tap`,
  `tap_xy`, `double_tap`, `long_press`, `swipe`, `set_text`, `type_text`, `scroll`, `back`, `home`
- Task journal: `task_begin`, `task_checkpoint`, `task_status`, `task_finish`, `task_cancel`
- One-step actions: `device_action`, `comm_action`, `notification_action`, `media_now`
- Apps and system: `open_app`, `close_app`, `open_url`, `set_volume`, `read_clipboard`,
  `open_system_settings`, `open_accessibility_settings`, `get_device_stats`,
  `capture_screenshot`, `pick_folder`, `list_directory`, `read_file`, `calendar_action`,
  `clock_action`
- Speech and wake word: `speak`, `stop_speaking`, `poll_speaking`, `list_voices`, `start_wake_word`,
  `stop_wake_word`, `poll_wake_word`, `set_wake_sensitivity`
- STOP overlay: `show_stop_overlay`, `hide_stop_overlay`, `poll_stop_overlay`,
  `request_overlay_permission`, `companion_config` (Blip beside it)
- Gestures: `start_gesture_recognition`, `stop_gesture_recognition`,
  `poll_gesture_recognition`, `take_gesture_photo`
- Background triggers: `schedule_routines`, `poll_routine_tap`, `arrival_sync`,
  `home_network`, `poll_share`, `poll_share_file`, `take_share_file`, `poll_assist`,
  `assist_close`, `intents_sync`, `poll_intent_fires`, `digest_arm`, `digest_take`
- What JARVIS notices: `notice_sync`, `notice_take`, `notice_heard`, `notice_config`
- The evening question: `study_evening_set`, `study_evening_answers`, `study_evening_done`
- WhatsApp: `whatsapp_config`, `poll_whatsapp`, `whatsapp_reply`
- Telegram: `telegram_config`, `poll_telegram`, `telegram_reply`
- TV and LAN: `tv_shell`, `tv_capture`, `wol_send`
- Secrets and identity: `config_secret_set`, `config_secret_get`, `config_secret_delete`,
  `identity_info`, `identity_sign_auth`, `identity_sign_envelope`, `identity_sign_pairing`,
  `identity_verify_host_challenge`, `identity_verify_host_envelope`
- Phone and PC as one (DeviceLink.kt): `device_handoff`, `device_file`
- App: `app_update`, `health_status`, `health_export`

`observe` returns `{ app, nodes, ready, generation, windowId, observedAtMs }`. Action
commands return `{ ok, summary }`, optionally with `code`, `generation` and `verification`.

## Gotchas

- **`gen/android` is committed and hand-edited.** `npx tauri android init` overwrites it, so
  diff before committing. The app manifest carries `INTERNET`, `RECORD_AUDIO`, the
  `<queries>` block (without it `open_app` can't see other apps), `allowBackup="false"`,
  `configChanges` and the Share intent filter; `MainActivity.kt` passes routine taps and
  shares to the plugin; `app/build.gradle.kts` carries signing and the cleartext setting.
  Services, receivers and their permissions come from this plugin's manifest by merge.
- **No event/Channel bridge for native→JS signals.** It drops callbacks during WebView
  startup reloads. Poll over `invoke()` instead (`poll_wake_word`, `poll_stop_overlay`,
  `poll_share`, `operator_status`).
- **Permissions.** `phone:default` is granted by
  `src-tauri/capabilities/phone-main-only.json`. If it fails to resolve, check that
  `permissions/autogenerated/` was generated from `COMMANDS`.
- **Package id.** Kotlin is `com.jarvis.phone`, the app is `com.jarvis.app`.
  `PLUGIN_IDENTIFIER` in `mobile.rs` must match the Kotlin package.
- **minSdk 24** (`dispatchGesture`). Screenshots need Android 11+.

## Testing

From `src-tauri/gen/android`:

```
./gradlew :tauri-plugin-phone:testDebugUnitTest            # JVM
./gradlew :tauri-plugin-phone:connectedDebugAndroidTest    # device or emulator
```

Operator control needs Settings → Accessibility → JARVIS. A phone task started without it
opens that screen. The operator budget is 20 steps and 3 minutes, extended while it is
still progressing, up to 44 steps and 7 minutes.

## Out of scope

**MediaProjection screen capture.** The operator reads the accessibility node tree, with
AccessibilityService screenshots as the vision fallback. MediaProjection would only add
canvas/game UIs and costs another permission.
