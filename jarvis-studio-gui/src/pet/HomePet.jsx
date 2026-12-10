/* HomePet.jsx — Blip on the phone home's bar. Its own component, so the pet's clock
   ticks re-render only the pet. */
import Blip from "./Blip";
import { usePet } from "./usePet";

export default function HomePet({ status, messages, paused, className }) {
  const pet = usePet({ status, messages, paused });
  return (
    <Blip
      identity={pet.identity}
      mood={pet.mood}
      act={pet.act}
      onTap={pet.onTap}
      onHold={pet.onHold}
      className={className}
    />
  );
}
