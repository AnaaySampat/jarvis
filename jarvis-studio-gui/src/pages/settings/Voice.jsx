/* Voice.jsx — how JARVIS is woken and how it sounds. Everything is saved as it's changed. */
import { useState } from "react";
import { Head, Key, Note, Row, Slider, Steps, Switch, Value } from "../../components/page";
import Sheet from "../../components/Sheet";
import { Heard } from "../../components/thread";
import { androidPlatform } from "../../brain/platform";
import { normalizeWakeSensitivity } from "../../brain/platform/wakeword";
import {
  loadProfile,
  PERSONALITY_MAX,
  PERSONALITY_PRESETS,
  saveProfile,
} from "../../brain/memory/profile";
import { AskLine, Needs, Pick, Why } from "./parts";
import { useSave, useSettled } from "./saving";

const EASY = (v) =>
  v > 66
    ? "A quiet voice across the room is enough. I may wake by mistake."
    : v > 33
      ? "Your normal voice, from a few steps away."
      : "Only when you speak up, close to the phone.";

// What speech-to-text listens for (stt.ts speechOptions).
const LANGUAGES = [
  { value: "en", title: "English", sub: "I write everything as English, even a word that isn’t." },
  {
    value: "en-hi",
    title: "English and Hindi",
    sub: "I write Hinglish the way you’d type it: “torch on karo”.",
  },
  {
    value: "auto",
    title: "Any language",
    sub: "Instant phone commands are English only. A model answers the rest.",
  },
];

const MANNER = {
  Classic: "Calm and precise, with a dry wit. “Sir” now and then.",
  Friendly: "Warm and casual, by your first name.",
  Brief: "The answer first, no small talk.",
  Coach: "Upbeat, and I nudge you to follow through.",
};

/** How JARVIS comes across (memory/profile.ts): a manner to start from, or your own words. */
function Manner() {
  const [profile, setProfile] = useState(loadProfile);
  const [writing, setWriting] = useState(false);
  const [problem, setProblem] = useState("");
  const now = profile.personality.trim();
  const preset = PERSONALITY_PRESETS.find((p) => p.text === now);
  const keep = (personality) => {
    // Read again: what's written about the user may have changed since this page opened.
    const res = saveProfile({ ...loadProfile(), personality });
    if (res.ok) setProfile(res.profile);
    setProblem(res.ok ? "" : res.summary);
  };
  return (
    <>
      <Pick
        name="How I come across"
        ask="How should I come across?"
        value={preset?.name ?? (now ? "own" : "")}
        options={[
          { value: "", title: "As I am", sub: "Calm, precise, lightly witty." },
          ...PERSONALITY_PRESETS.map((p) => ({
            value: p.name,
            title: p.name,
            sub: MANNER[p.name],
          })),
          { value: "own", title: "In your words", sub: preset || !now ? undefined : `“${now}”` },
        ]}
        again="own"
        onPick={(v) =>
          v === "own"
            ? setWriting(true)
            : keep(PERSONALITY_PRESETS.find((p) => p.name === v)?.text ?? "")
        }
      />
      <Needs>{problem}</Needs>
      <AskLine
        open={writing}
        title="How should I come across?"
        note="My tone, my manner, what I call you. It changes how I talk, not what I may do."
        label="How I come across"
        placeholder="Warm, but short. Call me Anna."
        rows={4}
        max={PERSONALITY_MAX}
        start={now}
        done="Save"
        onDone={keep}
        onClose={() => setWriting(false)}
      />
    </>
  );
}

export default function VoicePage({ open, onClose, go, sysInfo, onSave, muted, onMute }) {
  const [save, problem] = useSave(onSave);
  const wake = sysInfo.wake_word !== false;
  const [easy, setEasy] = useSettled(
    normalizeWakeSensitivity(sysInfo.wake_sensitivity),
    (wake_sensitivity) => save({ wake_sensitivity }),
  );
  const [tile, setTile] = useState(false);
  return (
    <Sheet
      open={open}
      title="Voice"
      onClose={onClose}
      actions={
        <Why title="How I hear you">
          <p>
            “Hey Jarvis” is heard on the phone itself. What you say after it goes to a service that
            writes it down: Groq first, or Google Cloud if you gave me a Vertex AI key.
          </p>
          <p>My voice is your phone’s own text-to-speech.</p>
        </Why>
      }
    >
      <Switch
        title="Wake to “Hey Jarvis”"
        sub="Nothing leaves the phone until I hear it"
        on={wake}
        onChange={(wake_word) => void save({ wake_word })}
      />
      {wake && (
        <Slider
          wake
          name="How easily I wake"
          value={easy}
          step={5}
          Art={Heard}
          note={EASY(easy)}
          onChange={setEasy}
        />
      )}
      <Needs>{problem}</Needs>
      <Switch
        title="Spoken replies"
        sub={muted ? "Off. My answers are only written." : undefined}
        on={!muted}
        onChange={(on) => onMute(!on)}
      />
      <Value
        name="My voice"
        value={sysInfo.tts_voice ? "One you picked" : "Automatic"}
        onClick={() => go("voices")}
      />
      <Pick
        name="Languages you speak"
        ask="Which languages do you speak to me?"
        options={LANGUAGES}
        value={sysInfo.speech_languages || "en"}
        onPick={(speech_languages) => void save({ speech_languages })}
      />
      <Manner />
      <Head>Away from this screen</Head>
      <Switch
        title="Talk over me with earbuds in"
        sub="It cuts me off, and I listen longer after each answer. In the car I keep it short."
        on={sysInfo.hands_free === true}
        onChange={(hands_free) => void save({ hands_free })}
      />
      <Row
        title="Talk from any screen"
        sub="With a tile in your quick settings"
        onClick={() => setTile(true)}
      />
      <Row
        title="Make me this phone’s assistant"
        sub="In the screen that opens, set Digital assistant app to JARVIS"
        onClick={() => void androidPlatform.system.control("assistant")}
      />
      <Note>Your assistant gesture then opens me over the app you’re in, already listening.</Note>
      <Sheet open={tile} low title="Talk from any screen" onClose={() => setTile(false)}>
        <Steps
          steps={[
            { text: "Swipe down twice from the top of the screen" },
            {
              text: (
                <>
                  Tap the pencil, or <Key>Edit</Key>
                </>
              ),
            },
            {
              text: (
                <>
                  Drag <Key>Talk to Jarvis</Key> up to your tiles
                </>
              ),
            },
          ]}
        />
        <Note>
          One tap on it opens me over the app you’re in, already listening. On a locked phone it
          asks you to unlock first.
        </Note>
      </Sheet>
    </Sheet>
  );
}
