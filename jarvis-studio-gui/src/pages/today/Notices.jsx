/* Notices.jsx — "What I notice" (brain/notice/store.ts): what is true now and its one button, why
   JARVIS says it, and how much of each kind the user wants. What it says and when it rings is the
   phone's; nothing changes without a press here. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Acts, Head, Note, Switch, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import {
  closeNotice,
  noticeStatus,
  onNotices,
  planNotice,
  seenNotices,
  setNotices,
  syncNotices,
} from "../../brain/notice/store";
import { Needs, Pick, Why } from "../settings/parts";
import { countLine, KINDS, quietLine } from "./noticeWords";

const LEADS = [
  { value: 45, title: "45 minutes" },
  { value: 60, title: "1 hour" },
  { value: 90, title: "1 hour 30 minutes" },
  { value: 120, title: "2 hours" },
];

/** How long Clock takes to have an alarm the phone can see. */
const CLOCK_MS = 1500;

const PLANNED = {
  in: "It’s in your days now.",
  partly: "Part of it is in your days now. The other hour is taken, so I looked again.",
  taken: "That hour is taken now, so I looked again.",
};

export default function Notices(props) {
  return props.open ? <Open {...props} /> : null;
}

function Open({ onClose, runAction, onToday }) {
  const status = useSyncExternalStore(onNotices, noticeStatus);
  const [asked, setAsked] = useState(false); // the phone has answered, or couldn't
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  // Read when the page opens, so the line stays while the phone is told it was read.
  const [quieted, setQuieted] = useState(() => noticeStatus()?.quieted ?? []);

  useEffect(() => {
    let live = true;
    void syncNotices().then(() => {
      if (!live) return;
      setAsked(true);
      const now = noticeStatus();
      if (now?.quieted.length) {
        setQuieted(now.quieted);
        void setNotices("told");
      }
      if (now?.card.length) void seenNotices(now.card);
    });
    return () => {
      live = false;
    };
  }, []);

  /** One press at a time, and what came of it in words. */
  const run = async (work) => {
    setBusy(true);
    setSaid("");
    try {
      setSaid((await work()) || "");
    } catch {
      setSaid("That didn’t work. Try it again.");
    }
    setBusy(false);
  };
  const press = (n) =>
    run(async () => {
      if (n.act.do === "alarm") {
        const min = n.act.at % 1440;
        const spec = { type: "clock", do: "alarm", hour: Math.floor(min / 60), minute: min % 60 };
        const res = await runAction(spec, { quiet: true });
        if (!res?.ok) return res?.summary || "Your phone didn’t take that.";
        // Only the phone's next alarm shows whether Clock set it.
        setTimeout(() => void syncNotices(), CLOCK_MS);
        return "I asked Clock for it. This goes away once it’s set.";
      }
      if (n.act.do === "revise") return PLANNED[await planNotice(n)];
      await closeNotice(n, "opened");
      onToday?.();
      return "";
    });
  const no = (n) =>
    run(async () => ((await closeNotice(n, "no")) ? "" : "Your phone didn’t take that."));
  const change = (...args) =>
    run(async () => ((await setNotices(...args)) ? "" : "Your phone didn’t take that."));

  const card = status?.card ?? [];
  const stopped = quieted.filter((k) => status?.off.includes(k));
  return (
    <Sheet
      open
      title="What I notice"
      onClose={onClose}
      actions={
        <Why title="When I speak first">
          <p>
            Only about something I can check on this phone, and never more than twice a day. The
            evening questions about your topics don’t count.
          </p>
          <p>
            I stay quiet from 22:00 to 7:00 and during your classes. Only a warning about tomorrow’s
            alarm may come until 23:00.
          </p>
          <p>
            If you say “Not needed” twice in a row, that kind waits on the home screen. Twice more
            and I stop. No AI model is asked, and nothing leaves this phone.
          </p>
        </Why>
      }
    >
      {card.length === 0 && (
        <Voice>
          {!status && !asked
            ? "Looking…"
            : status
              ? "Nothing needs you now."
              : "I couldn’t ask your phone what I noticed."}
        </Voice>
      )}
      {said && (
        <div className="pg-g3" role="status">
          <Note>{said}</Note>
        </div>
      )}
      {stopped.length > 0 && <Needs>{quietLine(stopped)}</Needs>}
      {card.map((n) => (
        <section key={n.key} aria-label={n.title}>
          <Head>{n.title}</Head>
          <Voice>{n.text}</Voice>
          <details className="sp-more td-why">
            <summary>Why am I seeing this?</summary>
            <ul>
              {n.why.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </details>
          <Acts>
            <button type="button" className="pg-main" disabled={busy} onClick={() => press(n)}>
              {n.act.do === "open" ? "Open Today" : n.button}
            </button>
            <button type="button" className="pg-second" disabled={busy} onClick={() => no(n)}>
              Not needed
            </button>
          </Acts>
        </section>
      ))}

      {status && (
        <>
          <Head>Tell me about</Head>
          {KINDS.map(({ kind, title, sub }) => (
            <Switch
              key={kind}
              title={title}
              sub={countLine(status.counts.find((c) => c.kind === kind)) || sub}
              on={!status.off.includes(kind)}
              disabled={busy}
              onChange={(on) => void change(on ? "on" : "off", kind)}
            />
          ))}
          {!status.off.includes("alarm") && (
            <Pick
              name="Alarm before the first class"
              ask="How long before should it ring?"
              options={LEADS}
              value={status.lead}
              onPick={(lead) => void change("lead", "", lead)}
            />
          )}
          {!status.notifications && (
            <Needs>JARVIS’s notifications are off, so this only shows here and at home.</Needs>
          )}
        </>
      )}
    </Sheet>
  );
}
