/* The chat transcript's lifecycle: re-hydrating it from the active conversation on
 * launch, the one-time greeting, and the saved-conversations list (new, open, delete,
 * clear, reset). Clearing a chat also removes its saved tool activity. */

import { useCallback, useEffect, useRef, useState } from "react";
import { loadIdentity } from "../../brain/mobile/identity";
import { resolvedLanguage } from "../../brain/mobile/language";
import { uid } from "./shared";

export function useConversations({
  memoryRef,
  setMessages,
  restoreChat,
  removeChatActivity,
  hasKey,
  speak,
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
          title: r.title,
          saved_at: r.savedAt,
          preview: (first?.display ?? first?.content ?? "").slice(0, 80),
        };
      }),
    );
  }, [memoryRef]);
  const newConversation = useCallback(async () => {
    await memoryRef.current.archiveConversation();
    setMessages([]);
    void refreshConversations();
  }, [memoryRef, setMessages, refreshConversations]);

  const listConversations = useCallback(() => {
    void refreshConversations();
  }, [refreshConversations]);

  const openConversation = useCallback(
    async (id) => {
      const ok = await memoryRef.current.restoreRecent(id);
      if (!ok) return;
      const turns = memoryRef.current.readChatTurns();
      setMessages(restoreChat(turns));
    },
    [restoreChat, memoryRef, setMessages],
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
    const italian = resolvedLanguage() === "it";
    const { assistantName, addressAs } = loadIdentity();
    const addressee = italian && addressAs === "sir" ? "signore" : addressAs;
    const part = italian
      ? hour < 12
        ? "Buongiorno"
        : hour < 18
          ? "Buon pomeriggio"
          : "Buonasera"
      : hour < 12
        ? "Good morning"
        : hour < 18
          ? "Good afternoon"
          : "Good evening";
    const text = italian
      ? `${part}, ${addressee}. ${assistantName} è online e al tuo servizio. Come posso aiutarti?`
      : `${part}, ${addressee}. ${assistantName} online and at your service. How can I help?`;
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
