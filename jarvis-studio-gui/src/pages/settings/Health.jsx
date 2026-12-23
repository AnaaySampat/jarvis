/* Health.jsx — "Report a problem": what goes in the file (brain/ecosystemHealth.ts), on the
   screen before it is shared, and nothing leaves the phone until Android's share sheet says
   where to. */
import { useEffect, useState } from "react";
import { Head, Note, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { diagnosticReport, ecosystemHealth } from "../../brain/ecosystemHealth";
import { exportDiagnostics, readEcosystemHealth } from "../../brain/platform";
import { Needs } from "./parts";

const MAY = { ready: "Allowed", attention: "Not allowed", unknown: "Not known" };
/** The rows of the file in plain words: [name, status → what it means]. */
const SAYS = {
  phone: ["This phone", { unknown: "Not known" }],
  pc: ["Your PC", { ready: "Connected", attention: "Not connected" }],
  protocol: ["It understands me", { ready: "Yes", unknown: "Not known" }],
  accessibility: ["Tap and type in other apps", MAY],
  microphone: ["Microphone", MAY],
  calendar: ["Calendar", MAY],
  notificationAccess: ["Read your notifications", MAY],
  notifications: ["My own notifications", MAY],
  providers: ["A key to think with", { attention: "None", unknown: "Saved" }],
  google: ["Google email and calendar", { unavailable: "Not yet" }],
  background: [
    "Running in the background",
    { ready: "Allowed", attention: "May be paused", unknown: "Not known" },
  ],
};

export default function HealthPage({ open, onClose, go, sysInfo, pcState, pcVersion, tasks }) {
  const [native, setNative] = useState(undefined); // undefined: not answered yet
  const [said, setSaid] = useState({});
  useEffect(() => {
    let live = true;
    const read = () => {
      if (document.visibilityState !== "hidden")
        void readEcosystemHealth().then((v) => live && setNative(v));
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
  const rows = ecosystemHealth(native ?? null, sysInfo, pcState || "idle", pcVersion);
  const send = async () => {
    const report = diagnosticReport(rows, tasks || [], native?.appVersion || "", pcVersion || "");
    setSaid(await exportDiagnostics(JSON.stringify(report)));
  };
  return (
    <Sheet
      open={open}
      title="Report a problem"
      onClose={onClose}
      action={{
        label: "Share the file",
        disabled: native === undefined,
        onClick: () => void send(),
      }}
    >
      <Voice>
        I make a file you can send to whoever helps you. It says what is below, how long things
        took, and what kind of errors came up.
      </Voice>
      <div className="st-notes">
        <Note>
          No keys, no words you or I wrote, no messages, no screenshots and nothing out of your
          documents.
        </Note>
      </div>
      {native !== undefined && !native?.ok && (
        <Needs>Your phone didn’t answer, so its own part is missing. Open this again.</Needs>
      )}
      {said.ok === false && <Needs>{said.summary}</Needs>}
      <Head>What the file says about this phone</Head>
      {rows.map((r) => (
        <Value
          key={r.id}
          name={SAYS[r.id]?.[0] ?? r.label}
          value={
            r.id === "phone" && native?.ok
              ? `JARVIS ${native.appVersion}, Android API ${native.sdk}`
              : (SAYS[r.id]?.[1][r.status] ?? r.status)
          }
        />
      ))}
      <button type="button" className="pg-link" onClick={() => go("check")}>
        Check my setup instead
      </button>
    </Sheet>
  );
}
