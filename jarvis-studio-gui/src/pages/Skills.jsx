/* Skills.jsx — "Guides I follow", opened from Automations. The page is Settings' own; the quick
   tools that used to be here are on Things to say. */
import GuidesPage from "./settings/Guides";

export default function Skills({ open, onClose }) {
  // Mounted only while open, so one imported in Settings shows up here.
  return open ? <GuidesPage open onClose={onClose} /> : null;
}
