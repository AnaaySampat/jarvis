/* The route indicator (hands-free with earbuds, brain/handsFree.ts): where JARVIS's voice
   goes now, beside the voice status, only while Settings ▸ Voice ▸ Hands-free with earbuds
   is on. Lit when the user can talk over JARVIS to cut it off. */
import { useSyncExternalStore } from "react";
import Icon from "./Icon";
import { handsFreeNow, onHandsFreeChange } from "../brain/handsFree";
import "./route-chip.css";

const ICON = {
  earbuds: "headphones",
  wired: "headphones",
  car: "car",
  phone: "phone",
  speaker: "volume",
  other: "volume",
};

/** What the chip says in full (its label and tooltip). */
function routeTitle(hf) {
  const where = hf.route.label;
  if (hf.driving) return `${where}. Driving: replies stay short and spoken.`;
  if (hf.bargeIn) return `Replies in ${where}. Talk over JARVIS to cut it off.`;
  return `Replies on ${where}. Cutting in needs earbuds or a headset.`;
}

export default function RouteChip() {
  const hf = useSyncExternalStore(onHandsFreeChange, handsFreeNow);
  if (!hf || !hf.route.label) return null;
  const { kind, label } = hf.route;
  const title = routeTitle(hf);
  return (
    <span
      className={`route-chip route-chip--${kind}${hf.bargeIn || hf.driving ? " is-live" : ""}`}
      role="status"
      aria-label={title}
      title={title}
    >
      <Icon name={ICON[kind] ?? "volume"} size={13} />
      <span className="route-chip__text">{hf.driving ? "Driving" : label}</span>
    </span>
  );
}
