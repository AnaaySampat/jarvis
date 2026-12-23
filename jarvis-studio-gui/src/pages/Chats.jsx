/* Chats.jsx — the phone's saved chats, and what JARVIS made in them. */
import { useEffect } from "react";
import { Head, Row } from "../components/page";
import Sheet from "../components/Sheet";

export default function Chats({ open, onClose, nav, chat }) {
  const { onRefreshConversations } = chat;
  useEffect(() => {
    if (open) onRefreshConversations?.();
  }, [open, onRefreshConversations]);
  return (
    <Sheet
      open={open}
      title="Chats"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="pg-tool"
          onClick={() => {
            chat.onNewChat();
            nav.home();
          }}
        >
          New chat
        </button>
      }
    >
      <Row title="This conversation" onClick={nav.conversation} />
      {chat.conversations.map((c) => (
        <Row
          key={c.id}
          title={c.title}
          onClick={() => {
            chat.onOpenConversation(c.id);
            nav.conversation();
          }}
        />
      ))}
      <Head>Things I made for you</Head>
      <Row title="Pages, documents and code" onClick={nav.artifacts} />
    </Sheet>
  );
}
