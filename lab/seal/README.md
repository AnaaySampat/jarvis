# Offline mini-app viewer experiment

Run only on a disposable Android emulator. Both APKs are lab fixtures. Neither reads JARVIS data or accepts arbitrary page content from another app. The exported test launcher selects one of two bundled files. Do not ship either launcher.

The offline APK runs under its own UID and removes INTERNET in the merged manifest. The activity refuses to render if the permission is granted. The original process, proxy, script guard, CSP and per-page origins stay in place as extra protections. A separate process inside an internet-enabled APK previously allowed traffic from child frames. Some frames can still expose WebRTC APIs. The network test measures packets instead of trusting the presence or absence of a JavaScript object.

## Run from lab/seal on Windows

Use JDK 17, SDK 36, Node and ANDROID_HOME. Set SEAL_DEVICE if the emulator is not emulator-5554. Use a local emulator that reports its capture file path in the console response. On the test AVD, Wi-Fi capture missed DNS. Disable Wi-Fi in the disposable emulator and wait for eth0 to come up before starting. Keep the same connection throughout both cases.

    ../../jarvis-studio-gui/src-tauri/gen/android/gradlew.bat assembleDebug
    node run.mjs control/build/outputs/apk/debug/control-debug.apk build/outputs/apk/debug/seal-debug.apk

The control and offline apps must have different UIDs. Only the control may request INTERNET. The runner checks synthetic local collector hits and named DNS markers, all ten previously observed WebRTC routes in the control, both page reports, navigation, a frozen sample value, local storage and a second origin. Missing evidence fails the run. A clean result covers only these markers on the tested emulator.

## Local result on 2026-12-31

Android emulator jarvis_test, WebView 159.0.8154.107, virtual cellular connection. Both pages reported 52 probes. The control produced 45 distinct markers including all ten previous WebRTC failures. The offline APK produced zero collector hits and zero named DNS markers. Nine child-frame cases still saw a WebRTC constructor. The sample value resisted mutation, local storage worked, and the second origin reported zero entries and no cookie. This checks direct network traffic and the two fixture origins only. It does not demonstrate isolation from all Android services or rule out indirect communication.

## Before integration

Repeat on the cloud emulator and on supported devices. A production companion would require authenticated, signature-restricted one-way delivery, verification of its signing identity by the host, and refusal to open when unavailable. Never fall back to a network-enabled viewer. Permission prompts, revocation, deleting saved data, and the real app handoff are outside this experiment.
