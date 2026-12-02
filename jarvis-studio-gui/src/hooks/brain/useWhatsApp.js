/* ── WhatsApp on the phone (WhatsAppInbox.kt) ─────────────────────────────────
 * Commands from the contacts listed in Settings ▸ PC & WhatsApp, read off WhatsApp's
 * notifications. "When my PC is offline" leaves them to the PC while the link to it
 * is up (its own WhatsApp channel answers there). Each runs as a turn limited to
 * FROM_WHATSAPP_TOOLS, shown in the chat but not spoken, and the answer goes back
 * through the notification's reply button. */

import { useCallback, useEffect, useRef, useState } from "react";
import { pollWhatsapp, whatsappConfig, whatsappReply } from "../../brain/platform";
import { inTauri } from "../../brain/tools/httpClient";
import { WA_ASLEEP_REPLY, whatsappDecision } from "../../brain/whatsapp";
import { publicChatError } from "../useChatActivity";
import { WA_MODES } from "./storage";
import { PC_COMMAND_WAIT_MS } from "./shared";

// How often JS looks for commands.
const WA_POLL_MS = 1_500;

export function useWhatsApp({
  stored,
  pcState,
  busyRef,
  brainRef,
  phoneTaskStopRef,
  setStatus,
  beginChat,
  pushWarning,
}) {
  // Notification access (null until the native side says).
  const [waAccess, setWaAccess] = useState(null);
  const waMode = WA_MODES.has(stored.waMode) ? stored.waMode : "off";
  const waAllowed = typeof stored.waAllowed === "string" ? stored.waAllowed : "";
  useEffect(() => {
    if (!inTauri()) return;
    void whatsappConfig(waMode !== "off", waAllowed).then((r) => {
      if (r) setWaAccess(Boolean(r.access));
    });
  }, [waMode, waAllowed]);
  const pcStateRef = useRef(pcState);
  useEffect(() => {
    pcStateRef.current = pcState;
  }, [pcState]);
  const waModeRef = useRef(waMode);
  useEffect(() => {
    waModeRef.current = waMode;
  }, [waMode]);
  const runWhatsApp = useCallback(
    async (c) => {
      const decision = whatsappDecision(waModeRef.current, pcStateRef.current, c.at, Date.now());
      if (decision !== "run") {
        // "" leaves it for the PC's channel, which answers while the link is up.
        await whatsappReply(c.seq, decision === "stale" ? WA_ASLEEP_REPLY : "");
        return;
      }
      const until = Date.now() + PC_COMMAND_WAIT_MS;
      while (busyRef.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (busyRef.current || !brainRef.current) {
        await whatsappReply(
          c.seq,
          "I'm busy with something else right now — try again in a minute.",
        );
        return;
      }
      busyRef.current = true;
      setStatus("thinking");
      const chat = await beginChat(
        c.text,
        `💬 WhatsApp from ${c.sender}: ${c.text}`,
        undefined,
        true,
      );
      phoneTaskStopRef.current = false;
      let reply;
      try {
        const res = await brainRef.current.askFromWhatsApp(c.text, c.sender, chat.request);
        reply = res.reply;
      } catch (err) {
        reply = publicChatError(err);
      } finally {
        busyRef.current = false;
        setStatus("idle");
      }
      await chat.finish(reply);
      const sent = await whatsappReply(c.seq, reply);
      if (!sent.ok) pushWarning(`Couldn't answer ${c.sender} on WhatsApp: ${sent.summary}`);
    },
    [beginChat, pushWarning, busyRef, brainRef, setStatus, phoneTaskStopRef],
  );
  // Which commands are handled: the native queue restarts its seq with the process.
  const waCursorRef = useRef({ boot: 0, seq: 0 });
  useEffect(() => {
    if (waMode === "off" || !inTauri()) return undefined;
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const res = await pollWhatsapp(0);
        if (!res) return;
        setWaAccess(Boolean(res.access));
        if (res.boot !== waCursorRef.current.boot) waCursorRef.current = { boot: res.boot, seq: 0 };
        for (const c of res.commands || []) {
          if (c.seq <= waCursorRef.current.seq) continue;
          waCursorRef.current = { ...waCursorRef.current, seq: c.seq };
          await runWhatsApp(c);
        }
      } finally {
        running = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), WA_POLL_MS);
    return () => clearInterval(id);
  }, [waMode, runWhatsApp]);

  return { waAccess };
}
