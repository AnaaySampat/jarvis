/* ── Telegram on the phone (TelegramBot.kt) ────────────────────────────────────
 * Messages to the user's own JARVIS bot from the Telegram accounts allowed in
 * Settings ▸ Devices ▸ Telegram, collected natively by long-polling (a paused WebView
 * can't hold the connection). Each runs as a turn limited to FROM_TELEGRAM_TOOLS,
 * shown in the chat but not spoken, and the answer goes back to that chat. The bot
 * token never passes through here: it's saved to Keystore with the other keys
 * (configSecrets.ts) and TelegramBot reads it there. */

import { useCallback, useEffect, useRef, useState } from "react";
import { pollTelegram, telegramConfig, telegramReply } from "../../brain/platform";
import { inTauri } from "../../brain/tools/httpClient";
import { WA_ASLEEP_REPLY, whatsappDecision } from "../../brain/whatsapp";
import { publicChatError } from "../useChatActivity";
import { PC_COMMAND_WAIT_MS } from "./shared";

// How often JS looks for messages (the native side holds the connection).
const TG_POLL_MS = 1_500;
const OFF = { state: "", bot: "", strangers: [] };

export function useTelegram({
  stored,
  busyRef,
  brainRef,
  phoneTaskStopRef,
  setStatus,
  beginChat,
  pushWarning,
}) {
  const on = stored.telegramOn === true;
  const allowed = typeof stored.telegramAllowed === "string" ? stored.telegramAllowed : "";
  // Only to notice a new token: TelegramBot re-reads it from Keystore on configure.
  const token = typeof stored.telegramToken === "string" ? stored.telegramToken : "";
  const [telegram, setTelegram] = useState(OFF);
  const shownRef = useRef("");
  const show = useCallback((next) => {
    const sig = JSON.stringify(next);
    if (sig === shownRef.current) return;
    shownRef.current = sig;
    setTelegram(next);
  }, []);
  useEffect(() => {
    if (!inTauri()) return;
    void telegramConfig(on, allowed).then((r) => {
      if (r) show({ state: r.state ?? "", bot: r.bot ?? "", strangers: [] });
    });
  }, [on, allowed, token, show]);

  const runTelegram = useCallback(
    async (c) => {
      // Older than a WhatsApp command may be: it came in while JARVIS was asleep.
      if (whatsappDecision("always", "", c.at, Date.now()) === "stale") {
        await telegramReply(c.seq, WA_ASLEEP_REPLY);
        return;
      }
      const until = Date.now() + PC_COMMAND_WAIT_MS;
      while (busyRef.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (busyRef.current || !brainRef.current) {
        await telegramReply(
          c.seq,
          "I'm busy with something else right now — try again in a minute.",
        );
        return;
      }
      busyRef.current = true;
      setStatus("thinking");
      const chat = await beginChat(
        c.text,
        `✈️ Telegram from ${c.sender}: ${c.text}`,
        undefined,
        true,
      );
      phoneTaskStopRef.current = false;
      let reply;
      try {
        const res = await brainRef.current.askFromTelegram(c.text, c.sender, chat.request);
        reply = res.reply;
      } catch (err) {
        reply = publicChatError(err);
      } finally {
        busyRef.current = false;
        setStatus("idle");
      }
      await chat.finish(reply);
      const sent = await telegramReply(c.seq, reply);
      if (!sent.ok) pushWarning(`Couldn't answer ${c.sender} on Telegram: ${sent.summary}`);
    },
    [beginChat, pushWarning, busyRef, brainRef, setStatus, phoneTaskStopRef],
  );

  // Which commands are handled: the native queue restarts its seq with the process.
  const cursorRef = useRef({ boot: 0, seq: 0 });
  useEffect(() => {
    if (!on || !inTauri()) {
      show(OFF);
      return undefined;
    }
    // It comes from Keystore with the model keys, after the first render. What a restart left
    // waiting is there at once: taken before the keys, it would be spent on a missing-key error.
    if (!token) return undefined;
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const res = await pollTelegram(0);
        if (!res) return;
        show({ state: res.state ?? "", bot: res.bot ?? "", strangers: res.strangers ?? [] });
        if (res.boot !== cursorRef.current.boot) cursorRef.current = { boot: res.boot, seq: 0 };
        for (const c of res.commands || []) {
          if (c.seq <= cursorRef.current.seq) continue;
          cursorRef.current = { ...cursorRef.current, seq: c.seq };
          await runTelegram(c);
        }
      } finally {
        running = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), TG_POLL_MS);
    return () => clearInterval(id);
  }, [on, token, runTelegram, show]);

  return { telegram };
}
