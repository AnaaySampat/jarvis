/* Access.jsx — what JARVIS may use on this phone. Switches that are Android's own open Android's
   screen; the others are saved as they're changed. */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Acts, Choice, Note, Row, Switch, Value } from "../../components/page";
import Sheet from "../../components/Sheet";
import AppControlGuide from "../../components/AppControlGuide";
import {
  alarmClashConfig,
  getGrantedFolder,
  pickGrantedFolder,
  requestCalendarPermission,
} from "../../brain/platform";
import { AskLine, Needs, Why } from "./parts";
import { useSave } from "./saving";

/** The evening's look at tomorrow's calendar and first alarm (AlarmClash.kt). The switch is
 *  the phone's own, so it shows what the phone answered. */
function AlarmClash() {
  const [on, setOn] = useState(undefined); // undefined: not answered yet; null: couldn't be read
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void alarmClashConfig("get")
      .then((r) => live && setOn(typeof r?.enabled === "boolean" ? r.enabled : null))
      .catch(() => live && setOn(null));
    return () => {
      live = false;
    };
  }, []);
  const set = async (next) => {
    setBusy(true);
    const r = await alarmClashConfig(next ? "on" : "off").catch(() => null);
    if (typeof r?.enabled === "boolean") setOn(r.enabled);
    setBusy(false);
  };
  if (on === undefined) return null;
  if (on === null)
    return (
      <Needs>Your phone didn’t tell me whether the alarm warning is on. Open this again.</Needs>
    );
  return (
    <Switch
      title="Warn me if my alarm is too late"
      sub="Each evening, for the first thing in tomorrow’s calendar. I offer an earlier alarm and never change yours."
      on={on}
      disabled={busy}
      onChange={(next) => void set(next)}
    />
  );
}

/** Where you are: found by the phone, or a place the user set. */
function Place({ sysInfo, onSetLocation, openNow }) {
  const [asking, setAsking] = useState(openNow ? "pick" : "");
  const pin = sysInfo.manual_location?.label || "";
  const close = () => setAsking("");
  return (
    <>
      <Value
        name="Where you are"
        value={pin ? pin.split(",")[0] : "Wherever the phone is"}
        onClick={() => setAsking("pick")}
      />
      <Sheet open={asking === "pick"} low title="Where are you?" onClose={close}>
        <Note>For the weather, and for places near you.</Note>
        <Choice
          label="Where are you?"
          value={pin ? "pin" : "auto"}
          options={[
            {
              value: "auto",
              title: "Wherever the phone is",
              sub: "From its location, or roughly from the internet when that’s off",
            },
            ...(pin ? [{ value: "pin", title: pin, sub: "Set by you" }] : []),
          ]}
          onPick={(v) => {
            close();
            if (v === "auto" && pin) onSetLocation({ clear: true });
          }}
        />
        <Acts>
          <button type="button" className="pg-second" onClick={() => setAsking("place")}>
            {pin ? "Set another place" : "Set a place"}
          </button>
        </Acts>
      </Sheet>
      <AskLine
        open={asking === "place"}
        title="Where are you?"
        note="I use this place until you change it, also when you travel."
        label="Place"
        placeholder="Powai, Mumbai"
        done="Set it"
        onDone={(place) => onSetLocation({ place })}
        onClose={close}
      />
    </>
  );
}

export default function AccessPage({
  open,
  onClose,
  about,
  sysInfo,
  onSave,
  onSetLocation,
  appControlOn,
  runAction,
}) {
  const [save, problem] = useSave(onSave);
  const [guide, setGuide] = useState(false);
  const [folder, setFolder] = useState(getGrantedFolder);
  const [trouble, setTrouble] = useState("");
  const sync = sysInfo.calendar_sync !== false;
  const choose = async () => {
    setTrouble("");
    const res = await pickGrantedFolder();
    if (res.ok && res.folder) setFolder(res.folder);
    else if (res.error) setTrouble("I couldn’t open Android’s folder picker. Try it again.");
  };
  return (
    <Sheet
      open={open}
      title="What I can use"
      onClose={onClose}
      actions={
        <Why title="What I ask Android for">
          <p>
            Tapping and typing in other apps, the calendar and the folder are Android permissions.
            You can take each one back in Android’s own settings at any time.
          </p>
          <p>
            If you don’t allow the calendar, I open its own new-event page instead, and you save it
            yourself.
          </p>
        </Why>
      }
    >
      <Row
        title="Tap and type in other apps"
        sub={
          appControlOn
            ? "On. I ask before I send, pay or delete anything."
            : appControlOn === false
              ? "Off, so I can only work in this app"
              : "Asking your phone…"
        }
        onClick={() => (appControlOn ? runAction({ type: "open_a11y_settings" }) : setGuide(true))}
      />
      <Row
        title="Show what I’m doing over other apps"
        sub={
          appControlOn
            ? "With a Stop button. It comes with tapping and typing."
            : "With a Stop button. Allow it in the screen that opens."
        }
        onClick={
          appControlOn
            ? undefined
            : () => void invoke("plugin:phone|request_overlay_permission").catch(() => {})
        }
      />
      <Place sysInfo={sysInfo} onSetLocation={onSetLocation} openNow={about === "place"} />
      <Switch
        title="Your calendar"
        sub={sync ? "What you add here goes there too" : "What you add here stays in this app"}
        on={sync}
        onChange={(on) => {
          void save({ calendar_sync: on });
          // Asked for here, not when something is being added: the calendar opens then, and
          // Android's question would lose that race.
          if (on) void requestCalendarPermission();
        }}
      />
      <AlarmClash />
      <Row
        title="One folder"
        sub={
          folder
            ? `${folder.name}. I read it and never change it.`
            : "None yet. I’d read it and never change it."
        }
        onClick={() => void choose()}
      />
      <Needs>{problem || trouble}</Needs>
      <AppControlGuide open={guide} onClose={() => setGuide(false)} runAction={runAction} />
    </Sheet>
  );
}
