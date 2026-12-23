/* BlipPage.jsx — meet Blip: what this phone's own looks like, and what its faces mean. Each
   install draws its own (src/pet/); nothing here is ever sent anywhere. */
import { Head, Note, Value } from "../../components/page";
import Sheet from "../../components/Sheet";
import Blip from "../../pet/Blip";
import { usePet } from "../../pet/usePet";

const PERSONALITY = {
  curious: "Curious. Looks around and scans everything",
  sleepy: "Sleepy. Yawns a lot and dozes off early",
  zippy: "Zippy. Can’t sit still, spins and hops",
  cheerful: "Cheerful. Waves and beeps at you",
};
const WEARS = {
  none: "Nothing",
  scarf: "A scarf",
  headset: "A headset",
  bowtie: "A bow tie",
  cap: "A cap",
  monocle: "A monocle",
  santa: "A Santa hat, for the holidays",
  party: "A party hat, for New Year",
  witch: "A witch hat, for Halloween",
  heart: "A heart, for Valentine’s Day",
};
const FACES = [
  ["listening", "Listening", "while you talk"],
  ["thinking", "Thinking", "about a reply"],
  ["working", "Working", "on a task"],
  ["proud", "Proud", "only when it really worked"],
  ["concerned", "Concerned", "something failed"],
  ["unsure", "Unsure", "I couldn’t tell if it worked"],
  ["worried", "Worried", "you’re offline"],
  ["sleepy", "Sleepy", "left alone a while"],
];
const cap = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/** Mounted only while it's open: Blip lives on timers. */
export default function BlipPage({ open, onClose }) {
  return open && <Meet onClose={onClose} />;
}
function Meet({ onClose }) {
  const live = usePet({});
  const pet = live.identity;
  return (
    <Sheet open title={pet.name} onClose={onClose}>
      <div className="st-blip">
        <Blip
          identity={pet}
          mood={live.mood}
          act={live.act}
          size={132}
          onTap={live.onTap}
          onHold={live.onHold}
        />
        <Note>Tap to say hi, hold to pet.</Note>
      </div>
      <Value name="Personality" value={PERSONALITY[pet.personality] ?? cap(pet.personality)} />
      <Value
        name="Shell"
        value={pet.shiny ? "Prism, the rare shiny one (1 in 256)" : cap(pet.shell)}
      />
      <Value name="Antenna" value={cap(pet.antenna)} />
      <Value name="Wearing" value={WEARS[pet.accessory] ?? cap(pet.accessory)} />
      <Note>Every phone gets its own, and it never leaves this one.</Note>
      <Head>What its faces mean</Head>
      <ul className="st-faces">
        {FACES.map(([mood, name, when]) => (
          <li key={mood}>
            <Blip identity={pet} mood={mood} size={56} />
            <span>
              {name}
              <small>{when}</small>
            </span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
