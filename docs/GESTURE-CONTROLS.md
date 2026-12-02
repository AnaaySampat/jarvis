# Gesture controls (preview)

Optional hand-gesture control using the phone's front camera, for when the phone is on a desk
or kitchen stand and touch or speech is awkward. Off at launch. Recognition runs on the
device. Accuracy and battery cost are not yet established; see [STATUS.md](STATUS.md) for
what has been checked on a device.

## Using it

Open **Activities** from Settings → Advanced → Activities & gestures, the command palette, or an
Activities top-bar shortcut (Settings → Interface → Edit top bar). Home's **Read text** and
**Follow steps** also open it, without an AI key.

1. Turn on the **Hands-free** camera switch. Android asks for camera and "display over other
   apps" permission.
2. Pick an activity: Voice, Music, Read, Steps, Photo, Routines, or under Devices: Phone,
   Slides, TV, Microphone. Switching keeps the camera running.
3. Lower your hand, then hold one pose. A pose fires once; lower your hand before the next.

The on-screen buttons run the same actions with the camera off (photo needs the camera).
**Pause** keeps the camera on but ignores hand actions. **Stop**, the notification's
**Stop camera**, or a held closed fist ends the session.

A session lasts at most five minutes, and ends on screen lock or removal from recents. It
does not restart after process death or reboot. A small draggable preview stays visible
across apps, but gestures act only while JARVIS is visible and focused. Gestures are blocked
while an approval or clarification is waiting.

## Default gestures

| Activity | Open palm | Peace sign | Thumbs up / down | Swipe left / right |
| --- | --- | --- | --- | --- |
| Voice | Stop speaking | Start / finish listening | | |
| Music, TV | Play / pause | | Volume up / down | Previous / next |
| Phone | Play / pause | | Volume up / down | |
| Slides | PC play / pause | | PC volume | Previous / next slide |
| Read | Stop speaking | Read this page | | Previous / next page |
| Steps | Stop speaking | Repeat step | | Previous / next step |
| Photo | | Photo after 3 s | | |
| Routines | Stop speaking | Run the chosen routine | | |
| Microphone | Mute | Unmute | | |

- **Swipe up** scrolls down and **swipe down** scrolls up in the open reading area, in every
  activity unless you reassign them.
- To swipe, raise your index finger (or open palm) and move your whole hand smoothly.
- **Closed fist** always stops the camera. It needs a longer hold (at least 800 ms, 85%
  confidence) and cannot be reassigned.
- Point up and love sign have no default; assign them if you want them. Phone also has
  buttons for flashlight and brightness; changing brightness can require Android's "Modify system settings"
  permission.

Saved mappings are kept across updates. New defaults apply to a fresh install or after
**Restore defaults**.

## Gesture settings

Opening settings pauses active gestures.

- **Gesture actions**: change what a pose does (from a fixed action list), or test it with
  commands off. **All gestures** shows unassigned poses.
- **Response**: Deliberate, Balanced or Quick presets, or fine-tune hold (default 600 ms),
  release (400 ms) and confidence (80%). Mirroring is on by default. Stop the camera before
  changing these.
- **My gestures**: name a pose, choose its action, start the camera, **Capture pose**. After
  a 3 s countdown it collects eight steady frames. Up to 12 poses; a shape too close to a
  saved one is rejected. Use **Test saved pose**, then **Use my gestures**.
- **Point & pinch**: the index fingertip moves a cursor; pinch to select a navigation button
  or HUD card, or drag a card onto another to reorder. Approval buttons are excluded.

## Activity notes

- **Read**: paste text (30,000 characters) or use the latest reply. Up to 50 bookmarks, tied
  to that exact text.
- **Steps**: one instruction per line (15,000 characters). The timer goes to the system
  Clock; JARVIS shows an estimate and **Manage in Clock**, and cannot confirm its state.
- **Photo**: saved to Pictures/JARVIS (the app's pictures folder on older Android). It uses
  the analysis stream, not full camera resolution.
- **Slides**: needs the paired PC, its live view open and control armed (fingerprint). The
  desktop app must support gesture actions.
- **TV**: connect the TV under Devices first.
- **Microphone**: mutes the system microphone where Android allows it; a meeting app may
  use another input.
- **Routines**: runs a saved routine through the normal flow, including its approvals.

## Privacy and approvals

Frames are not uploaded or recorded. Only an explicit photo saves an image; calibration
saves normalized hand geometry. Settings, reading text and bookmarks stay in local storage.
Bindings are limited to built-in actions: no shell commands, prompts, file paths or approval
responses. Recognition is not identity: a bystander can make a gesture.

## Implementation

- Camera: `GestureCameraService.kt` (CameraX and the bundled MediaPipe recognizer, about 15
  frames per second, up to two hands so extra hands can be rejected). Model provenance and
  license are in the plugin's `assets/GESTURE-MODEL.md`.
- Policy: `src/gestures/engine.ts` (holds, release, swipes, pinch, custom poses). The app
  polls the service over `invoke()`; fist-stop and the notification's Stop also work
  natively without JavaScript.
- A command needs one clear, whole hand, at least a 12-point lead over the runner-up label,
  and three or more matching frames. Stale or duplicate frames do not count, and a tracking
  gap requires a fresh release.
