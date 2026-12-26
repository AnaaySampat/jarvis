import { useCallback, useEffect, useRef } from "react";
import { asked } from "../brain/attachments";
import { onDecisionsSettled } from "../brain/decisions";
import { ChatActivityStore } from "../brain/chatActivityStore";
import { resultId } from "../brain/results";
import { receiptOf } from "../brain/artifacts";
import { screenshotArtifacts } from "../brain/remote/pc";
import { finishChatToolReply, settleParkedRows, updateChatToolActivity } from "./chatToolActivity";
import { chatFailure } from "../brain/chatFailure";
/** What the chat shows for a request that threw (brain/chatFailure.ts): a StoppedError's
 *  or the route ladder's own sentence, else a plain description, since other errors
 *  aren't written for the user. `acted`: a step of the request started, so it isn't
 *  offered again; when unknown, true. */
export function publicChatError(error, acted = true) {
  return chatFailure(error, { online: isOnline(), acted }).text;
}
/** navigator.onLine, true where there is none. */
export const isOnline = () => globalThis.navigator?.onLine !== false;

const CARD_TOOLS = new Set(["make_artifact", "edit_artifact"]);

/** A restored answer's artifact cards, from the calls saved with it (ChatMessage.trace).
 *  Other cards (images) aren't kept, but an artifact still is (brain/artifacts.ts). */
function artifactCards(trace) {
  const cards = [];
  for (const t of trace ?? []) {
    const made = CARD_TOOLS.has(t.name) && t.ok ? receiptOf(t.summary) : undefined;
    if (made && !cards.some((c) => c.id === made.id))
      cards.push({ type: "artifact", ...made, kind: t.args?.kind });
  }
  return cards;
}

/** What the chat shows of a turn. What went with the user's own words stands beside them;
 *  someone else's words can't claim anything did. */
function shown({ role, display, content, external }) {
  if (display || role !== "user" || external) return { text: display || content };
  const { words, note } = asked(content);
  return { text: words, ...(note ? { note } : {}) };
}

/** Per-request observers own their reply; no ambient "current tool" or result buffer. */
export function useChatActivity(memoryRef, setMessages, pushWarning) {
  const storeRef = useRef(null);
  if (storeRef.current == null) storeRef.current = new ChatActivityStore();
  const warnedRef = useRef(false);
  const warn = useCallback(() => {
    if (!warnedRef.current) {
      warnedRef.current = true;
      pushWarning(
        "Tool activity could not be saved. Current results remain visible; saved chat history may be incomplete.",
      );
    }
  }, [pushWarning]);
  // A send parked on its notification and answered there later: its row says what the
  // decision did, not "Not run" (decisions.ts hands them over when JARVIS is looked at).
  useEffect(
    () =>
      onDecisionsSettled((done) =>
        setMessages((prev) => {
          const { messages, changed } = settleParkedRows(prev, done);
          for (const m of changed)
            if (!storeRef.current.save(m.id, m.toolActivity || [], true)) warn();
          return messages;
        }),
      ),
    [setMessages, warn],
  );
  /** `external`: someone else's words (WhatsApp, Telegram, the PC). `routine`: the name
   *  of the routine this turn runs, so its steps are never read as the user's words. */
  const begin = useCallback(
    async (text, display, photo, external, routine) => {
      const userId = resultId(),
        replyId = resultId();
      let message = {
        id: replyId,
        role: "jarvis",
        text: "",
        streaming: true,
        finalized: false,
        toolActivity: [],
      };
      let finished = false;
      const cards = [];
      storeRef.current.begin(replyId);
      if (!storeRef.current.save(replyId, [], false)) warn();
      setMessages((prev) => [
        ...prev,
        {
          role: "user",
          id: userId,
          ...shown({ role: "user", display, content: text, external }),
          ...(photo ? { image: photo } : {}),
        },
        message,
      ]);
      try {
        const memory = memoryRef.current;
        const mark = external ? { external: true } : {};
        const user = {
          ...mark,
          ...(routine ? { routine } : {}),
          role: "user",
          content: photo ? `${text} [photo attached]` : text,
          display,
          uiId: userId,
        };
        const reply = { ...mark, role: "assistant", content: "", uiId: replyId, uiPending: true };
        if (memory.beginChatTurn) {
          if (!(await memory.beginChatTurn(user, reply))) warn();
        } else {
          await memory.appendTurn(user);
          await memory.appendTurn(reply);
        }
      } catch {
        warn();
      }
      const request = {
        userId,
        replyId,
        onToolActivity: (event) => {
          message = updateChatToolActivity([message], replyId, event)[0];
          if (!storeRef.current.save(replyId, message.toolActivity || [], finished)) warn();
          setMessages((prev) => updateChatToolActivity(prev, replyId, event));
        },
        // A phrasing to remember (ResponseRenderer LearnChip), at most one per reply.
        onPhrasing: (p) => {
          if (!cards.some((c) => c.type === "learn")) cards.push({ type: "learn", ...p });
        },
        onDispatched: (spec, result) => {
          const made = result?.ok && result.data?.artifact;
          // One card per artifact, however many changes the editor made to it.
          if (
            ["artifact", "edit_artifact"].includes(spec.type) &&
            made &&
            !cards.some((c) => c.id === made.id)
          )
            cards.push({ type: "artifact", ...made });
          const image = result?.data?.imageUrl;
          if (image && ["generate_image", "qr_code"].includes(spec.type))
            cards.push({
              type: spec.type === "qr_code" ? "qr" : "generate_image",
              message: result.summary || "",
              ok: result.ok !== false,
              image,
            });
          if (
            ["pc_task", "pc_screenshot"].includes(spec.type) &&
            result?.ok &&
            result.data?.proof?.passed === true
          ) {
            const ids = result.data.proof.evidence_ids;
            if (Array.isArray(ids))
              for (const image of screenshotArtifacts(result.data.artifacts)) {
                if (ids.includes(image.id))
                  cards.push({
                    type: "screenshot",
                    message: "Screenshot from your PC.",
                    ok: true,
                    image: image.image,
                  });
              }
          }
        },
      };
      // `fix`: the one button a failed request's reply carries (ResponseRenderer FixButton).
      const finish = async (text, fix) => {
        finished = true;
        const actions = fix ? [...cards, { type: "fix", ...fix }] : cards;
        const reply = { id: replyId, role: "jarvis", text, actions, finalized: true };
        message = finishChatToolReply([message], reply)[0];
        if (!storeRef.current.save(replyId, message.toolActivity || [], true)) warn();
        setMessages((prev) =>
          prev.some((m) => m.id === replyId) ? finishChatToolReply(prev, reply) : prev,
        );
        try {
          if (storeRef.current.isRemoved(replyId)) return;
          if (
            memoryRef.current.updateChatTurn &&
            !(await memoryRef.current.updateChatTurn({
              role: "assistant",
              content: text,
              uiId: replyId,
            }))
          )
            warn();
        } catch {
          warn();
        }
      };
      // A step of this request started (a tool activity row): trying it again could
      // repeat it.
      const acted = () => (message.toolActivity?.length ?? 0) > 0;
      return { request, finish, acted };
    },
    [memoryRef, setMessages, warn],
  );
  const restore = useCallback(
    (turns) =>
      turns.map((turn) => {
        const id = turn.uiId || resultId();
        const rows = turn.uiId ? storeRef.current.read(turn.uiId) : undefined;
        return {
          id,
          role: turn.role === "user" ? "user" : "jarvis",
          ...(turn.uiPending
            ? { text: "Interrupted task. Review its saved activity before continuing." }
            : shown(turn)),
          finalized: true,
          actions: artifactCards(turn.trace),
          ...(rows ? { toolActivity: rows } : {}),
          ...(turn.role === "assistant" && turn.uiId && !rows ? { activityUnavailable: true } : {}),
        };
      }),
    [],
  );
  const remove = useCallback(
    async (turns) => {
      const memory = memoryRef.current;
      const current = await (memory.recentChatTurns?.() ?? memory.recentTurns());
      const archives = await memory.listRecents();
      const kept = new Set([...current, ...archives.flatMap((r) => r.turns)].map((t) => t.uiId));
      if (
        !storeRef.current.remove(turns.map((turn) => turn.uiId).filter((id) => id && !kept.has(id)))
      )
        warn();
    },
    [memoryRef, warn],
  );
  return { begin, restore, remove };
}
