/* ThingsToSay.jsx — examples of what to ask. One goes into the home's bar, ready to send. */
import { CapabilitiesOverlay } from "../hud/HudPanels";

export default function ThingsToSay({ open, onClose, nav }) {
  return <CapabilitiesOverlay open={open} onClose={onClose} onTry={nav.say} />;
}
