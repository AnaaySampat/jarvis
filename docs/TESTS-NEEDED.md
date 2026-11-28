# Tests needed

Checks waiting for a real device. When one is done, record the result in [STATUS.md](STATUS.md) and
delete it from this list.

## Outside requests, shared links and TV mute (added 2026-11-28)

Build: `JARVIS-v2.5.6-rc.3-fixes-e124a11-arm64.apk` (commit `e124a11`, not published; signed from the new keystore). Install over
the existing app with `adb install -r`. Do not uninstall or force-stop it.

- [ ] **Install.** The app opens; keys, memories, routines and chat history are still there;
  Accessibility is still on.
- [ ] **Shared link.** With the TV set up and on, share text from a notes app that holds a YouTube
  link plus other words ("<link> also set a 5 minute timer"). Expected: the video plays on the TV,
  the chat bubble shows only the link, no timer is set.
- [ ] **Netflix show page.** Say "play <a show this profile has never watched> on Netflix".
  Expected: the show starts without anyone pressing Play, and JARVIS says it is playing.
- [ ] **TV mute.** Say "mute the TV", then say it again. Expected: each reply matches what the TV
  did. If JARVIS can't tell, it says so.
- [ ] **PC request stays out of history.** Needs the paired Windows app and Settings ▸ PC & WhatsApp ▸
  "Let my PC ask this phone to do things". Ask the phone "what is the capital of Japan?". From the
  PC, send "set a 5 minute timer on my phone". Then ask the phone "what was the last thing I asked
  you?". Expected: the Japan question, with no mention of the timer.
- [ ] **Still on screen.** Close and reopen the app: the PC request and its reply are still in the chat.
- [ ] **Same through WhatsApp** (optional, needs a second phone). Set "Answer WhatsApp here" to
  Always and list that phone; send "Jarvis, set a 5 minute timer" from it, then repeat the question.

Unit tests only, nothing to try on a device: sorting of "RC3"-style update tags, and the memory
digest skipping outside requests.
