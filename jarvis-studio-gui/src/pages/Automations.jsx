/* Automations.jsx — everything JARVIS does without being asked each time, by what starts it. */
import { Row } from "../components/page";
import Sheet from "../components/Sheet";
import LaterRemindersWidget from "../hud/LaterRemindersWidget";
import MissionsWidget from "../hud/MissionsWidget";
import { RoutinesWidget, StandingRemindersWidget } from "../hud/widgets";

export default function Automations({ open, onClose, nav, status, runAction, onSend }) {
  return (
    <Sheet open={open} title="Automations" onClose={onClose}>
      <div className="ph-routines">
        <RoutinesWidget status={status} runAction={runAction} onSend={onSend} />
        <StandingRemindersWidget runAction={runAction} />
        <LaterRemindersWidget runAction={runAction} />
        <MissionsWidget runAction={runAction} />
      </div>
      <Row title="Skills" onClick={nav.skills} />
    </Sheet>
  );
}
