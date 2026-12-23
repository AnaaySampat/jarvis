/* HomePet.jsx — Blip on the phone home's bar. Its own component, so the pet's clock
   ticks re-render only the pet. A tap also opens what Blip has to say: the status light
   and the sensors in use, in words, each with its fix (pet.ts petSignals). */
import Blip from "./Blip";
import { usePet } from "./usePet";

/** The words a tap shows. `onAction(action)` opens where a line's button leads. */
function PetSays({ lines, onAction, onClose }) {
  return (
    <div className="pet-say" role="status">
      <ul className="pet-say-lines">
        {lines.map((l) => (
          <li key={l.text} className={`pet-say-line pet-say-line--${l.tone}`}>
            <span className="pet-say-dot" aria-hidden="true" />
            <span className="pet-say-text">{l.text}</span>
            {l.action && l.go && onAction && (
              <button
                type="button"
                className="pet-say-go"
                onClick={() => {
                  onClose();
                  onAction(l.action);
                }}
              >
                {l.go}
              </button>
            )}
          </li>
        ))}
      </ul>
      <button type="button" className="pet-say-close" aria-label="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

export default function HomePet({ status, messages, paused, facts, onAction, className }) {
  const pet = usePet({ status, messages, paused, facts });
  return (
    <span className={`pet-perch ${className || ""}`}>
      {pet.saying && <PetSays lines={pet.signals.lines} onAction={onAction} onClose={pet.hush} />}
      <Blip
        identity={pet.identity}
        mood={pet.mood}
        act={pet.act}
        still={pet.still}
        signals={pet.signals}
        onTap={pet.onTap}
        onHold={pet.onHold}
      />
    </span>
  );
}
