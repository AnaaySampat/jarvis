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

Add `--show` for a visible emulator, `--keep` to leave it up for the next run, `--apk <path>`
for another lab APK and `--shard 0/8` to `7/8` to share the scenarios out. The runner has its
own `jarvis_lab` AVD under `lab/results/avd`. The first run boots it and saves it twice, before
and after JARVIS is installed; every scenario starts from the second copy. Results go to
`lab/results/latest.json`, with the screen, log and requests of whatever didn't pass beside it.
`node lab/summary.mjs` prints them as a table.

It needs about 5 GB of free memory. **Without that, let GitHub do it:** a push to
`claude/proving-ground` runs `.github/workflows/lab.yml` on eight machines at once and puts the
table on the run's page. `lab-planted.yml` builds a copy with five bugs in it
(`lab/planted.mjs`) and fails unless the lab catches all five.

**Never install the messenger on a phone or publish it.** It uses WhatsApp's package name.

A verdict is `passed`, `failed` (JARVIS did the wrong thing) or `blocked` (the scenario
couldn't be judged). Setting up the phone is retried; a scenario never is.

From `lab`, run `node --test` or `node --test --test-isolation=none` if workers
are unavailable. Set `LAB_RELEASE_APK` to a release APK with its matching
`jarvis-studio-gui/dist` still in place to include the release check.
