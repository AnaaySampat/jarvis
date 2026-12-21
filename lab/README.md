# JARVIS lab

Use Node 24, JDK 17 and an Android SDK with `ANDROID_HOME` set, platform 36,
platform-tools, cmdline-tools, emulator and a local API 36 or 36.1 Google APIs
image. The JARVIS debug build needs both section 1 rewrites and HTTP access to
`127.0.0.1:8787`. The runner blocks if it cannot verify the lab build.

From `jarvis-studio-gui` in PowerShell, with the usual JARVIS build tools installed:

```powershell
.\src-tauri\gen\android\gradlew.bat -p ..\lab\messenger assembleDebug
$env:JARVIS_LAB = '1'
npx tauri android build --debug --apk --target x86_64
Remove-Item Env:JARVIS_LAB
npm run lab -- --list
npm run lab
npm run lab -- send-text-to-papa cancel-text-to-papa --keep
```

Use `--apk <path>` for another lab APK. The runner resets its private `jarvis_lab`
AVD under `lab/results/avd` on each invocation. Close a kept emulator before
the next run. Results go to `lab/results/latest.json`.

From `lab`, run `node --test` or `node --test --test-isolation=none` if workers
are unavailable. Set `LAB_RELEASE_APK` to a release APK with its matching
`jarvis-studio-gui/dist` still in place to include the release check.
