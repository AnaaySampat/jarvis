/* The chat transcript's lifecycle: re-hydrating it from the active conversation on
 * launch, the one-time greeting, and the saved-conversations list (new, open, delete,
 * clear, reset). Clearing a chat also removes its saved tool activity. */

import { useCallback, useEffect, useRef, useState } from "react";
import { asked } from "../../brain/attachments";
import { uid } from "./shared";

export const NO_ROOM_WARNING =
  "Couldn't save this chat: the app's storage is full. Delete some saved chats and try again.";

export function useConversations({
  memoryRef,
  setMessages,
  restoreChat,
  removeChatActivity,
  hasKey,
  speak,
  pushWarning,
}) {
  const [conversations, setConversations] = useState([]);
  const [conversationHydrated, setConversationHydrated] = useState(false);

  const resetConversation = useCallback(() => {
    void (async () => {
      const turns = await memoryRef.current.recentChatTurns();
      await memoryRef.current.clearConversation();
      await removeChatActivity(turns);
    })();
    setMessages([]);
  }, [removeChatActivity, memoryRef, setMessages]);

  // Re-read the saved-conversations list (also after the Memory view forgets one).
  const refreshConversations = useCallback(async () => {
    const recents = await memoryRef.current.listRecents();
    setConversations(
      recents.map((r) => {
        const first = r.turns.find((t) => t.role === "user");
        return {
          id: r.id,
          title: asked(r.title).words,
          // The PC's shape (list_conversations), for the same drawer: epoch seconds.
          ts: Math.floor(r.savedAt / 1000),
          count: r.turns.length,
          preview: (first?.display ?? asked(first?.content ?? "").words).slice(0, 80),
          // The phone's Chats page: how it ended. An answer can be a whole page long.
          last: (
            r.turns.filter((t) => t.role === "assistant" && t.content).at(-1)?.content ?? ""
          ).slice(0, 400),
        };
      }),
    );
  }, [memoryRef]);
  const newConversation = useCallback(async () => {
    if (!(await memoryRef.current.archiveConversation())) {
      pushWarning(NO_ROOM_WARNING);
      return;
    }
    setMessages([]);
    void refreshConversations();
  }, [memoryRef, setMessages, refreshConversations, pushWarning]);

  const listConversations = useCallback(() => {
    void refreshConversations();
  }, [refreshConversations]);

  const openConversation = useCallback(
    async (id) => {
      const ok = await memoryRef.current.restoreRecent(id);
      if (ok) setMessages(restoreChat(memoryRef.current.readChatTurns()));
      // Still listed, so it wasn't a stale tap: the two chats couldn't be swapped.
      else if (await memoryRef.current.loadRecent(id)) pushWarning(NO_ROOM_WARNING);
      void refreshConversations();
    },
    [restoreChat, memoryRef, setMessages, refreshConversations, pushWarning],
  );

  const deleteConversation = useCallback(
    async (id) => {
      const turns = await memoryRef.current.loadRecent(id);
      await memoryRef.current.deleteRecent(id);
      await removeChatActivity(turns || []);
      void refreshConversations();
    },
    [removeChatActivity, memoryRef, refreshConversations],
  );

  const clearConversations = useCallback(async () => {
    const archives = await memoryRef.current.listRecents();
    await memoryRef.current.clearRecents();
    await removeChatActivity(archives.flatMap((r) => r.turns));
    setConversations([]);
  }, [removeChatActivity, memoryRef]);

  useEffect(() => {
    void refreshConversations();
    // Hydrate the visible transcript from the active (unarchived) conversation's
    // persisted turns. The turns themselves always survived a restart (they back
    // the model's own context) — only the on-screen chat log was starting empty
    // every launch because nothing re-populated `messages` from them.
    let active = true;
    void (async () => {
      try {
        const turns = await memoryRef.current.recentChatTurns();
        if (active && turns.length)
          setMessages((prev) => (prev.length ? prev : restoreChat(turns)));
      } finally {
        if (active) setConversationHydrated(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [restoreChat, refreshConversations, memoryRef, setMessages]);

  // ── Greeting ────────────────────────────────────────────────────────────────
  // JARVIS introduces himself once, as soon as a key is configured (desktop greets
  // from the backend; on the phone there's none, so the brain greets itself).
  const greetedRef = useRef(false);
  useEffect(() => {
    if (greetedRef.current || !hasKey || !conversationHydrated) return;
    greetedRef.current = true;
    const hour = new Date().getHours();
    const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    const text = `${part}, sir. JARVIS online and at your service. How can I help?`;
    setMessages((prev) =>
      prev.length ? prev : [{ role: "jarvis", text, actions: [], finalized: true, id: uid() }],
    );
    void speak(text);
  }, [hasKey, speak, conversationHydrated, setMessages]);

  return {
    conversations,
    refreshConversations,
    resetConversation,
    newConversation,
    openConversation,
    deleteConversation,
    listConversations,
    clearConversations,
  };
}
