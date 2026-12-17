/* "What did I miss" (EventLog.kt, MASTERPLAN F3): the switches for the native event log,
 * one per source. Each is off until turned on; turning one off forgets what it kept. */

import { useEffect, useState } from "react";
import {
  eventLogConfig,
  homeNetwork,
  requestCalendarPermission,
  requestNotificationAccess,
} from "../brain/platform";
import { Group, More, Toggle, Warn } from "./Sheet";

/** Each source: its label, and what it keeps (shown while off) — on, the hint says how
 *  many entries it holds. */
const SOURCES = [
  {
    key: "notifications",
    label: "Keep a week of notifications",
    off: "When on, JARVIS keeps the notifications you get (app, chat, sender, text) for 7 days, on this phone only, so you can ask “what did I miss?”.",
  },
  {
    key: "calls",
    label: "Keep calls",
    off: "When on, calls and missed calls your phone app shows (who, when) are kept too. Read from its notifications: no call-log permission.",
  },
  {
    key: "calendar",
    label: "Include calendar events",
    off: "When on, events on your phone's calendar that started in the time you ask about are included (title, place).",
  },
  {
    key: "arrivals",
    label: "Keep when I get home",
    off: "When on, getting home (your home Wi-Fi after being away) is kept.",
  },
  {
    key: "screen",
    label: "Keep what “this” reads",
    off: "When on, the words JARVIS reads off a screen when you ask about “this” are kept (password fields are never read).",
  },
];

export default function EventLogSettings() {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void eventLogConfig("get").then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);
  if (!state) return null;
  const switches = state.switches ?? {
    notifications: { on: state.enabled, count: state.count ?? 0 },
  };
  const set = async (source, on) => {
    setBusy(true);
    const next = await eventLogConfig(on ? "on" : "off", source);
    if (next) setState(next);
    setBusy(false);
  };
  const shown = SOURCES.filter((s) => switches[s.key]);
  const needsAccess = switches.notifications?.on || switches.calls?.on;
  return (
    <Group title="What did I miss">
      {shown.map((s) => {
        const sw = switches[s.key];
        return (
          <Toggle
            key={s.key}
            label={s.label}
            hint={
              sw.on
                ? `On. ${sw.count ?? 0} kept on this phone; each is deleted after 7 days. Turning this off deletes them.`
                : `Off. ${s.off}`
            }
            checked={sw.on}
            onChange={(on) => {
              if (!busy) void set(s.key, on);
            }}
          />
        );
      })}
      {needsAccess && state.access === false && (
        <div className="sp-field">
          <Warn>JARVIS needs notification access to see new notifications and calls.</Warn>
          <button type="button" className="sp-btn" onClick={() => void requestNotificationAccess()}>
            Turn on notification access
          </button>
        </div>
      )}
      {switches.calendar?.on && state.calendarAccess === false && (
        <div className="sp-field">
          <Warn>JARVIS needs calendar access to include calendar events.</Warn>
          <button type="button" className="sp-btn" onClick={() => void requestCalendarPermission()}>
            Allow calendar access
          </button>
        </div>
      )}
      {switches.arrivals?.on && state.homes === 0 && (
        <div className="sp-field">
          <Warn>JARVIS doesn&apos;t know your home Wi-Fi yet. At home, mark it:</Warn>
          <button
            type="button"
            className="sp-btn"
            onClick={async () => {
              await homeNetwork("mark");
              const next = await eventLogConfig("get");
              if (next) setState(next);
            }}
          >
            This Wi-Fi is home
          </button>
        </div>
      )}
      <div className="sp-field">
        <More label="What is kept, and what isn't">
          Messages are kept one by one with the app and the chat they came in, so a “Mum” in another
          app is not your Mum. Ongoing notifications (music, downloads) and JARVIS&apos;s own are
          skipped; codes in messages are hidden before JARVIS reads them. Say “forget what Rahul
          sent” or “forget the last hour” and those entries are deleted for good, even if the app
          shows them again. Nothing leaves the phone until you ask, and then only what you asked
          about goes to the chat model, marked as other people&apos;s words. Nothing in a message
          can make JARVIS send, call or change anything.
        </More>
      </div>
    </Group>
  );
}
