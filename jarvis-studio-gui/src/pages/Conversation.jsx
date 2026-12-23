/* Conversation.jsx — one chat, whole: the phone's page over Chats. */
import { ChatOverlay } from "../hud/HudPanels";

export default function Conversation({ open, onClose, nav, chat }) {
  return (
    <ChatOverlay
      open={open}
      onClose={onClose}
      onOpenTasks={nav.today}
      onSetupProvider={() => nav.settings("keys")}
      {...chat}
    />
  );
}
