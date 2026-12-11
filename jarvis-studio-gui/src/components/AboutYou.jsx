/* Settings ▸ About you: what JARVIS should know about the user, and how it should come
 * across (memory/profile.ts). Saved on its own button, not the sheet's "Save changes":
 * it isn't part of the config, and it takes effect from the next message. */

import { useState } from "react";
import { Field, Group, More } from "./Sheet";
import {
  ABOUT_MAX,
  PERSONALITY_MAX,
  PERSONALITY_PRESETS,
  loadProfile,
  saveProfile,
} from "../brain/memory/profile";

function Count({ text, max }) {
  const over = text.length > max;
  return (
    <span className={`ay-count${over ? " is-over" : ""}`} aria-live="polite">
      {text.length} / {max}
    </span>
  );
}

export default function AboutYou() {
  const [saved, setSaved] = useState(loadProfile);
  const [about, setAbout] = useState(saved.about);
  const [personality, setPersonality] = useState(saved.personality);
  const [status, setStatus] = useState("");
  const dirty = about !== saved.about || personality !== saved.personality;

  const save = () => {
    const res = saveProfile({ about, personality });
    setStatus(res.summary);
    if (res.ok) {
      setSaved(res.profile);
      setAbout(res.profile.about);
      setPersonality(res.profile.personality);
    }
  };

  return (
    <>
      <Group title="About you">
        <Field
          label="What JARVIS should know about you"
          hint="Your name, where you live, work, family, what you care about, how you like things done. It's background for every answer, never shown to anyone else, and left out when JARVIS answers someone else's WhatsApp message."
        >
          <textarea
            className="sp-input ay-text"
            rows={6}
            value={about}
            placeholder="I'm Asha. I live in Pune and work as a nurse on rotating shifts. I'm vegetarian. My sister is Priya."
            onChange={(e) => setAbout(e.target.value)}
          />
          <Count text={about} max={ABOUT_MAX} />
        </Field>
      </Group>
      <Group title="Personality">
        <Field
          label="How JARVIS should come across"
          hint="Tone, manner, what to call you. It shapes how JARVIS talks, not what it may do: it still tells you plainly when something didn't work."
        >
          <div className="ay-presets" role="group" aria-label="Start from">
            {PERSONALITY_PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                className={`ay-preset${personality === p.text ? " is-on" : ""}`}
                onClick={() => setPersonality(p.text)}
              >
                {p.name}
              </button>
            ))}
          </div>
          <textarea
            className="sp-input ay-text"
            rows={4}
            value={personality}
            placeholder="Leave empty for JARVIS's own manner: calm, precise, lightly witty."
            onChange={(e) => setPersonality(e.target.value)}
          />
          <Count text={personality} max={PERSONALITY_MAX} />
        </Field>
        <div className="sp-field ay-actions">
          <span className="sp-desc" aria-live="polite">
            {dirty ? "Not saved yet." : status}
          </span>
          <button
            type="button"
            className={`sp-btn${dirty ? " sp-btn--primary" : ""}`}
            disabled={!dirty}
            onClick={save}
          >
            Save
          </button>
        </div>
        <div className="sp-field">
          <More label="Where this goes">
            Both stay on this phone, with the rest of JARVIS&apos;s memory, and are sent to the AI
            model with each request, like the facts JARVIS remembers. Clear both boxes and save to
            remove them.
          </More>
        </div>
      </Group>
    </>
  );
}
