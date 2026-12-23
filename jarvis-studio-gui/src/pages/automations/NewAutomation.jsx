/* NewAutomation.jsx — "What starts it?": the way into every kind of automation. The ones JARVIS
   sets up from a sentence (reminders, daily checks) put the start of that sentence in the
   home's bar, for the user to finish and send. */
import { useState } from "react";
import { Acts, Row } from "../../components/page";
import Sheet from "../../components/Sheet";

export default function NewAutomation({ onRecord, onRoutine, onSay, onClose }) {
  const [happens, setHappens] = useState(false);
  const cancel = (
    <Acts>
      <button type="button" className="pg-second" onClick={onClose}>
        Cancel
      </button>
    </Acts>
  );
  if (happens) {
    return (
      <Sheet open low title="What happens?" onClose={onClose}>
        <Row
          title="You get home, and I do something"
          sub="A notification you tap to start it"
          onClick={() => onRoutine("home")}
        />
        <Row
          title="You get home, and I remind you"
          onClick={() => onSay("Next time I get home, remind me to ")}
        />
        <Row
          title="Someone messages you"
          sub="I remind you of something then"
          onClick={() => onSay("When Mum messages, remind me to ")}
        />
        <Row
          title="You mention a word to me"
          sub="I remind you of something then"
          onClick={() => onSay("When I mention the car, remind me ")}
        />
        {cancel}
      </Sheet>
    );
  }
  return (
    <Sheet open low title="What starts it?" onClose={onClose}>
      <Row title="Something you say" sub="Show me once and I’ll copy it" onClick={onRecord} />
      <Row
        title="Several things at once"
        sub="Write them down, then say “Run bedtime”"
        onClick={() => onRoutine("ask")}
      />
      <Row title="A time" sub="Every day, or the days you pick" onClick={() => onRoutine("time")} />
      <Row
        title="One moment"
        sub="I remind you once, on a day you say"
        onClick={() => onSay("Remind me on Friday at 5 pm to ")}
      />
      <Row
        title="Something that happens"
        sub="You get home, or mention a word"
        onClick={() => setHappens(true)}
      />
      <Row
        title="Nothing. Keep checking for me"
        sub="Once a day, until a date"
        onClick={() =>
          onSay(
            "Every evening, read the coaching group's WhatsApp messages and tell me if the timetable changed",
          )
        }
      />
      {cancel}
    </Sheet>
  );
}
