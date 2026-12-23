/* ItemSheet.jsx — one planned thing: change it, or take it off after being asked once more.
   A reminder is only taken off: its alarm rings at the time it was set for, whatever the
   list says. */
import { useState } from "react";
import { Acts, Note, Row } from "../../components/page";
import Sheet from "../../components/Sheet";
import { Sure } from "../settings/parts";
import { ItemForm } from "./AddSheet";

/** What goes with it, so nobody is surprised by what stays. */
function goes({ id, item, rings }) {
  if (id) return "I won’t remind you, and it comes off your day.";
  return [
    "It comes off your day.",
    item?.calendarEventId && "It comes out of your phone’s calendar too.",
    rings && "If its alarm is in your Clock app, that still rings: turn it off there.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** `row` as homeFeed.js dayEvents makes it: `item` and `day` for the agenda, `id` for a reminder. */
export default function ItemSheet({ row, onClose, run }) {
  const [step, setStep] = useState("ask"); // "ask" | "change" | "remove"
  if (!row) return null;
  const { id, item, day, rings, label } = row;
  const remove = () =>
    run(
      id
        ? { type: "reminder", do: "cancel", id }
        : { type: "schedule", do: "remove", day, match: item.task },
    );
  if (step === "change")
    return (
      <Sheet open low title="Change it" onClose={onClose} onBack={() => setStep("ask")}>
        <ItemForm
          item={item}
          done="Save"
          onCancel={onClose}
          onDone={({ task, time }) => {
            onClose();
            void run({
              type: "schedule",
              do: "edit",
              day,
              match: item.task,
              new_task: task,
              new_time: time || item.time,
            });
          }}
        />
      </Sheet>
    );
  if (step === "remove")
    return (
      <Sure
        open
        title={`Remove “${label}”?`}
        go="Remove it"
        onGo={() => void remove()}
        onClose={onClose}
      >
        {goes(row)}
      </Sure>
    );
  const still = id || rings;
  return (
    <Sheet open low title={label} onClose={onClose}>
      {still && <Note>To move a reminder, remove it and ask me for a new one.</Note>}
      <div className="pg-opts">
        {!still && <Row title="Change it" onClick={() => setStep("change")} />}
        <Row title="Remove it" stop onClick={() => setStep("remove")} />
      </div>
      <Acts>
        <button type="button" className="pg-second" onClick={onClose}>
          Leave it
        </button>
      </Acts>
    </Sheet>
  );
}
