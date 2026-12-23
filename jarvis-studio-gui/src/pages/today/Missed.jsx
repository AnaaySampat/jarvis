/* Missed.jsx — "What did I miss?": what came since the last look, and what is kept for it.
   Every kind is off until it is turned on, and turning one off deletes what it kept. */
import { useCallback, useEffect, useState } from "react";
import {
  eventLogConfig,
  eventLogForget,
  homeNetwork,
  requestCalendarPermission,
  requestNotificationAccess,
} from "../../brain/platform";
import { Head, Note, Q, Row, Switch, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { clockAt, dayWords } from "../dates";
import Said from "../Said";
import { Needs, Sure, Why } from "../settings/parts";
import { counted, markSeen, missedRows, readMissed, sinceWords } from "./missedLog";

const KINDS = [
  ["notifications", "Notifications", "Which app, which chat, who and what"],
  ["calls", "Calls", "Who and when, from your phone app’s notifications"],
  ["calendar", "Calendar events", "What started, and where"],
  ["arrivals", "Getting home", "When the phone joins your home Wi-Fi"],
  ["screen", "What “this” is", "The words I read when you ask me about a screen"],
];
const SHOWN = 30;

function Log({ now, onClose }) {
  const [log, setLog] = useState(undefined); // undefined: reading; null: can't be read
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [off, setOff] = useState(null); // the kind about to be turned off
  const [wipe, setWipe] = useState(false);
  const [all, setAll] = useState(false);
  const [said, setSaid] = useState(null);

  const readState = useCallback(async () => {
    const next = await eventLogConfig("get").catch(() => null);
    setState(next?.switches ? next : null);
  }, []);
  useEffect(() => {
    let live = true;
    const at = Date.now();
    void readMissed(at).then((r) => {
      if (!live) return;
      setLog(r);
      if (r?.on) markSeen(at);
    });
    const look = () => document.visibilityState === "visible" && live && void readState();
    look();
    // Back from Android's own page: what was missing may be there now.
    document.addEventListener("visibilitychange", look);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", look);
    };
  }, [readState]);

  const set = async (kind, on) => {
    setBusy(true);
    setSaid(null);
    const next = await eventLogConfig(on ? "on" : "off", kind).catch(() => null);
    if (next?.switches) setState(next);
    else setSaid({ text: next?.summary || "That didn’t change. Try it again.", bad: true });
    setBusy(false);
  };
  const forget = async () => {
    const r = await eventLogForget({ all: true }).catch(() => null);
    setSaid({ text: r?.summary || "The phone couldn’t forget it.", bad: !r?.ok });
    if (r?.ok) setLog((prev) => prev && { ...prev, items: [] });
    await readState();
  };

  const switches = state?.switches ?? {};
  const kept = Object.values(switches).reduce((n, s) => n + (s.count ?? 0), 0);
  const anyOn = Object.values(switches).some((s) => s.on);
  const rows = log ? missedRows(log.items) : [];
  const shown = all ? rows : rows.slice(0, SHOWN);

  return (
    <>
      <Sheet
        open
        title="What did I miss?"
        onClose={onClose}
        actions={
          <Why title="What I keep, and what I don’t">
            <p>
              Messages are kept one by one with the app and the chat they came in, for 7 days, on
              this phone only. Ongoing notifications, like music, and my own are skipped, and codes
              are hidden.
            </p>
            <p>
              Nothing leaves the phone until you ask me about it, and then only what you asked about
              goes to the chat model, marked as other people’s words. Nothing in a message can make
              me send, call or change anything.
            </p>
            <p>
              You can also say <Q>Forget what Rahul sent</Q> or <Q>Forget the last hour</Q>.
            </p>
          </Why>
        }
      >
        {log === undefined ? null : log === null ? (
          <Voice>I can’t read what the phone kept right now.</Voice>
        ) : !log.on ? (
          <Voice>
            I’m not keeping anything yet. Turn on what you’d like to catch up on, and I keep it for
            7 days, on this phone only.
          </Voice>
        ) : (
          <Voice>
            {counted(log.items)
              ? `${counted(log.items)} since ${sinceWords(log.since, now)}.`.replace(/^./, (c) =>
                  c.toUpperCase(),
                )
              : `Nothing since ${sinceWords(log.since, now)}.`}
          </Voice>
        )}
        <Said said={said} />
        {shown.length > 0 && <Head>Since you last looked</Head>}
        {shown.map((r) => (
          <Row
            key={r.key}
            time={
              dayWords(r.at, now) === "Today"
                ? clockAt(r.at)
                : new Date(r.at).toLocaleDateString(undefined, { weekday: "short" })
            }
            title={r.title}
            sub={r.sub}
          />
        ))}
        {rows.length > shown.length && (
          <button type="button" className="pg-link" onClick={() => setAll(true)}>
            {`Show ${rows.length - shown.length} more`}
          </button>
        )}
        {state && (
          <>
            <Head>What I keep for this</Head>
            {KINDS.filter(([kind]) => switches[kind]).map(([kind, title, what]) => {
              const { on, count = 0 } = switches[kind];
              return (
                <Switch
                  key={kind}
                  title={title}
                  sub={on && count ? `${what}. ${count} kept.` : what}
                  on={on}
                  disabled={busy}
                  onChange={(next) => (!next && count ? setOff(kind) : void set(kind, next))}
                />
              );
            })}
            {(switches.notifications?.on || switches.calls?.on) && state.access === false && (
              <>
                <Needs>I need notification access to see new notifications and calls.</Needs>
                <button
                  type="button"
                  className="pg-link"
                  onClick={() => void requestNotificationAccess()}
                >
                  Turn on notification access
                </button>
              </>
            )}
            {switches.calendar?.on && state.calendarAccess === false && (
              <>
                <Needs>I need to be allowed to read your calendar.</Needs>
                <button
                  type="button"
                  className="pg-link"
                  onClick={() => void requestCalendarPermission()}
                >
                  Allow calendar access
                </button>
              </>
            )}
            {switches.arrivals?.on && state.homes === 0 && (
              <>
                <Needs>I don’t know your home Wi-Fi yet. When you’re home, tell me:</Needs>
                <button
                  type="button"
                  className="pg-link"
                  onClick={async () => {
                    const r = await homeNetwork("mark").catch(() => null);
                    if (r?.summary) setSaid({ text: r.summary, bad: !r.ok });
                    await readState();
                  }}
                >
                  This Wi-Fi is home
                </button>
              </>
            )}
            {anyOn && <Note>Each thing goes by itself after 7 days.</Note>}
            {kept > 0 && <Row title="Forget all of it" stop onClick={() => setWipe(true)} />}
          </>
        )}
      </Sheet>
      <Sure
        open={Boolean(off)}
        title={`Stop keeping ${KINDS.find(([k]) => k === off)?.[1].toLowerCase() ?? ""}?`}
        keep="Keep them"
        go="Stop and forget them"
        onGo={() => void set(off, false)}
        onClose={() => setOff(null)}
      >
        {`The ${switches[off]?.count ?? 0} I kept are deleted now. This can’t be undone.`}
      </Sure>
      <Sure
        open={wipe}
        title="Forget everything I kept?"
        go="Forget all of it"
        onGo={() => void forget()}
        onClose={() => setWipe(false)}
      >
        {`${kept} ${kept === 1 ? "thing" : "things"} from the last 7 days, on this phone. This can’t be undone.`}
      </Sure>
    </>
  );
}

export default function Missed({ open, now, onClose }) {
  return open ? <Log now={now} onClose={onClose} /> : null;
}
