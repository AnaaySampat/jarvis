/* "What did I miss" (EventLog.kt, MASTERPLAN F3): the switch for the native log of
 * notifications. Off until turned on; turning it off forgets what it kept. */

import { useEffect, useState } from "react";
import { eventLogConfig, requestNotificationAccess } from "../brain/platform";
import { Group, More, Toggle, Warn } from "./Sheet";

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
  const set = async (on) => {
    setBusy(true);
    const next = await eventLogConfig(on ? "on" : "off");
    if (next) setState(next);
    setBusy(false);
  };
  return (
    <Group title="What did I miss">
      <Toggle
        label="Keep a week of notifications"
        hint={
          state.enabled
            ? `On. ${state.count ?? 0} kept on this phone; each is deleted after 7 days. Turning this off deletes them all.`
            : "Off. When on, JARVIS keeps the notifications you get (app, chat, sender, text) for 7 days, on this phone only, so you can ask “what did I miss?”."
        }
        checked={state.enabled}
        onChange={(on) => {
          if (!busy) void set(on);
        }}
      />
      {state.enabled && state.access === false && (
        <div className="sp-field">
          <Warn>JARVIS needs notification access to see new notifications.</Warn>
          <button type="button" className="sp-btn" onClick={() => void requestNotificationAccess()}>
            Turn on notification access
          </button>
        </div>
      )}
      <div className="sp-field">
        <More label="What is kept, and what isn't">
          Messages are kept one by one with the app and the chat they came in, so a “Mum” in another
          app is not your Mum. Ongoing notifications (music, downloads) and JARVIS&apos;s own are
          skipped; codes in messages are hidden before JARVIS reads them. Nothing leaves the phone
          until you ask, and then only what you asked about goes to the chat model, marked as other
          people&apos;s words. Nothing in a message can make JARVIS send, call or change anything.
        </More>
      </div>
    </Group>
  );
}
