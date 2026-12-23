/* Skills.jsx — the phone's skills and quick tools, a page over Automations. */
import { SkillsOverlay } from "../hud/HudPanels";

export default function Skills({ open, onClose, nav, runAction }) {
  return (
    <SkillsOverlay
      open={open}
      onClose={onClose}
      onOpenHandsFree={nav.handsFree}
      runAction={runAction}
    />
  );
}
