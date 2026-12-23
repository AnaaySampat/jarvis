/* Voices.jsx — which of the phone's own voices speaks. Picking one says a few words in it. */
import { useEffect, useState } from "react";
import { Choice, Head, Note } from "../../components/page";
import Sheet from "../../components/Sheet";
import { androidPlatform } from "../../brain/platform";
import { listVoices, setSpeechVoice, webSpeechTTS } from "../../brain/platform/webspeech";
import { Needs } from "./parts";
import { useSave } from "./saving";
import { voiceGroups } from "./wording";

/** null while the phone's speech engine starts: it is asked again until it can say. */
function useVoices() {
  const [voices, setVoices] = useState(null);
  useEffect(() => {
    let live = true,
      timer;
    const load = async (tries) => {
      const { ready, voices: found } = await listVoices();
      if (!live) return;
      if (!ready && tries > 0) timer = setTimeout(() => void load(tries - 1), 700);
      else setVoices(found);
    };
    void load(4);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  return voices;
}

export default function VoicesPage({ open, onClose, sysInfo, onSave }) {
  const voices = useVoices();
  const [save, problem] = useSave(onSave);
  const [all, setAll] = useState(false);
  const value = sysInfo.tts_voice ?? "";
  const groups = voiceGroups(voices ?? [], navigator.language || "en-GB");
  const holds = (g) => g.voices.some((v) => v.value === value);
  const near = groups.filter((g) => g.near || holds(g));
  const shown = all || !near.length ? groups : near;
  const pick = async (name) => {
    if (!(await save({ tts_voice: name }))) return;
    setSpeechVoice(name); // now, not after the next render: this is what speaks next
    void webSpeechTTS.speak("This is how I sound.");
  };
  return (
    <Sheet open={open} title="My voice" onClose={onClose}>
      <Choice
        label="My voice"
        value={value}
        options={[{ value: "", title: "Automatic", sub: "The best one for your phone’s language" }]}
        onPick={(v) => void pick(v)}
      />
      <Needs>
        {problem ||
          (voices && value && !groups.some(holds)
            ? "The voice you picked isn’t on this phone any more. I use the automatic one."
            : "")}
      </Needs>
      {voices === null && <Note>Asking your phone which voices it has…</Note>}
      {voices?.length === 0 && (
        <Note>Your phone has no voices yet. Add one in its speech settings.</Note>
      )}
      {shown.map((g) => (
        <section key={g.code}>
          <Head>{g.name}</Head>
          <Choice label={g.name} value={value} options={g.voices} onPick={(v) => void pick(v)} />
        </section>
      ))}
      {shown.length < groups.length && (
        <p>
          <button type="button" className="pg-link" onClick={() => setAll(true)}>
            {`Other languages (${groups.length - shown.length})`}
          </button>
        </p>
      )}
      <button
        type="button"
        className="pg-link"
        onClick={() => void androidPlatform.system.control("speech")}
      >
        Get more in the phone’s speech settings
      </button>
    </Sheet>
  );
}
