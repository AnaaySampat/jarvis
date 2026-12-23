import Sheet from "./Sheet";
import { Row } from "./page";

const PLACES = [
  ["Talk or type", "Tap the orb, say “Hey Jarvis”, or write in the bar"],
  ["Today", "What I’m doing, what waits for you, what’s planned"],
  ["Chats", "Earlier conversations, and what I made in them"],
  ["Memory", "What you told me, and what I learned by myself"],
  ["Automations", "What I do when you say it, or by myself at a time"],
  ["Devices", "This phone, your PC and your TV"],
];

/** The introduction, replayed from Settings. */
export default function QuickStart({ onFinish }) {
  return (
    <Sheet
      open
      title="Around JARVIS"
      onClose={onFinish}
      action={{ label: "Got it", onClick: onFinish }}
    >
      {PLACES.map(([name, what]) => (
        <Row key={name} title={name} sub={what} />
      ))}
    </Sheet>
  );
}
