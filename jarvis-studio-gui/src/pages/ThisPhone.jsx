/* ThisPhone.jsx — the phone's own switches, a page over Devices. */
import { PowerOverlay } from "../hud/HudPanels";

export default function ThisPhone({ open, onClose, runAction, d, appControlOn, onOpenAppControl }) {
  return (
    <PowerOverlay
      open={open}
      onClose={onClose}
      runAction={runAction}
      d={d}
      appControlOn={appControlOn}
      onOpenAppControl={onOpenAppControl}
    />
  );
}
