/* ── WhatsApp on the phone (WhatsAppInbox.kt) ─────────────────────────────────
 * Commands from the contacts listed in Settings ▸ PC & WhatsApp, read off WhatsApp's
 * notifications. "When my PC is offline" leaves them to the PC while the link to it
 * is up (its own WhatsApp channel answers there), and takes none while that isn't known
 * (PcWatch). Each runs as a turn limited to FROM_WHATSAPP_TOOLS, shown in the chat but
 * not spoken, and the answer goes back through the notification's reply button. */

import { useCallback, useEffect, useRef, useState } from "react";
import { pollWhatsapp, whatsappConfig, whatsappReply } from "../../brain/platform";
import { inTauri } from "../../brain/tools/httpClient";
import { PcWatch, WA_ASLEEP_REPLY, WA_UNSURE_REPLY, whatsappDecision } from "../../brain/whatsapp";
import { publicChatError } from "../useChatActivity";
import { PC_UP_KEY, WA_MODES, kv } from "./storage";
import { PC_COMMAND_WAIT_MS } from "./shared";

// How often JS looks for commands.
const WA_POLL_MS = 1_500;
// A poll past every command: it only says JS is awake, so none is noticed or answered
// natively meanwhile. The highest seq there is (a Kotlin Int).
const TAKE_NONE = 0x7fffffff;

export function useWhatsApp({
  stored,
  secretsReady,
  pcPaired,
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
  const pcStateRef = useRef("none");
  useEffect(() => {
    pcStateRef.current = pcPaired ? pcState : "none";
  }, [pcPaired, pcState]);
  const [pcWatch] = useState(() => new PcWatch(kv.get(PC_UP_KEY) === "1"));
  // Whether the PC answers, as far as this phone knows (the phone goes by it while JS is
  // paused, useBackgroundTurns): what it last was until the link has had its time.
  const [pcUp, setPcUp] = useState(pcWatch.up);
  useEffect(() => kv.set(PC_UP_KEY, pcUp ? "1" : "0"), [pcUp]);
  const waModeRef = useRef(waMode);
  useEffect(() => {
    waModeRef.current = waMode;
  }, [waMode]);
  const runWhatsApp = useCallback(
    async (c, who) => {
      const decision = whatsappDecision(
        waModeRef.current,
        // The PC's when it was taken, whatever the link has done since.
        who === "pc" ? "online" : pcStateRef.current,
        c.at,
        Date.now(),
        pcWatch.upUntil,
      );
      if (decision !== "run") {
        // "" leaves it for the PC's channel, which answers while the link is up.
        const said = { leave: "", stale: WA_ASLEEP_REPLY, unsure: WA_UNSURE_REPLY };
        await whatsappReply(c.seq, said[decision]);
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
    [beginChat, pushWarning, busyRef, brainRef, setStatus, phoneTaskStopRef, pcWatch],
  );
  // Which commands are handled: the native queue restarts its seq with the process.
  const waCursorRef = useRef({ boot: 0, seq: 0 });
  useEffect(() => {
    // A command is given out once (WhatsAppQueue.kt), and a restart brings back only one
    // that wasn't. So none is taken before it can be answered: not before the keys are
    // read, when it would be spent on a missing-key error, not while it may be the PC's,
    // and not while a turn is running, until that has gone on so long that its sender
    // should hear of it.
    if (waMode === "off" || !secretsReady || !inTauri()) return undefined;
    let running = false;
    let busySince = 0;
    const tick = async () => {
      if (!busyRef.current) busySince = 0;
      else busySince ||= Date.now();
      const who = waMode === "pc_off" ? pcWatch.look(pcStateRef.current, Date.now()) : "phone";
      setPcUp(pcWatch.up);
      if (running || !brainRef.current) return;
      running = true;
      try {
        const busy = busySince > 0 && Date.now() - busySince < PC_COMMAND_WAIT_MS;
        const res = await pollWhatsapp(busy || who === "wait" ? TAKE_NONE : 0);
        if (!res) return;
        setWaAccess(Boolean(res.access));
        if (res.boot !== waCursorRef.current.boot) waCursorRef.current = { boot: res.boot, seq: 0 };
        for (const c of res.commands || []) {
          if (c.seq <= waCursorRef.current.seq) continue;
          waCursorRef.current = { ...waCursorRef.current, seq: c.seq };
          await runWhatsApp(c, who);
        }
      } finally {
        running = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), WA_POLL_MS);
    return () => clearInterval(id);
  }, [waMode, secretsReady, runWhatsApp, busyRef, brainRef, pcWatch]);

  return { waAccess, pcUp };
}
