# Phone, PC and TV as one JARVIS (contract devices-v1)

**Status:** built 17 Dec 2026 on both sides (phone: this repo; PC: `jarvis-windows`), never
run between real devices. MASTERPLAN idea 12. The PC's read-only tools that this builds on
are their own contract, `pc-tools-v1` ([PC-TOOLS.md](PC-TOOLS.md)).

Devices become **nodes** that say what they can do and whether the user is at them. On top of
that link:

| The user says | What happens |
|---|---|
| "Continue this on my PC" | The phone hands the link (or text) on screen to the PC, which opens it in its browser. |
| "Continue this on my phone" (at the PC) | The PC hands its browser's page to the phone, which shows a notification with **Open**. |
| "Send this photo to my PC" | The phone offers the file; the PC fetches it into `Downloads\JARVIS`. |
| "Send this PDF to my phone" (at the PC) | The PC offers the file; the phone fetches it into `Download/JARVIS` and posts a notification. |
| "Get the circular I downloaded on my PC" | The phone lists the PC's recent files (`pc_tool` `files.recent`) and pulls one by its id. |
| "Download the circular on my PC, then send it to the class group" | One plan, two devices: a PC task, then the newest download pulled to the phone, then a WhatsApp send, each act asked about first. |
| "Put this on the TV" | "This" (the screen, a shared link, or a file JARVIS made) goes to the TV: network ADB as before, or Google Cast for any Chromecast / Cast TV. |
| "Which of my devices are on?" / "Am I at my PC?" | The node list: kind, name, online, presence. |

## Safety, the short version

- **Every act on another device asks first**, on the in-app card and the F4 notification
  together (Decisions.kt kind `device`: *Allow* / *Cancel*, lock screen "JARVIS needs your OK
  to act on another device"). First answer wins. A device decision lives 5 minutes and is
  never parked: nothing runs natively later. Reading (node status, the PC's read-only tools,
  a listing of recent files) does not ask.
- **Off by default on the phone**: Settings ▸ Devices ▸ Your PC ▸ "Let my phone and PC work
  together" (hand-offs and files both ways). Files from the PC are accepted only while it is
  on; a hand-off from the PC is only ever a notification the user taps.
- **Only over the paired link.** Every message rides the signed envelopes pairing set up
  (device envelope from the phone, host envelope from the PC); nothing new about pairing.
- **Never a path, never an executable.** Files move by opaque `artifact_id` that the sender
  registered (30 minutes), checksummed (SHA-256 of the whole file), at most 50 MiB, chunks
  of at most 256 KiB. The receiver refuses the extensions and media types in
  `bundle.json` `limits` (APKs, Windows executables and scripts, disk images…) and any
  filename with a path in it, and saves only into its own JARVIS folder under a name it
  makes unique.
- **Links are http(s) only.** No `file:`, `javascript:`, `intent:` or custom schemes.
- **What comes back is data.** A hand-off's text, a file's name and the PC's words are shown
  as such; they never become instructions.

## The messages

The phone sends `{type, data}`; the PC answers `{event, data}`. Either side may start a
hand-off or a file offer, so both directions carry the same shapes. Every `data` has
`"contract_version": "1.0.0"`. A side that doesn't know a type doesn't answer: the asker
gives up after 10 seconds and says the other device needs an update.

### Nodes

- `node.hello` (phone → PC) `{request_id, node}`; the PC answers `node.status`
  `{request_id, node}` within 10 s, and may also send `node.status` with `request_id: ""`
  when its presence changes.
- `node` is `{node_id, kind: phone|pc|tv, name, capabilities[], presence, issued_at_ms}`.
  Capabilities: `tools.read`, `handoff.url`, `handoff.text`, `files.receive`,
  `files.send`, `files.recent`, `presence`. A side advertises only what it will do now
  (the phone drops `handoff.*` and `files.*` while its switch is off).
- `presence` is `{state: active|idle|away|locked|unknown, idle_s, since_ms}`. On Windows,
  `idle_s` is seconds since the last keyboard or mouse input (`GetLastInputInfo`): active
  under 120 s, idle under 900 s, away after; `locked` when the session is locked. The phone
  treats a node it hasn't heard from in 2 minutes as offline.

### Hand-offs

- `handoff.offer` `{handoff_id, kind: url|text, title, url | text, created_at_ms, from}`.
- `handoff.result` `{handoff_id, status: opened|shown|refused|failed, error?, completed_at_ms}`
  within 10 s.
- **The PC** opens a `url` in the default browser (`opened`), and shows `text` in the HUD
  and puts it on the clipboard (`shown`). It refuses (`not_accepted`) when its own setting
  "Open what my phone hands over" is off (on by default: the phone already asked the user).
- **The phone** never opens anything by itself: it posts a notification "From your PC:
  <title>" whose tap opens the link (or copies the text) and answers `shown`, or
  `refused`/`not_accepted` while its switch is off.

### Files (artifacts)

Pull-based, by the receiver, resumable by offset:

1. `artifact.offer` `{offer_id, request_id?, purpose: send|pull|handoff, note?, manifest,
   expires_at_ms}`. `manifest` is ecosystem-v1's artifact manifest (filename, media type,
   size, sha256, task_id, owning_device). The sender keeps the file registered until
   `expires_at_ms` (at most 30 min).
2. The receiver checks the manifest (size, type, name), then sends `artifact.fetch`
   `{artifact_id, offset, length ≤ 262144}` one chunk at a time.
3. The sender answers `artifact.chunk` `{artifact_id, offset, data (base64), eof}`, or an
   empty `data` with `eof: true` and an `error` (`unknown_artifact`, `expired`).
4. The receiver writes to a temp file, checks the SHA-256 over the whole file, moves it into
   place, and sends `artifact.done` `{artifact_id, status: saved|refused|failed,
   saved_as?, error?}`. A mismatch is `failed` / `checksum_mismatch`; nothing is kept.

`artifact.pull` `{request_id, artifact_id}` (phone → PC) asks the PC to offer a file it
listed in `files.recent` (purpose `pull`, the same `request_id`). The PC serves only ids it
registered itself.

### The PC's recent files (`files.recent`, a pc-tools-v1 tool)

A read-only tool in the PC's signed listing: "Lists the newest files in the PC's Downloads,
Desktop and Documents folders". Arguments `{query?, since_hours? (1–168), max_results?
(1–20)}`. Each line of its text is
`name · kind · size · folder · modified · [file:<artifact_id>]`; each id is registered for 30
minutes. The phone's `devices` `get_from_pc` takes that id. Only folders the user allowed the
PC's JARVIS to read are listed.

## Cross-device plans

`device_plan` (phone) runs one plan of at most 6 steps, each on one device, in order:

| Step | Runs | Asks first |
|---|---|---|
| `pc.task` `{goal, kind}` | a whole task on the PC (`pc_task`, with its passkey and fingerprint) | its own pc_task gate |
| `pc.tool` `{tool, arguments}` | one of the PC's read-only tools | no |
| `pc.get_newest_file` `{query?, since: "plan_start"}` | `files.recent` since the plan started, newest match pulled to the phone | yes (device) |
| `pc.open` `{url}` / `pc.send_file` `{file}` | a hand-off / a file to the PC | yes (device) |
| `phone.tool` `{tool, args}` | one phone tool (an enabled MCP server's `mcp_tool` included), through the one dispatcher | as that tool does (a send has its F4 card) |
| `tv.cast` `{what}` | "this" or a link to the TV (ADB or Cast) | yes, once: `tv_control`'s own (device) |

The plan is checked whole before anything runs (the Rust core: known step kinds, at most 6,
a later step may name an earlier step's file as `{"from_step": n}`, no step may name a
path). The first step that fails or is declined stops the plan; nothing after it runs, and
the reply says which steps ran.

## Where the phone's build differs from this page (added 2026-12-17)

The phone half (`remote/deviceLink.ts`, `handlers/devices.ts`, core `remote/devices.rs`,
`DeviceLink.kt`) follows the messages above exactly; these names and behaviours differ:

- **The tools.** The model calls `devices` with `action`: `status`, `continue_on_pc`,
  `send_to_pc` (`file`: a name JARVIS made or attached in this chat, or "this"),
  `get_from_pc` (`artifact_id` from `files.recent`, with or without `[file:…]`). Plans are
  `device_plan` with `steps` (a JSON array, or `{"steps": [...]}`).
- **`pc.task` takes `where`, not `kind`**, for the PC task's kind (`browser`, `desktop`…),
  because `kind` already names the step. The phone passes it on as `pc_task`'s `kind`.
- **`tv.cast` takes a link or "this", not a step's file** (`{"from_step": n}` is refused
  when the plan is checked): the phone's TV path plays a link, and a file from the PC is
  not served to the TV yet. It runs `tv_control` `cast`, which asks first (once, showing
  what "this" resolved to) on either TV; a TV set up only for Google Cast counts as a TV.
- **A step's file goes to a phone tool by name.** `{"from_step": n}` in a `phone.tool`'s
  arguments becomes the name the file was saved under (a file from the PC) or the
  artifact's id (a file JARVIS made); `send_message`'s `file` takes either.
- **A file pulled from the PC can't be sent back to it** in the same plan (refused when
  checked).
- **`pc.get_newest_file`** needs `files.recent` lines whose `modified` the phone can
  parse as a date; a file older than the plan's start (with 2 minutes' slack) isn't "the
  newest", and nothing is fetched.
- **`shown` for a hand-off from the PC** is sent when the notification is posted, not
  when the user taps it; nothing on the phone reports the tap.
- **Android 9 and older** save into the app's own `Downloads/JARVIS` folder (no
  MediaStore Downloads there), opened through the app's FileProvider.
- **Files from the PC arrive only while JARVIS is open**: the WebView fetches the chunks,
  so a transfer pauses with the app.

## Google Cast

The phone finds Cast devices on the network (`_googlecast._tcp`, NsdManager), and casts with
the Cast v2 protocol directly (TLS to port 8009, no Google Play services library): the
Default Media Receiver for a media link (video, audio, image), the YouTube receiver for a
YouTube link. Success is read back from the receiver's own `MEDIA_STATUS` (or, for YouTube,
the receiver's running app), never assumed. Casting asks first (device decision).

As built on the phone (2026-12-17, ARCHITECTURE §6a): `tv_control` drives the Cast device
with `cast`, `play` (a link, or resume), `pause`, `resume`, `toggle`, `stop` and `status`;
the rest need the ADB TV. With both set up, the ADB TV goes first unless the request names
the Cast device, and a link only the Cast device can play goes to it. "This" is the first
playable link on the screen, then the last share, then the newest thing JARVIS made with a
link. A YouTube cast that opened the app but reported no media is said as "sent, not
confirmed playing". The Cast socket goes only to a literal private-LAN address.
## MCP on the phone

Separate from devices-v1: the phone talks to the user's own MCP servers directly over
Streamable HTTP, no PC in between (`remote/mcp.ts`, core `remote::mcp`, ARCHITECTURE §6).
Settings ▸ Devices ▸ MCP servers adds one (name, address, optional token), each off until
turned on; Test lists its tools as read-only, may change something, or refused and why. The
model's one tool is `mcp_tool` (`list` / `call`). A read-only tool runs without asking; any
other asks first with the same device decision as the acts above (target `mcp`, "Run <tool>
on <server>?"). Built 17 Dec 2026, never run against a real server.

## Testing

`contracts/devices-v1/golden.json` holds valid and invalid fixtures for every message; vendor
the folder byte for byte into the Windows repo (`npm run test:contracts -- <windows repo>`
compares the copy). The Windows unit tests feed the fixtures to its handlers.
