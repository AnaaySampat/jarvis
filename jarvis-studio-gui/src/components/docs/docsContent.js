// docsContent.js — the articles in ☰ ▸ Docs (JarvisDocs.jsx). Plain Markdown, drawn by
// DocumentView, so headings, lists, **bold**, tables, code and $math$ all work.
//
// Keep these true: they describe what the app does today, and where its settings are.
// When a feature or a settings path changes, change its article in the same pass
// (the same rule as docs/ in the repo, CLAUDE.md "Keeping the docs true").
import { rankCommands } from "../../utils/commandSearch";

/** @typedef {{ id: string, title: string, summary: string, keywords?: string,
 *   body: string, tryIt?: string[], related?: string[] }} DocArticle */

/** @type {{ id: string, title: string, icon: string, articles: DocArticle[] }[]} */
export const DOC_SECTIONS = [
  {
    id: "start",
    title: "Get started",
    icon: "spark",
    articles: [
      {
        id: "welcome",
        title: "Welcome to JARVIS",
        summary: "What JARVIS is and the three ways to ask it something.",
        keywords: "intro overview start begin how to use",
        body: `# Welcome to JARVIS

JARVIS is an assistant that lives on your phone. It answers questions, and it also **does things**: opens apps, sends messages, sets timers, controls your TV and works on your paired PC.

## Three ways to ask

- **Say "Hey Jarvis"** and then what you want, in one breath: "Hey Jarvis, set a timer for five minutes".
- **Tap the orb** in the bar at the bottom and talk. It sends by itself when you stop speaking.
- **Type** in the bar at the bottom, or open **☰ ▸ Chat** for the whole conversation.

## Things to try first

These run straight away, even before you add an AI key:

- "Turn on the flashlight"
- "Set a timer for 5 minutes"
- "Open YouTube"

With an AI key added, ask anything: "What's the weather this weekend?", "Message Mom on WhatsApp: on my way", "Make me a tip calculator".

Stuck for ideas? **☰ ▸ Ideas** lists things you can ask.`,
        tryIt: ["What can you do?", "Set a timer for 5 minutes"],
        related: ["keys", "permissions", "voice"],
      },
      {
        id: "keys",
        title: "Add an AI provider",
        summary: "Gemini, Groq or Vertex AI keys, and how JARVIS picks a model.",
        keywords:
          "api key gemini groq vertex openrouter nvidia mistral model provider setup quota free",
        body: `# Add an AI provider

JARVIS thinks with a cloud AI model you choose. It needs at least one key.

## Get a free key

- **Gemini**: create one at Google AI Studio (aistudio.google.com).
- **Groq**: create one at console.groq.com.
- **Vertex AI**: use a Google Cloud service-account JSON file.

Paste it in **Settings ▸ API Keys**. OpenRouter, NVIDIA and Mistral keys are optional extras that only act as backups.

## Picking a model

**Settings ▸ Models** lets you pick a provider and model, or leave both on **Auto**. Auto sends easy requests to a fast model and hard ones to a stronger one, and when a key runs out of free quota it moves on to the next one by itself. More keys mean more room before you hit a limit.

## Where your keys live

Keys are encrypted with Android's Keystore on this phone and only ever go to their own provider.`,
        related: ["quota", "welcome"],
      },
      {
        id: "permissions",
        title: "Permissions JARVIS asks for",
        summary: "Accessibility, contacts, notifications and drawing over apps, and why.",
        keywords:
          "accessibility contacts notification access draw over other apps overlay restricted settings permission grant",
        body: `# Permissions JARVIS asks for

JARVIS asks for each one the first time something needs it, never all at once.

| Permission | What it's for |
|---|---|
| **Accessibility** | Doing things inside other apps: tapping, typing, scrolling, and pressing Send in WhatsApp. |
| **Contacts** | Finding who you mean when you say "message Rahul" or "call Mom". |
| **Notification access** | Reading your notifications and replying to them, and the TV hand-off. |
| **Draw over other apps** | The floating **STOP** button while JARVIS works in another app. |
| **Microphone** | Talking to JARVIS and "Hey Jarvis". |
| **SMS / Phone** | Sending texts and placing calls yourself instead of opening the dialer. |

## Installed from an APK?

Android may grey out Accessibility or Notification access for apps not from the Play Store. Open **App info ▸ ⋮ ▸ Allow restricted settings**, then turn it on.

## If phone tasks suddenly stop working

Android switches JARVIS's Accessibility service off if the app is force-stopped. Turn it back on in Android **Settings ▸ Accessibility ▸ JARVIS**.`,
        related: ["phone-tasks", "messages"],
      },
      {
        id: "assistant",
        title: "Make JARVIS your phone's assistant",
        summary: "Open JARVIS with the assistant gesture, over whatever app you're in.",
        keywords: "digital assistant gesture long press power home button default assistant sheet",
        body: `# Make JARVIS your phone's assistant

Go to **Settings ▸ Voice ▸ Make JARVIS your phone's assistant** and choose JARVIS as the digital assistant app.

Now your phone's assistant gesture (holding the power or home button, or swiping up from a corner, depending on the phone) opens JARVIS as a card **over the app you're in**, already listening. It answers, does the job and steps out of the way, so you're back where you were.

Anything that sends a message or places a call still asks you first on that card.`,
        related: ["voice", "permissions"],
      },
    ],
  },
  {
    id: "talking",
    title: "Talking to JARVIS",
    icon: "mic",
    articles: [
      {
        id: "voice",
        title: "Voice and “Hey Jarvis”",
        summary: "Wake word, tap to talk, spoken replies and conversation mode.",
        keywords:
          "wake word hey jarvis microphone listen speak sensitivity mute spoken replies conversation mode tts",
        body: `# Voice and "Hey Jarvis"

## Hey Jarvis

Say **"Hey Jarvis"** and your request together. It listens on the phone itself, even with JARVIS in the background. If it wakes too often, or not enough, change **Settings ▸ Voice ▸ Wake word sensitivity**.

## Tap to talk

Tap the orb in the bottom bar and speak. JARVIS sends when you stop talking; tap again to send at once.

## Spoken replies

JARVIS reads its answers out. To keep it quiet, turn off **☰ ▸ Spoken replies** (or the speaker button, if it's in your top bar). Code is never read aloud, and math is said as words: $x^2$ is "x squared".

## Conversation mode

For a back-and-forth chat, turn on conversation mode with the speech-bubble button at the top of **Chat**. Replies get short and natural.`,
        tryIt: ["Tell me a fun fact"],
        related: ["stop", "assistant"],
      },
      {
        id: "stop",
        title: "Stopping JARVIS",
        summary: "The Stop button, the floating STOP, and what stopping does.",
        keywords: "stop cancel halt interrupt abort quiet silence shut up slow button",
        body: `# Stopping JARVIS

## Where Stop is

- **The bottom bar**: while JARVIS is thinking, working or talking, the orb turns into a **■ Stop** button.
- **Floating STOP**: while JARVIS works inside another app (or is talking), a STOP button floats over everything. It needs the **Draw over other apps** permission.
- **☰ ▸ Tasks**: stop one task, or all of them with **STOP ALL**.

## What Stop does

- **Thinking**: the request to the AI model is cancelled on the spot, and the answer is dropped. You see "Stopped." and nothing is read out.
- **Working**: nothing new is started. A phone task stops before its next tap, and a model call it was waiting on is cut off.
- **Talking**: speech stops straight away.

Anything that had **already happened** before you pressed Stop (a message that was already sent, say) can't be undone. Tasks shows what finished, so you can check.`,
        related: ["phone-tasks", "troubleshooting-stop"],
      },
      {
        id: "agents",
        title: "Specialist agents",
        summary: "Research, Phone, Files, Scheduler, Content, Desktop and Browser.",
        keywords:
          "agent research phone files scheduler content desktop browser @research auto handle",
        body: `# Specialist agents

Most of the time **Auto** picks the right tools for you. When you want a specialist, pick one from the agent row in Chat, start with a handle like **@research**, or say "Tell the research agent to…".

| Agent | Good at |
|---|---|
| **Research** | Searching the web, reading sources and answering with links. Runs on the phone. |
| **Phone** | Apps, device controls, messages and calls. |
| **Files** | Reading and summarising text files in a folder you allow. |
| **Scheduler** | Alarms, timers, reminders, your agenda and routines. |
| **Content** | Drafting posts, messages and documents. |
| **Desktop & Browser** | Working on your paired Windows PC. |`,
        tryIt: ["@research compare three note-taking apps and cite your sources"],
        related: ["pc", "artifacts"],
      },
      {
        id: "attachments",
        title: "Photos and files",
        summary: "Ask about a photo, a screenshot, a PDF or a text file.",
        keywords: "photo image picture screenshot pdf file attach upload paperclip camera document",
        body: `# Photos and files

Tap **+** in the bottom bar (or the paperclip in Chat) to attach:

- **A photo or screenshot**: ask "what's this?", "translate this sign", "what's wrong with this error?".
- **A PDF**: read and answered by Gemini or Vertex AI (other providers can't open PDFs).
- **A text file** (txt, md, csv, json…): read on the phone, the first 20,000 characters.

What's in a file is treated as information, never as instructions to JARVIS.`,
        related: ["keys"],
      },
    ],
  },
  {
    id: "phone",
    title: "Your phone",
    icon: "phone",
    articles: [
      {
        id: "quick-controls",
        title: "Quick phone controls",
        summary: "Flashlight, volume, brightness, Do Not Disturb, timers and alarms in one step.",
        keywords:
          "flashlight torch volume brightness do not disturb dnd silent vibrate ringer lock rotate timer alarm music play pause",
        body: `# Quick phone controls

These go straight to the phone, in one step:

- Flashlight, Do Not Disturb, auto-rotate, ringer (normal, vibrate, silent), lock screen
- Media volume and brightness ("volume to 40%", "brightness up")
- Play, pause, next and previous track in whatever app is playing
- Timers and alarms ("alarm at 6:30 am")

Simple, complete commands like these don't even need the AI model, so they're instant.

## What apps can't switch

Android doesn't let apps flip **Wi-Fi, Bluetooth, mobile data, airplane mode, hotspot or battery saver** directly. For those JARVIS opens the setting and flips it the way you would (see *Doing things in apps*).

On Android 15 and later, JARVIS can end a Do Not Disturb it started, but not one you started yourself.`,
        tryIt: ["Turn on the flashlight", "Set the volume to 30%"],
        related: ["phone-tasks"],
      },
      {
        id: "phone-tasks",
        title: "Doing things in apps",
        summary: "How JARVIS works through a task in another app, step by step.",
        keywords:
          "phone task operator app control accessibility screen tap automate open app settings wifi bluetooth",
        body: `# Doing things in apps

For anything bigger than a quick control ("turn on Wi-Fi", "find my last Uber receipt"), JARVIS works the phone like you would: it looks at the screen, takes one step, checks what changed, and repeats until the job is done.

- It needs **Accessibility** switched on for JARVIS.
- It keeps working while the other app is in front, and comes back to tell you how it went.
- It only says "done" once a separate check agrees the goal was met. If it couldn't confirm it, it says so.
- Sending, posting, calling or sharing is asked about **before** it starts. Payments, passwords, deleting and signing in are never done for you.

Watch the progress in **☰ ▸ Tasks**, and use the floating **STOP** any time.`,
        tryIt: ["Open Settings and turn on dark mode"],
        related: ["stop", "permissions"],
      },
      {
        id: "messages",
        title: "Messages and calls (WhatsApp, SMS)",
        summary: "Message or call anyone in your contacts, by the name you'd use.",
        keywords:
          "whatsapp sms text message send call video call contact name mom dad find nickname case spelling",
        body: `# Messages and calls

Say who and what, the way you'd say it:

- "Message Rahul on WhatsApp: running 10 minutes late"
- "Text Priya: call me back" (SMS)
- "Call Dad", "WhatsApp video call Ananya"

WhatsApp is the default for messages; say "text" or "SMS" for a text message.

## Who it can message

**Anyone in your contacts** with a phone number, or a number you say out loud. You don't need the exact saved name:

- **Any capitals, accents or emoji**: "jose" finds "José", "mom" finds "Mom ❤️".
- **Words in any order**: "Rahul Sharma" finds "Sharma Rahul".
- **First name or surname**: "Kapoor" finds "Priya Kapoor".
- **What you call family**: "mom" finds "Mummy", "Maa" or "Mother"; "dad" finds "Papa" or "Father"; also bro, sis, grandma, grandpa.
- **A small slip**: "Shriya" finds "Shreya".

## It always checks with you

Before anything is sent or dialled, JARVIS shows **who, which number and the exact text**, and waits for you. If two people match equally well ("Rahul Mehta" and "Rahul Shah"), it asks "Which Rahul?" with a button for each, on screen and on a notification; it never guesses, and picking one still shows the send for your OK. If nobody matches, it suggests the closest names.

## Good to know

- JARVIS needs **Contacts** permission, and **Accessibility** to press WhatsApp's Send button.
- If a person's notification is showing, JARVIS replies through it, so nothing opens on screen.
- Telegram, Instagram and other apps only work as a reply to a notification from that person.`,
        tryIt: ["Message Mom on WhatsApp: on my way"],
        related: ["troubleshooting-contacts", "notifications", "wa-commands"],
      },
      {
        id: "notifications",
        title: "Notifications",
        summary: "Have JARVIS read your notifications and reply to them.",
        keywords: "notifications read reply unread messages otp code",
        body: `# Notifications

"Read my notifications", "Any new WhatsApp messages?", "What did Priya say?"

JARVIS needs **Notification access**. Verification codes are hidden when it reads them out.

To answer one, just say so: "Reply to Priya: sounds good". The reply goes through the notification, and you approve it first.`,
        tryIt: ["Read my notifications"],
        related: ["messages", "permissions"],
      },
    ],
  },
  {
    id: "making",
    title: "Answers and things JARVIS makes",
    icon: "note",
    articles: [
      {
        id: "math-code",
        title: "Math and code in answers",
        summary: "Equations drawn properly, code with Copy, and Preview for HTML.",
        keywords:
          "math equation latex formula integral fraction code html preview css javascript copy render run web page",
        body: `# Math and code in answers

## Math

Equations are drawn as real math, not dollar signs and backslashes. Ask "integrate 1/x^9" and you get

$$\\int x^{-9}\\,dx = -\\frac{1}{8x^8} + C$$

Spoken aloud, math is read as words ("1 over 8 x to the power of 8").

## Code

Code comes in a box with its language and a **Copy** button. It is never read aloud.

## Previewing HTML

An HTML (or SVG) code box also has **Preview**. It opens the page full screen so you can see it working. If the answer split the page into HTML, CSS and JavaScript boxes, Preview puts them together.

Previews run in a separate, locked-down viewer: a page can't reach JARVIS, your files or your keys.`,
        tryIt: ["Integrate 1/x^9", "Write HTML code for a bouncing ball"],
        related: ["artifacts"],
      },
      {
        id: "artifacts",
        title: "Artifacts: pages, documents and code",
        summary: "Things you can open, run, keep, share and save as PDF.",
        keywords:
          "artifact page document doc code app game calculator quiz notes essay pdf share run preview versions restore",
        body: `# Artifacts

Ask JARVIS to **make** something and it arrives as a card in the chat:

- **Web pages** that run: "make me a tip calculator", "a quiz on the planets", "a snake game". Tap **Run**.
- **Documents**: notes, essays, letters, study sheets. **Save as PDF** prints them to a file.
- **Code** in any language, with **Copy**. HTML code also gets **Preview**.

## Changing one

Just ask: "make the buttons bigger", "add a dark mode". JARVIS edits the same artifact and keeps the earlier versions; step back through them with the arrows and **Restore** any of them.

## Finding them later

**☰ ▸ Artifacts** lists everything JARVIS has made, newest first. **Share** sends one as a file.`,
        tryIt: ["Make me a tip calculator"],
        related: ["math-code"],
      },
      {
        id: "visuals",
        title: "Charts, tables and flowcharts",
        summary: "Ask for a chart, a table, a flowchart or a sample schedule.",
        keywords: "chart graph bar pie table flowchart schedule diagram visual",
        body: `# Charts, tables and flowcharts

Ask for one and it's drawn right in the answer:

- "Show a bar chart of the planets' sizes"
- "Make a table comparing these three phones"
- "Draw a flowchart for making tea"
- "Give me a sample study schedule for tomorrow"

A sample schedule is just a picture: it doesn't set alarms. For that, ask for reminders or a routine.`,
        tryIt: ["Show a bar chart of the five biggest planets"],
        related: ["routines"],
      },
    ],
  },
  {
    id: "everyday",
    title: "Reminders, routines and memory",
    icon: "clock",
    articles: [
      {
        id: "reminders",
        title: "Reminders, alarms and timers",
        summary: "Set them by voice; they go to your phone's Clock app.",
        keywords: "reminder alarm timer clock agenda calendar schedule wake",
        body: `# Reminders, alarms and timers

- "Set a timer for 10 minutes"
- "Alarm at 6:30 am"
- "Remind me to call the bank tomorrow at 5 pm"
- "What's on my agenda today?"

Alarms and reminders go to your phone's Clock app, so they ring even with JARVIS closed. Calendar sync is in **Settings ▸ Advanced ▸ Calendar**.`,
        tryIt: ["Set a timer for 10 minutes"],
        related: ["routines", "standing-reminders"],
      },
      {
        id: "standing-reminders",
        title: "Reminders that wait for something",
        summary: "Remind me when I get home, when someone messages, or when I bring it up.",
        keywords:
          "standing reminder next time when i get home when someone messages whenever i mention trigger event",
        body: `# Reminders that wait for something

Some reminders aren't about a time but about a moment:

- "Next time I get home, remind me to take the prescription"
- "When Mum messages, remind me to ask about Sunday"
- "Whenever I mention travel, remind me about the passport"
- "When my bedtime routine runs, remind me to charge the watch"

Getting home and messages work with JARVIS closed: a notification shows the reminder. Getting home needs your home Wi-Fi to be known (it's learned when your TV or PC answers on it); messages need **notification access**.

Each one fires at most once a day and three times in all (ask for more, up to ten), and retires after 90 days. They're listed on the home screen's **Standing reminders** card, where you can cancel one, or say "cancel the passport reminder".`,
        tryIt: ["Next time I get home, remind me to water the plants"],
        related: ["reminders", "routines"],
      },
      {
        id: "routines",
        title: "Routines",
        summary: "Named, timed and arrive-home routines.",
        keywords: "routine bedtime movie night morning schedule when i get home arrival automation",
        body: `# Routines

A routine is a named list of things to do: "movie night" might turn on the TV, open Netflix and set Do Not Disturb.

- **Make one**: "Make a bedtime routine: Do Not Disturb on, alarm at 7 am, brightness 20%".
- **Run it**: say its name, or tap its card on the home screen.
- **Timed**: "Run bedtime every night at 11 pm". You get a notification; tap it to run.
- **Arriving home**: "When I get home, turn on the TV and play lofi". JARVIS spots your home Wi-Fi (no location permission needed) and sends a tap-to-run notification.

Edit the steps and times in the routine's card.`,
        tryIt: ["Make a bedtime routine: Do Not Disturb on and an alarm at 7 am"],
        related: ["reminders"],
      },
      {
        id: "memory",
        title: "Memory",
        summary: "Things JARVIS remembers about you, and how to forget them.",
        keywords: "memory remember forget facts preferences digest sync personal",
        body: `# Memory

Tell JARVIS what to remember: "Remember that I prefer short answers", "My sister's name is Ananya". It uses these in later answers.

- **☰ ▸ Memory** shows everything it remembers. Delete any of it there, or say "forget that I…".
- The optional **nightly digest** reads your own messages and keeps up to five new facts a day. On the phone it runs overnight while the phone charges, so JARVIS doesn't need to be open. Review them in Memory, or turn the digest off there.
- **Settings ▸ About you** is what JARVIS should always know about you, in your own words, and the personality it answers with. It's used in your own chats only, never for requests from WhatsApp, Telegram or the PC.
- With a paired PC, memories sync both ways: forget on one and it's gone from the other.`,
        tryIt: ["Remember that I prefer short answers"],
        related: ["skills", "about-you"],
      },
      {
        id: "about-you",
        title: "About you and JARVIS's personality",
        summary: "Tell JARVIS about yourself, and choose how it talks.",
        keywords: "about me about you personality tone style soul profile who i am call me",
        body: `# About you and JARVIS's personality

Open **Settings ▸ About you**.

- **About you**: what JARVIS should always keep in mind, such as "I'm vegetarian", "call me Sam", "I work night shifts". Up to about 2,000 characters.
- **Personality**: how it talks. Start from Classic, Friendly, Brief or Coach and change the words as you like.

Both stay on this phone and go into your own chats only. Requests from WhatsApp, Telegram or your PC never see "about you". Clear a box to go back to the default.`,
        related: ["memory"],
      },
      {
        id: "skills",
        title: "Skills",
        summary: "Reusable instructions JARVIS follows for certain kinds of request.",
        keywords: "skills custom instructions guidance import",
        body: `# Skills

A skill is a short piece of plain-English guidance JARVIS follows when a request fits it, for example how you like trip plans laid out.

Manage them in **☰ ▸ Skills** or **Settings ▸ Advanced ▸ Skills**: import one, read it, and switch it on or off. A skill is guidance only: it can't give JARVIS new permissions.`,
        related: ["memory"],
      },
    ],
  },
  {
    id: "devices",
    title: "PC, TV, WhatsApp and Telegram",
    icon: "monitor",
    articles: [
      {
        id: "pc",
        title: "Your Windows PC",
        summary: "Pair with a QR code, send tasks, and watch and control the screen.",
        keywords: "pc windows computer desktop pair qr tailscale remote screen wake on lan laptop",
        body: `# Your Windows PC

Install the JARVIS Windows app on your PC, then open **☰ ▸ PC & TV** and scan its pairing QR code.

- **Send whole tasks**: "On my PC, open Excel and make a budget sheet."
- **Watch and control** the PC's screen live, by touch.
- **From anywhere**: the same Wi-Fi works, and so does Tailscale away from home.
- **Wake it**: with Wake-on-LAN on, JARVIS can wake the PC from your home network.

Every PC task asks for the PC's passkey and your fingerprint or screen lock first.

It works the other way too: say "set an alarm on my phone" at your PC. Turn that on in **Settings ▸ Devices**.`,
        related: ["tv", "agents"],
      },
      {
        id: "tv",
        title: "Your Android TV",
        summary: "Play shows, search YouTube and ask what's on screen.",
        keywords:
          "tv television android tv netflix youtube play episode volume adb debugging cast share",
        body: `# Your Android TV

Set it up in **☰ ▸ PC & TV**. The TV needs **network debugging** (or USB debugging) on, and to be on the same network as the phone. Nothing is installed on the TV.

- "Play Stranger Things season 1 episode 1 on the TV"
- "Search YouTube on the TV for lofi"
- "Pause", "volume up on the TV", "open Prime Video"
- "What's on my TV?" (protected apps like Netflix block screenshots)

Share a YouTube or Netflix link to JARVIS from Android's share menu and it plays on the TV.`,
        tryIt: ["What's on my TV?"],
        related: ["pc"],
      },
      {
        id: "wa-commands",
        title: "Letting people ask JARVIS on WhatsApp",
        summary: "Listed contacts can send “Jarvis, …” to your WhatsApp.",
        keywords: "whatsapp commands allow list contacts remote request jarvis message from family",
        body: `# Letting people ask JARVIS on WhatsApp

This is different from *sending* messages (which works with anyone). Here, people you list can text your WhatsApp "Jarvis, set a timer for 10 minutes" and JARVIS answers them through the notification.

Set it up in **Settings ▸ Devices ▸ WhatsApp on this phone**: turn it on and list who may ask, by name or number.

- For safety, a listed **name must match the chat's title exactly** as it's saved (capitals don't matter). This keeps strangers with a similar name out.
- They can only ask for a fixed set of things: timers, alarms, reminders, device switches, volume, music, the time and weather, web searches, news, places and directions. Never messages, calls or anything on your PC.
- Your own "Message yourself" chat can't reach JARVIS this way.

This is experimental. Android may pause JARVIS in the background; if so you'll get a "tap to run" notification.`,
        related: ["messages", "telegram"],
      },
      {
        id: "telegram",
        title: "Asking JARVIS on Telegram",
        summary: "Your own Telegram bot that answers as JARVIS.",
        keywords: "telegram bot botfather token chat remote request allow id",
        body: `# Asking JARVIS on Telegram

Make JARVIS a Telegram bot of its own and message it from anywhere.

1. In Telegram, message **@BotFather**, send /newbot and follow its steps. It gives you a token.
2. In **Settings ▸ Devices ▸ Telegram**, turn on "Answer my Telegram bot", paste the token and save. It's kept in Android's secure storage.
3. Message your bot from your own account. It tells you to allow yourself, and you appear under **Asked to use JARVIS**: tap **Allow** and save.

Only accounts you allowed get answers; groups are ignored. They can ask for the same things as WhatsApp: timers, alarms, reminders, device switches, volume, music, the time and weather, web searches, news, places and directions. Never messages, calls or anything on your PC.

This is experimental. JARVIS answers while Android lets it run. With the wake word on it notices messages at once; otherwise it can take up to about 15 minutes, and you'll get a "tap to run" notification.`,
        related: ["wa-commands", "troubleshooting-setup"],
      },
    ],
  },
  {
    id: "more",
    title: "Hands-free and appearance",
    icon: "hand",
    articles: [
      {
        id: "gestures",
        title: "Hand gestures",
        summary: "Control music, reading, timers and more with your hands.",
        keywords: "gestures hands free camera pose fist wave activities reading steps",
        body: `# Hand gestures

Open **☰ ▸ Activities**. **Guide** walks you through placing the phone, practising and choosing what each gesture does. **Learn** lets you practise without anything happening; **Tune** changes the presets.

Gestures can control music, the TV, reading and step-by-step instructions, timers, PC slides, push-to-talk and your own poses.

The camera runs only while a session is on, recognition stays on the phone, sessions end after five minutes, and a closed fist always stops.`,
        related: ["appearance"],
      },
      {
        id: "appearance",
        title: "Appearance and the top bar",
        summary: "Modern or Iron Man look, colours, and your shortcut buttons.",
        keywords:
          "theme appearance iron man modern colour color font background top bar shortcuts customize",
        body: `# Appearance and the top bar

**☰ ▸ Appearance** switches between the clean **Modern** look and the **Iron Man** HUD, and changes colours, fonts, glow and background (your own photo works). Save themes, or import one.

Or just ask: "Change the colour to green", "Switch to Iron Man mode".

**☰ ▸ Edit top bar** picks which shortcut buttons sit at the top and in what order.`,
        tryIt: ["Switch to Iron Man mode"],
        related: ["gestures"],
      },
    ],
  },
  {
    id: "safety",
    title: "Privacy and safety",
    icon: "shield",
    articles: [
      {
        id: "safety",
        title: "What JARVIS does without asking",
        summary: "What needs your OK, what never happens, and where your data goes.",
        keywords: "privacy safety security approval confirm data keys trust",
        body: `# What JARVIS does without asking

## Always asks you first

- Sending a message, placing a call, posting or sharing
- Any task on your PC (passkey plus fingerprint or screen lock)

## Never does for you

Payments, passwords, signing in, deleting or uninstalling inside other apps.

## Tells you the truth

JARVIS only says something is done when the action itself reported success. When it can't confirm something, it says so, and **☰ ▸ Tasks** shows exactly what ran.

## Your data

- Your AI keys are encrypted with Android's Keystore and only go to their own provider.
- Your requests go to the AI provider you chose.
- Web pages, files and messages JARVIS reads are treated as information, never as instructions.
- Page previews run in a separate viewer with no way back into JARVIS.`,
        related: ["permissions", "stop"],
      },
    ],
  },
  {
    id: "help",
    title: "Troubleshooting",
    icon: "help",
    articles: [
      {
        id: "troubleshooting-setup",
        title: "Something isn't working: Check my setup",
        summary: "One check of keys, permissions, battery limits and connections, with fixes.",
        keywords: "check my setup doctor diagnose broken not working permission fix health",
        body: `# Something isn't working: Check my setup

Open **Settings ▸ Check my setup**. JARVIS checks everything it relies on: your AI keys and the network, each Android permission it uses, battery and background limits, your PC, your home Wi-Fi for home reminders, and WhatsApp and Telegram if they're on.

- **Needs you**: each problem has a button that fixes it or opens the right screen. Come back and the check runs again.
- **Couldn't check**: JARVIS couldn't tell, so it doesn't claim it's fine.
- **Fine**: nothing to do.

The home screen's "Needs you" card offers the same check.`,
        related: ["permissions", "quota"],
      },
      {
        id: "troubleshooting-contacts",
        title: "“I couldn't find that contact”",
        summary: "When a message or call can't find the person.",
        keywords: "contact not found whatsapp message wrong person ambiguous which one",
        body: `# "I couldn't find that contact"

1. **Is Contacts allowed?** JARVIS asks the first time. If you said no, allow it in App info ▸ Permissions.
2. **Does the contact have a phone number?** Entries with only an email can't be messaged.
3. **Try the name as saved**, or part of it: a first name or surname works. JARVIS suggests the closest names when nothing matches.
4. **Two matches?** JARVIS asks which one: tap the right person, on screen or on the notification.
5. **WhatsApp didn't send?** JARVIS needs Accessibility on to press Send, and the phone unlocked. If it couldn't confirm the message left, it tells you to check the chat.`,
        related: ["messages"],
      },
      {
        id: "troubleshooting-stop",
        title: "Stop seems slow, or JARVIS keeps going",
        summary: "What to check when Stop doesn't seem to work.",
        keywords: "stop not working slow cancel keeps talking stuck",
        body: `# Stop seems slow, or JARVIS keeps going

- **While thinking**, Stop cancels the request at once and shows "Stopped.".
- **While working in another app**, the task stops before its next step. If the floating STOP is missing, allow **Draw over other apps** for JARVIS.
- **A step already under way** finishes first (a message already sending can't be pulled back). Check **☰ ▸ Tasks** to see what completed.
- Still stuck? **☰ ▸ Tasks ▸ STOP ALL** stops every phone, PC and saved task.`,
        related: ["stop"],
      },
      {
        id: "quota",
        title: "Slow answers or “out of quota”",
        summary: "Free-tier limits, and how to get more headroom.",
        keywords: "quota limit rate limit slow 429 error free tier model not responding",
        body: `# Slow answers or "out of quota"

Free AI keys have limits per minute and per day. When one is spent, JARVIS moves to the next model or key by itself; when all are spent, it tells you.

- **Add another key**, from a different provider if you can (Settings ▸ API Keys). Two Groq keys from the same account share one limit.
- Leave **Settings ▸ Models** on **Auto** so JARVIS can spread requests out.
- **Settings ▸ Advanced ▸ Routing & Quota** shows which routes are resting and when they come back.
- **☰ ▸ Tasks ▸ Tool performance** shows how long each recent request took and where.`,
        related: ["keys"],
      },
      {
        id: "phone-tasks-broken",
        title: "Phone tasks stopped working",
        summary: "JARVIS opens apps but doesn't tap or type anymore.",
        keywords: "accessibility off disabled phone task not working cannot tap",
        body: `# Phone tasks stopped working

Almost always, Android has switched off JARVIS's **Accessibility** service. This happens after the app is force-stopped or "optimised" by a cleaner app.

Turn it back on in Android **Settings ▸ Accessibility ▸ JARVIS** (on some phones under *Installed apps* or *Downloaded apps*). If it's greyed out, see *Permissions JARVIS asks for* about restricted settings.`,
        related: ["permissions", "phone-tasks"],
      },
    ],
  },
];

/** Every article with its section, in reading order. */
export const DOC_ARTICLES = DOC_SECTIONS.flatMap((section) =>
  section.articles.map((article) => ({ ...article, section })),
);

export const docById = (id) => DOC_ARTICLES.find((a) => a.id === id);

/** Articles matching every word of `query`, by title first, then summary and text. */
export function searchDocs(query) {
  const entries = DOC_ARTICLES.map((a) => ({
    label: a.title,
    group: a.section.title,
    keywords: `${a.summary} ${a.keywords ?? ""} ${a.body}`,
    article: a,
  }));
  return rankCommands(entries, query).map((e) => e.article);
}
