/* Memory.jsx — what the user told JARVIS, and what it learned by itself. */
import { MemoryOverlay } from "../hud/HudPanels";

export default function Memory({
  open,
  onClose,
  nav,
  memory,
  chat,
  pcPaired,
  onRemember,
  onForget,
  onMemoryChanged,
}) {
  return (
    <MemoryOverlay
      open={open}
      onClose={onClose}
      memory={memory}
      currentCount={chat.messages.length}
      pcPaired={pcPaired}
      onRemember={onRemember}
      onForget={onForget}
      onMemoryChanged={onMemoryChanged}
      onOpenChat={nav.conversation}
      onOpenConversation={(id) => {
        chat.onOpenConversation(id);
        nav.conversation();
      }}
    />
  );
}
