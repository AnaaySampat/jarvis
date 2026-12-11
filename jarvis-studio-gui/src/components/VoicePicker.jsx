import { useEffect, useState } from "react";
import { androidPlatform } from "../brain/platform";
import { listVoices } from "../brain/platform/webspeech";
import { Field } from "./Sheet";

/** Which installed voice speaks JARVIS's replies. "" leaves it to the engine: the
 *  best installed voice for the phone's language (British English for English). */
export default function VoicePicker({ value, onChange }) {
  const [voices, setVoices] = useState(null);

  useEffect(() => {
    let alive = true;
    let timer;
    // The first call starts the speech engine; it reports `ready` once it can list.
    const load = async (tries) => {
      const { ready, voices: found } = await listVoices();
      if (!alive) return;
      if (!ready && tries > 0) timer = setTimeout(() => void load(tries - 1), 700);
      else setVoices(found);
    };
    void load(4);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const missing = Boolean(value) && voices !== null && !voices.some((v) => v.name === value);
  return (
    <Field label="Voice">
      <select
        aria-label="Voice"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={voices === null}
      >
        <option value="">Automatic — the best voice for your language</option>
        {missing && <option value={value}>{value} (not installed)</option>}
        {(voices ?? []).map((v) => (
          <option key={v.name} value={v.name}>
            {v.language} · {v.name}
            {v.network ? " · online" : ""}
          </option>
        ))}
      </select>
      <p className="sp-desc">
        {voices === null
          ? "Loading the phone's voices…"
          : voices.length
            ? "Applies when you save changes. More voices come from the phone's speech settings."
            : "No voices are installed yet. Add one in the phone's speech settings."}
      </p>
      <button
        type="button"
        className="sp-btn"
        onClick={() => void androidPlatform.system.control("speech")}
      >
        Open speech settings
      </button>
    </Field>
  );
}
