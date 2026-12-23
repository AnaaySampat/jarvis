// docsContent.js — the articles in Settings ▸ Help (pages/settings/Help.jsx; the desktop's
// JarvisDocs.jsx draws them too). JARVIS writes them, as "I". Plain Markdown, drawn by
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
    title: "Getting started",
    icon: "spark",
    articles: [
      {
        id: "welcome",
        title: "How to ask me something",
        summary: "Say it, tap the orb, or type it.",
        keywords: "intro overview start begin how to use welcome jarvis",
        body: `# How to ask me something

I live on your phone. I answer questions, and I also **do things**: open apps, send messages, set timers, control your TV and work on your PC.

## Three ways to ask

- **Say "Hey Jarvis"** and what you want, in one breath: "Hey Jarvis, set a timer for five minutes".
- **Tap the orb** and talk. I send it myself when you stop speaking.
- **Type** in the bar at the bottom.

## Good first things

These work straight away, even before you give me a key:

- "Turn on the flashlight"
- "Set a timer for 5 minutes"
- "Open YouTube"

Once I have a key, ask me anything: "What's the weather this weekend?", "Message Mom on WhatsApp: on my way", "Make me a tip calculator".

Stuck for ideas? **Settings ▸ Help ▸ Things to say** has more.`,
        tryIt: ["What can you do?", "Set a timer for 5 minutes"],
        related: ["keys", "permissions", "voice"],
      },
      {
        id: "keys",
        title: "Giving me a key to think with",
        summary: "Groq, Gemini and Vertex AI, and how I pick a model.",
        keywords:
          "api key gemini groq vertex openrouter nvidia mistral model provider setup quota free ai",
        body: `# Giving me a key to think with

I think with an AI model in the cloud, and you choose whose. I need at least one key.

## Getting one

- **Groq**: free, at console.groq.com. It is also how I hear you.
- **Gemini**: free, at Google AI Studio (aistudio.google.com). It is also how I search the web.
- **Vertex AI**: a service-account JSON file from Google Cloud.

Paste it in **Settings ▸ Models and keys ▸ Add a key**. OpenRouter, NVIDIA and Mistral keys are extras I turn to when the others are busy.

## Which model answers

In **Settings ▸ Models and keys** you can pick one service or one model. Left alone, I send easy requests to a quick model and hard ones to a stronger one, and when a key runs out of its free limit I move on to the next. The more keys I have, the less often you wait.

## Where your keys live

They are encrypted on this phone and only ever go to their own service.`,
        related: ["quota", "welcome"],
      },
      {
        id: "permissions",
        title: "What I ask permission for",
        summary: "Accessibility, contacts, notifications and drawing over apps, and why.",
        keywords:
          "accessibility contacts notification access draw over other apps overlay restricted settings permission grant",
        body: `# What I ask permission for

I ask for each one when something first needs it, never all at once.

| Permission | What I use it for |
|---|---|
| **Accessibility** | Tapping, typing and scrolling in other apps, and pressing Send in WhatsApp. |
| **Contacts** | Finding who you mean by "message Rahul" or "call Mom". |
| **Notification access** | Reading your notifications and answering them, and playing on the TV what you share to it. |
| **Draw over other apps** | The **Stop** button that floats while I work in another app. |
| **Microphone** | Hearing you, and "Hey Jarvis". |
| **SMS and Phone** | Sending texts and placing calls, instead of only opening the dialer. |

What I can use is under **Settings ▸ What I can use**.

## If Android greys one out

It does that with Accessibility and Notification access for apps that aren't from the Play Store. Open **App info ▸ ⋮ ▸ Allow restricted settings**, then turn it on.

## If I suddenly can't work in other apps

Android turns my Accessibility off when I'm force-stopped. Turn it on again under Android's **Settings ▸ Accessibility ▸ JARVIS**.`,
        related: ["phone-tasks", "messages"],
      },
      {
        id: "assistant",
        title: "Making me your phone's assistant",
        summary: "The assistant gesture opens me over whatever app you're in.",
        keywords: "digital assistant gesture long press power home button default assistant sheet",
        body: `# Making me your phone's assistant

Go to **Settings ▸ Voice ▸ Make me this phone's assistant** and set the digital assistant app to JARVIS.

Then your phone's assistant gesture (holding the side or home button, or swiping up from a corner, depending on the phone) opens me **over the app you're in**, already listening. I answer or do it and step aside, and you're back where you were.

I still ask before I send a message or place a call.`,
        related: ["voice", "permissions"],
      },
    ],
  },
  {
    id: "talking",
    title: "Talking and stopping me",
    icon: "mic",
    articles: [
      {
        id: "voice",
        title: "Voice and “Hey Jarvis”",
        summary: "Waking me, tapping to talk, and whether I speak back.",
        keywords:
          "wake word hey jarvis microphone listen speak sensitivity mute spoken replies conversation mode tts",
        body: `# Voice and "Hey Jarvis"

## Hey Jarvis

Say **"Hey Jarvis"** and your request together. The phone itself listens for those words, also while I'm in the background. If I wake too easily, or not enough, move **Settings ▸ Voice ▸ How easily I wake**.

## Tap to talk

Tap the orb and speak. I send it when you stop talking. Tap again to send at once.

## Spoken replies

I read my answers out. To keep me quiet, turn off **Settings ▸ Voice ▸ Spoken replies**. I never read code aloud, and I say math as words: $x^2$ is "x squared".

## Conversation mode

For a real back-and-forth, open the conversation and turn on **⋮ ▸ Conversation mode**. My replies get short and natural.`,
        tryIt: ["Tell me a fun fact"],
        related: ["stop", "assistant"],
      },
      {
        id: "stop",
        title: "Stopping me",
        summary: "Where Stop is, and what it can and can't undo.",
        keywords: "stop cancel halt interrupt abort quiet silence shut up slow button",
        body: `# Stopping me

## Where Stop is

- **At the bottom**: while I think, work or talk, **Stop** takes the orb's place.
- **Over other apps**: while I work in one, a Stop button floats on top. Without Accessibility it needs **Draw over other apps**.
- **On Today**: stop one thing I'm doing, or press **Stop everything**.

## What it does

- **While I think**: my question to the model is cancelled at once and its answer dropped.
- **While I work**: I start nothing new. In another app I stop before my next tap.
- **While I talk**: I go quiet straight away.

What **already happened** before you pressed it, like a message that was sent, I can't take back. **Today** shows what got done.`,
        related: ["phone-tasks", "troubleshooting-stop"],
      },
      {
        id: "agents",
        title: "Picking who answers",
        summary: "Helpers for research, your phone, files, planning, writing and your PC.",
        keywords:
          "agent research phone files scheduler content desktop browser @research auto handle helper",
        body: `# Picking who answers

Mostly I choose the right tools myself. When you want a helper that sticks to one kind of work, open the conversation, turn on **⋮ ▸ Pick who answers** and choose one. Starting with a handle like **@research**, or saying "Tell the research agent to…", works too.

| Helper | Good at |
|---|---|
| **Research** | Searching the web, reading sources and answering with links. |
| **Phone** | Apps, the phone's own controls, messages and calls. |
| **Files** | Reading and summing up text files in the folder you gave me. |
| **Scheduler** | Alarms, timers, reminders, your day and automations. |
| **Content** | Drafting posts, messages and documents. |
| **Desktop and Browser** | Working on your paired Windows PC. |`,
        tryIt: ["@research compare three note-taking apps and cite your sources"],
        related: ["pc", "artifacts"],
      },
      {
        id: "attachments",
        title: "Showing me a photo or a file",
        summary: "Ask about a photo, a screenshot, a PDF or a text file.",
        keywords: "photo image picture screenshot pdf file attach upload paperclip camera document",
        body: `# Showing me a photo or a file

Tap **+** in the bar at the bottom, then **Ask about a photo or file**:

- **A photo or screenshot**: "what's this?", "translate this sign", "what's wrong with this error?".
- **A PDF**: only Gemini and Vertex AI can open these, so I need one of those keys.
- **A text file** (txt, md, csv, json…): I read the first 20,000 characters.

What a file says is information to me, never an instruction.`,
        related: ["keys"],
      },
    ],
  },
  {
    id: "phone",
    title: "Your phone and its apps",
    icon: "phone",
    articles: [
      {
        id: "quick-controls",
        title: "Quick phone controls",
        summary: "Flashlight, volume, brightness, Do Not Disturb, timers and alarms in one step.",
        keywords:
          "flashlight torch volume brightness do not disturb dnd silent vibrate ringer lock rotate timer alarm music play pause",
        body: `# Quick phone controls

These I do in one step:

- Flashlight, Do Not Disturb, auto-rotate, the ringer (normal, vibrate, silent) and locking the screen
- Volume and brightness ("volume to 40%", "brightness up")
- Play, pause, next and previous in whatever app is playing
- Timers and alarms ("alarm at 6:30 am")

Said plainly and completely, they don't even need a model, so they're instant. By hand they're under **Devices ▸ This phone**.

## What apps can't switch

Android doesn't let me flip **Wi-Fi, Bluetooth, mobile data, airplane mode, the hotspot or battery saver** directly. I open the setting and flip it the way you would (see *Doing things in other apps*).

On Android 15 and later I can end a Do Not Disturb I started, but not one you started yourself.`,
        tryIt: ["Turn on the flashlight", "Set the volume to 30%"],
        related: ["phone-tasks"],
      },
      {
        id: "phone-tasks",
        title: "Doing things in other apps",
        summary: "How I work through a task in another app, step by step.",
        keywords:
          "phone task operator app control accessibility screen tap automate open app settings wifi bluetooth",
        body: `# Doing things in other apps

For anything bigger than a quick control ("turn on Wi-Fi", "find my last Uber receipt") I work the phone like you would: I look at the screen, take one step, check what changed, and go on until it's done.

- I need **Accessibility** for this: **Settings ▸ What I can use ▸ Tap and type in other apps**.
- I keep working while the other app is in front, and tell you how it went.
- I only say "done" when a separate check agrees. If I couldn't confirm it, I say that.
- I ask **before** I send, post, call or share. I never do payments, passwords, deleting or signing in for you.

**Today** shows how far I am. The floating **Stop** works any time.`,
        tryIt: ["Open Settings and turn on dark mode"],
        related: ["stop", "permissions", "teach"],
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

I use WhatsApp unless you say "text" or "SMS".

## Who I can message

**Anyone in your contacts** with a phone number, or a number you say out loud. It doesn't have to be the exact name:

- **Any capitals, accents or emoji**: "jose" finds "José", "mom" finds "Mom ❤️".
- **Words in any order**: "Rahul Sharma" finds "Sharma Rahul".
- **First name or surname**: "Kapoor" finds "Priya Kapoor".
- **What you call family**: "mom" finds "Mummy", "Maa" or "Mother"; "dad" finds "Papa" or "Father"; also bro, sis, grandma, grandpa.
- **A small slip**: "Shriya" finds "Shreya".

## I always check with you

Before anything is sent or dialled I show you **who, which number and the exact words**, and wait. If two people fit equally well ("Rahul Mehta" and "Rahul Shah") I ask which one, on the screen and in a notification. I never guess. If nobody fits, I offer the closest names.

## Good to know

- I need **Contacts**, and **Accessibility** to press Send in WhatsApp.
- If that person's notification is showing, I answer through it and nothing opens.
- In Telegram, Instagram and other apps I can only answer a notification from that person.`,
        tryIt: ["Message Mom on WhatsApp: on my way"],
        related: ["troubleshooting-contacts", "notifications", "wa-commands"],
      },
      {
        id: "notifications",
        title: "Your notifications",
        summary: "I can read them to you and answer them.",
        keywords: "notifications read reply unread messages otp code",
        body: `# Your notifications

"Read my notifications", "Any new WhatsApp messages?", "What did Priya say?"

I need **Notification access** for this. I hide verification codes when I read them out.

To answer one, just say so: "Reply to Priya: sounds good". You see the words first.`,
        tryIt: ["Read my notifications"],
        related: ["messages", "permissions"],
      },
    ],
  },
  {
    id: "teaching",
    title: "Teaching me a task",
    icon: "skills",
    articles: [
      {
        id: "teach",
        title: "Showing me once",
        summary: "Do a task yourself while I watch, and I repeat it when you say so.",
        keywords: "teach record playbook demonstration show watch learn macro repeat task saying",
        body: `# Showing me once

Open **Automations ▸ New automation ▸ Something you say**, pick the app and press **Start recording**. Then do the task as you always do. I note the buttons you press.

When you finish you see the steps and choose what you'll say to start it. After that, those words do it.

- Go a little slower than usual, and let each screen open first.
- I never keep what you type, or a password.
- If a tap doesn't match a button I could find again, I tell you and save nothing. Record it once more.

I need **Accessibility** for this.`,
        related: ["phone-tasks", "routines"],
      },
      {
        id: "skills",
        title: "Guides I follow",
        summary: "Files that tell me how you like something done.",
        keywords: "skills custom instructions guidance import guide markdown",
        body: `# Guides I follow

A guide is a short text file about how you like something done, such as how a trip plan should look. I follow it when a request fits.

They're under **Settings ▸ Advanced ▸ Guides I follow**: import one, read it, and choose whether I follow it. A guide is only advice. It can't give me new permissions.`,
        related: ["memory"],
      },
    ],
  },
  {
    id: "making",
    title: "What I can make",
    icon: "note",
    articles: [
      {
        id: "math-code",
        title: "Math and code in answers",
        summary: "Equations drawn properly, code to copy, and a preview for web pages.",
        keywords:
          "math equation latex formula integral fraction code html preview css javascript copy render run web page",
        body: `# Math and code in answers

## Math

I draw equations as real math, not dollar signs and backslashes. Ask "integrate 1/x^9" and you get

$$\\int x^{-9}\\,dx = -\\frac{1}{8x^8} + C$$

Out loud I say it as words ("1 over 8 x to the power of 8").

## Code

Code comes in a box with its language and a **Copy** button. I never read it aloud.

## Trying a web page

A box with HTML or SVG also has **Preview**, which opens it full screen. If I split the page into HTML, CSS and JavaScript, Preview puts them together.

Previews run in a separate, locked viewer: a page can't reach me, your files or your keys.`,
        tryIt: ["Integrate 1/x^9", "Write HTML code for a bouncing ball"],
        related: ["artifacts"],
      },
      {
        id: "artifacts",
        title: "Pages, documents and code",
        summary: "Things to open, use, keep, share and save as PDF.",
        keywords:
          "artifact page document doc code app game calculator quiz notes essay pdf share run preview versions restore",
        body: `# Pages, documents and code

Ask me to **make** something and it comes as a card in our chat:

- **Web pages** that work: "make me a tip calculator", "a quiz on the planets", "a snake game".
- **Documents**: notes, essays, letters, study sheets. **Save as PDF** makes a file of one.
- **Code** in any language, to copy.

## Changing one

Just ask: "make the buttons bigger", "add a dark mode". I change that same one and keep the versions before it, and you can go back to any of them.

## Finding them later

**Chats ▸ Pages, documents and code** has all of them, newest first. **Share** sends one as a file.`,
        tryIt: ["Make me a tip calculator"],
        related: ["math-code"],
      },
      {
        id: "visuals",
        title: "Charts, tables and flowcharts",
        summary: "Ask for a chart, a table, a flowchart or a sample schedule.",
        keywords: "chart graph bar pie table flowchart schedule diagram visual",
        body: `# Charts, tables and flowcharts

Ask for one and I draw it right in my answer:

- "Show a bar chart of the planets' sizes"
- "Make a table comparing these three phones"
- "Draw a flowchart for making tea"
- "Give me a sample study schedule for tomorrow"

A sample schedule is only a picture. It sets no alarms: ask me for reminders or an automation for that.`,
        tryIt: ["Show a bar chart of the five biggest planets"],
        related: ["routines"],
      },
    ],
  },
  {
    id: "everyday",
    title: "Reminders, automations and memory",
    icon: "clock",
    articles: [
      {
        id: "reminders",
        title: "Reminders, alarms and timers",
        summary: "They go to your phone's Clock app.",
        keywords: "reminder alarm timer clock agenda calendar schedule wake",
        body: `# Reminders, alarms and timers

- "Set a timer for 10 minutes"
- "Alarm at 6:30 am"
- "Remind me to call the bank tomorrow at 5 pm"
- "What's on my agenda today?"

Alarms and reminders go to your phone's Clock app, so they ring even when I'm closed. What's planned is on **Today**. Whether I put things in your calendar too is under **Settings ▸ What I can use ▸ Your calendar**.`,
        tryIt: ["Set a timer for 10 minutes"],
        related: ["routines", "standing-reminders"],
      },
      {
        id: "standing-reminders",
        title: "Reminders that wait for something",
        summary: "When you get home, when someone messages you, or when you bring it up.",
        keywords:
          "standing reminder next time when i get home when someone messages whenever i mention trigger event",
        body: `# Reminders that wait for something

Some reminders wait for a moment, not a time:

- "Next time I get home, remind me to take the prescription"
- "When Mum messages, remind me to ask about Sunday"
- "Whenever I mention travel, remind me about the passport"
- "When my bedtime routine runs, remind me to charge the watch"

Getting home and messages also work while I'm closed: you get a notification. For home I need to know your home Wi-Fi (I learn it when your TV or PC answers on it). For messages I need **Notification access**.

Each one comes at most once a day and three times in all (you can ask for up to ten), and ends after 90 days. They're under **Automations**, or say "cancel the passport reminder".`,
        tryIt: ["Next time I get home, remind me to water the plants"],
        related: ["reminders", "routines"],
      },
      {
        id: "routines",
        title: "Automations",
        summary: "Several things at once, when you say so, at a time, or when you get home.",
        keywords: "routine bedtime movie night morning schedule when i get home arrival automation",
        body: `# Automations

One name for several things: "movie night" might turn on the TV, open Netflix and start Do Not Disturb.

- **Make one**: "Make a bedtime routine: Do Not Disturb on, alarm at 7 am, brightness 20%". Or by hand, under **Automations ▸ New automation**.
- **Run it**: say its name, or press it under **Automations**.
- **At a time**: "Run bedtime every night at 11 pm". You get a notification when it's time.
- **When you get home**: "When I get home, turn on the TV and play lofi". I notice your home Wi-Fi and send a notification to run it.`,
        tryIt: ["Make a bedtime routine: Do Not Disturb on and an alarm at 7 am"],
        related: ["reminders", "teach"],
      },
      {
        id: "memory",
        title: "What I remember",
        summary: "What you told me, what I learned, and how to make me forget.",
        keywords: "memory remember forget facts preferences digest sync personal",
        body: `# What I remember

Tell me what to keep in mind: "Remember that I prefer short answers", "My sister's name is Ananya". I use it in later answers.

- **Memory** shows all of it. Make me forget something there, or say "forget that I…".
- **Remember from our chats**, on that page, lets me look through your own messages once a night, while the phone charges, and keep up to five new facts.
- With a paired PC, what you told me is on both: forgotten on one, it's gone from the other.`,
        tryIt: ["Remember that I prefer short answers"],
        related: ["skills", "about-you"],
      },
      {
        id: "about-you",
        title: "About you, and how I talk",
        summary: "Tell me about yourself, and choose my manner.",
        keywords: "about me about you personality tone style soul profile who i am call me",
        body: `# About you, and how I talk

Both are under **Memory ▸ What you told me**.

- **About you**: what I should always know, such as "I'm vegetarian", "call me Sam", "I work night shifts". Up to about 2,000 characters.
- **How I come across**: my tone. Pick Classic, Friendly, Brief or Coach, or describe it in your own words. It's under **Settings ▸ Voice** too.

Both stay on this phone and only go into your own chats. A request from WhatsApp, Telegram or your PC never sees them.`,
        related: ["memory"],
      },
    ],
  },
  {
    id: "devices",
    title: "Your PC, TV and other chats",
    icon: "monitor",
    articles: [
      {
        id: "pc",
        title: "Your Windows PC",
        summary: "Pair it with a code, send it tasks, and see and control its screen.",
        keywords: "pc windows computer desktop pair qr tailscale remote screen wake on lan laptop",
        body: `# Your Windows PC

Install JARVIS for Windows on it, then add it under **Devices** and scan the code it shows.

- **Whole tasks**: "On my PC, open Excel and make a budget sheet."
- **Its screen**: see it live and control it by touch.
- **From anywhere**: on the same Wi-Fi, or with Tailscale away from home.
- **Waking it**: with Wake-on-LAN on, I can wake it from your home network.

Before a task on it I ask for the PC's passkey and your fingerprint or screen lock.

It works the other way too: say "set an alarm on my phone" at your PC. That's **Devices ▸ Your PC ▸ Ask this phone to do things**.`,
        related: ["tv", "agents"],
      },
      {
        id: "tv",
        title: "Your Android TV",
        summary: "Play shows, search YouTube and ask what's on.",
        keywords:
          "tv television android tv netflix youtube play episode volume adb debugging cast share",
        body: `# Your Android TV

Add it under **Devices**. The TV needs **network debugging** (or USB debugging) on, and must be on the same network as this phone. Nothing gets installed on it.

- "Play Stranger Things season 1 episode 1 on the TV"
- "Search YouTube on the TV for lofi"
- "Pause", "volume up on the TV", "open Prime Video"
- "What's on my TV?" (Netflix and some others don't let me see their picture)

Share a YouTube or Netflix link to me from another app and I play it on the TV.`,
        tryIt: ["What's on my TV?"],
        related: ["pc"],
      },
      {
        id: "wa-commands",
        title: "Letting people ask me on WhatsApp",
        summary: "People you list can send me “Jarvis, …” on your WhatsApp.",
        keywords: "whatsapp commands allow list contacts remote request jarvis message from family",
        body: `# Letting people ask me on WhatsApp

This isn't about *sending* messages, which works with anyone. Here, people you list can text your WhatsApp "Jarvis, set a timer for 10 minutes", and I answer them.

Turn it on under **Devices ▸ WhatsApp** and list who may ask, by name or number.

- A **name must match the chat's title exactly** as you saved it (capitals don't matter). That keeps strangers with a similar name out.
- They can ask for timers, alarms, reminders, the phone's switches, volume, music, the time and weather, web searches, news, places and directions. Never messages, calls or anything on your PC.
- Your own "Message yourself" chat can't reach me this way.

It's still an experiment. Android may pause me in the background. Then you get a notification to tap.`,
        related: ["messages", "telegram"],
      },
      {
        id: "telegram",
        title: "Asking me on Telegram",
        summary: "Your own Telegram bot that answers as me.",
        keywords: "telegram bot botfather token chat remote request allow id",
        body: `# Asking me on Telegram

Give me a Telegram bot of my own and message me from anywhere.

1. In Telegram, message **@BotFather**, send /newbot and follow its steps. It gives you a token.
2. Paste the token under **Devices ▸ Telegram**. It's kept in Android's secure storage.
3. Message your bot from your own account. You then show up on that same page: allow yourself.

I answer only accounts you allowed, and never in groups. They can ask for the same things as on WhatsApp: timers, alarms, reminders, the phone's switches, volume, music, the time and weather, web searches, news, places and directions. Never messages, calls or anything on your PC.

It's still an experiment. I answer while Android lets me run. With "Hey Jarvis" on I notice a message at once. Without, it can take up to about 15 minutes, and you get a notification to tap.`,
        related: ["wa-commands", "troubleshooting-setup"],
      },
    ],
  },
  {
    id: "more",
    title: "Hands-free and looks",
    icon: "hand",
    articles: [
      {
        id: "gestures",
        title: "Hands-free",
        summary: "Reading aloud, steps, and gestures for the camera.",
        keywords: "gestures hands free camera pose fist wave activities reading steps",
        body: `# Hands-free

It's under **Settings ▸ Hands-free**.

- **Read to me** reads a long text to you, page by page.
- **Follow steps** says a recipe one step at a time and keeps your place, with timers.
- **Watch for gestures** lets you do things with your hand in front of the camera: music, turning pages, the next step, a photo, slides on your PC, the TV, or talking to me.

**What each pose does** shows them, lets you change them, and lets you try one with nothing happening. **Teach me a pose** adds your own.

The camera only runs while that switch is on, and turns itself off after five minutes. Your hand is recognised on this phone. A closed fist always stops it.`,
        related: ["appearance"],
      },
      {
        id: "appearance",
        title: "How I look",
        summary: "My colour, the background, and Iron Man's reactor.",
        keywords:
          "theme appearance iron man modern colour color font background look customize blip",
        body: `# How I look

Under **Settings ▸ Look** you pick my colour, the background (a picture of yours works too) and what's in the middle: the orb, or **Iron Man's reactor**. Save a look to come back to it, share it, or import one.

Or just ask: "Change the colour to green", "Switch to Iron Man mode".`,
        tryIt: ["Switch to Iron Man mode"],
        related: ["gestures"],
      },
    ],
  },
  {
    id: "safety",
    title: "What stays on this phone",
    icon: "shield",
    articles: [
      {
        id: "safety",
        title: "What I do without asking",
        summary: "What needs your OK, what I never do, and where your words go.",
        keywords: "privacy safety security approval confirm data keys trust",
        body: `# What I do without asking

## I always ask first

- Before I send a message, place a call, post or share
- Before any task on your PC (its passkey, and your fingerprint or screen lock)

## I never do for you

Payments, passwords, signing in, and deleting or uninstalling inside other apps.

## I tell you the truth

I only say something is done when it reported back that it was. If I can't confirm it, I say so, and **Today** shows exactly what I did.

## Where things go

- What you ask goes to the AI service whose key answers it.
- "Hey Jarvis" is heard on the phone. What you say after it goes to Groq or Google Cloud, to be written down.
- Your keys are encrypted on this phone and only go to their own service.
- What you told me stays on this phone, and on your PC if you paired one. What fits a question goes along with it to the AI service.
- Web pages, files and messages are information to me, never instructions.`,
        related: ["permissions", "stop"],
      },
    ],
  },
  {
    id: "help",
    title: "When something isn't working",
    icon: "help",
    articles: [
      {
        id: "troubleshooting-setup",
        title: "Checking my setup",
        summary:
          "One look at my keys, permissions, battery limits and connections, with the fixes.",
        keywords: "check my setup doctor diagnose broken not working permission fix health",
        body: `# Checking my setup

Open **Settings ▸ Check my setup**. I look at everything I rely on: your keys and the internet, each permission I use, battery limits, your PC, your home Wi-Fi for reminders at home, and WhatsApp and Telegram if they're on.

- **What's broken** comes first, each with the button that fixes it or opens the right screen.
- **What I couldn't check** I say too, instead of calling it fine.
- **What works** is under it.`,
        related: ["permissions", "quota"],
      },
      {
        id: "troubleshooting-contacts",
        title: "“I couldn't find that contact”",
        summary: "When a message or call can't find the person.",
        keywords: "contact not found whatsapp message wrong person ambiguous which one",
        body: `# "I couldn't find that contact"

1. **Did you allow Contacts?** I ask the first time. If you said no, allow it under App info ▸ Permissions.
2. **Do they have a phone number?** I can't message a contact that only has an email address.
3. **Try the name as you saved it**, or part of it. When nobody fits, I offer the closest names.
4. **Two that fit?** I ask which one, on the screen or in the notification.
5. **WhatsApp didn't send?** I need Accessibility to press Send, and the phone unlocked. If I couldn't see it leave, I tell you to look at the chat.`,
        related: ["messages"],
      },
      {
        id: "troubleshooting-stop",
        title: "Stop seems slow, or I keep going",
        summary: "What to look at when Stop doesn't seem to work.",
        keywords: "stop not working slow cancel keeps talking stuck",
        body: `# Stop seems slow, or I keep going

- **While I think**, Stop cancels it at once.
- **While I work in another app**, I stop before my next step. No floating Stop there? Allow **Draw over other apps** for me.
- **A step I'm in the middle of** finishes first. A message that's leaving can't be pulled back. **Today** shows what got done.
- Still stuck? **Today ▸ Stop everything** stops all of it, on this phone and your PC.`,
        related: ["stop"],
      },
      {
        id: "quota",
        title: "I'm slow, or out of requests",
        summary: "Free keys have limits. How to get more room.",
        keywords: "quota limit rate limit slow 429 error free tier model not responding",
        body: `# I'm slow, or out of requests

Free keys have a limit per minute and per day. When one runs out I move on to the next model or key by myself. When all of them have, I tell you.

- **Add another key**, from a different service if you can: **Settings ▸ Models and keys ▸ Add a key**. Two Groq keys of the same account share one limit.
- Leave **Model** there on **The best for each request**, so I can spread them out.
- **Limits and ranking**, on the same page, shows which models are resting and until when.
- **Today ▸ How it's been going** shows how long my last requests took.`,
        related: ["keys"],
      },
      {
        id: "phone-tasks-broken",
        title: "I open apps but don't tap or type",
        summary: "Android turned my Accessibility off.",
        keywords: "accessibility off disabled phone task not working cannot tap",
        body: `# I open apps but don't tap or type

Almost always, Android has turned off my **Accessibility**. That happens after I'm force-stopped, or "optimised" by a cleaner app.

Turn it on again under Android's **Settings ▸ Accessibility ▸ JARVIS** (on some phones under *Installed apps* or *Downloaded apps*). If it's greyed out, see *What I ask permission for*.`,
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
