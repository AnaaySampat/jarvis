// AlarmClashSetting.jsx — Settings ▸ Calendar: the alarm clash warning's switch
// (AlarmClash.kt). Each evening the phone compares tomorrow's first calendar event with
// tomorrow's first alarm and, when the event starts first, offers an earlier alarm. On by
// default, as it shipped. The switch is the phone's own, so it takes effect at once (no
// Save) and shows what the phone answered; null off the phone, where it isn't drawn.
import { useEffect, useState } from "react";
import { alarmClashConfig } from "../brain/platform";
import { Toggle } from "./Sheet";

export default function AlarmClashSetting({ read = alarmClashConfig }) {
  // undefined = loading, null = unreadable or off the phone
  const [on, setOn] = useState(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void read("get")
      .then((r) => live && setOn(typeof r?.enabled === "boolean" ? r.enabled : null))
      .catch(() => live && setOn(null));
    return () => {
      live = false;
    };
  }, [read]);
  if (on === undefined) return null;
  if (on === null)
    return (
      <p className="sp-desc" role="status">
        Couldn&apos;t read the alarm clash warning&apos;s switch from the phone.
      </p>
    );
  const set = async (next) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await read(next ? "on" : "off");
      if (typeof r?.enabled === "boolean") setOn(r.enabled);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Toggle
      label="Warn me when my first alarm is too late"
      checked={on}
      onChange={(next) => void set(next)}
      hint={
        on
          ? "On. Each evening JARVIS checks tomorrow's calendar against your first alarm, and if something starts first it offers to add an earlier alarm. It needs calendar permission. Your existing alarm is never changed."
          : "Off. JARVIS won't compare tomorrow's calendar with your alarms."
      }
    />
  );
}
