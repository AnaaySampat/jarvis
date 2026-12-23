/* Check.jsx — "Check my setup": everything JARVIS needs, what is wrong first, each with its fix
   (brain/setupCheck.ts). It looks when the page opens and again after every fix and every
   return from Android's settings, so the list says what is so, not what was tapped. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Card, Head, Note, Row, Voice } from "../../components/page";
import Icon from "../../components/Icon";
import Sheet from "../../components/Sheet";
import AppControlGuide from "../../components/AppControlGuide";
import { androidPlatform, homeNetwork, requestNotificationAccess } from "../../brain/platform";
import { checkSetup } from "../../brain/setupCheck";
import { curly } from "./wording";

function useSetupCheck(sysInfo, pcState) {
  const [report, setReport] = useState(null);
  const [running, setRunning] = useState(true);
  const last = useRef(0);
  const run = useCallback(async () => {
    const mine = ++last.current;
    setRunning(true);
    try {
      const found = await checkSetup({
        sysInfo,
        pcState: pcState || "",
        online: navigator.onLine !== false,
      });
      if (mine === last.current) setReport(found);
    } finally {
      if (mine === last.current) setRunning(false);
    }
  }, [sysInfo, pcState]);
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    const again = () => void (document.visibilityState === "visible" && latest.current());
    again();
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    window.addEventListener("offline", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
      window.removeEventListener("offline", again);
    };
  }, []);
  return [report, running, run];
}

const title = ({ fixes, items }) =>
  fixes === 1
    ? "One thing to fix"
    : fixes
      ? `${fixes} things to fix`
      : items.some((i) => i.status === "unknown")
        ? "Nothing needs you"
        : "Everything works";

export default function CheckPage({
  open,
  onClose,
  go,
  nav,
  sysInfo,
  pcState,
  runAction,
  onRepairSetup,
}) {
  const [report, running, run] = useSetupCheck(sysInfo, pcState);
  const [guide, setGuide] = useState(false);
  const [note, setNote] = useState("");
  const fix = async (action) => {
    setNote("");
    if (action === "keys") return go("models");
    if (action === "voice") return go("voice");
    if (action === "telegram") return go("telegram");
    if (action === "pair") return nav.devices();
    if (action === "test") {
      setNote("Asking your models. The answer shows on the home.");
      return onRepairSetup?.();
    }
    if (action === "accessibility") return setGuide(true);
    const result =
      action === "notification_access"
        ? await requestNotificationAccess()
        : action === "home_wifi"
          ? await homeNetwork("mark")
          : await androidPlatform.system.control(action);
    if (result?.summary) setNote(result.summary);
    void run();
  };
  const of = (status) => (report?.items ?? []).filter((i) => i.status === status);
  const first = of("fix").find((i) => i.fix);
  return (
    <Sheet
      open={open}
      title="Check my setup"
      onClose={onClose}
      action={
        first
          ? { label: first.fix.label, onClick: () => void fix(first.fix.action) }
          : {
              label: running ? "Looking…" : "Look again",
              disabled: running,
              onClick: () => void run(),
            }
      }
    >
      {!report && (
        <Voice>Looking at your key, your phone’s permissions and everything I need…</Voice>
      )}
      {report && (
        <div aria-live="polite">
          <h2 className="pg-title">{title(report)}</h2>
          {note && <Note>{note}</Note>}
          {of("fix").length > 0 && (
            <div className="pg-g5">
              {of("fix").map((i) => (
                <Card
                  key={i.id}
                  title={curly(i.title)}
                  sub={curly(i.detail)}
                  onClick={() => void fix(i.fix?.action)}
                />
              ))}
            </div>
          )}
          {of("unknown").length > 0 && (
            <>
              <Head>I couldn’t check</Head>
              {of("unknown").map((i) => (
                <Row key={i.id} title={curly(i.title)} sub={curly(i.detail)} />
              ))}
            </>
          )}
          {of("ok").length > 0 && (
            <>
              <Head>Working</Head>
              {of("ok").map((i) => (
                <Works key={i.id} item={i} onFix={fix} />
              ))}
            </>
          )}
        </div>
      )}
      <AppControlGuide
        open={guide}
        onClose={() => {
          setGuide(false);
          void run();
        }}
        runAction={runAction}
      />
    </Sheet>
  );
}

function Works({ item, onFix }) {
  const body = (
    <>
      <Icon name="check" size={22} strokeWidth={2} />
      <span className="pg-row__text">
        <span>{curly(item.title)}</span>
        {item.detail && <small>{curly(item.detail)}</small>}
      </span>
    </>
  );
  return item.fix ? (
    <button type="button" className="pg-row" onClick={() => void onFix(item.fix.action)}>
      {body}
    </button>
  ) : (
    <div className="pg-row">{body}</div>
  );
}
