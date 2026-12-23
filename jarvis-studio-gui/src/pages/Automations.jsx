/* Automations.jsx — everything JARVIS does without being told how each time, by what starts it:
   words, a time, something that happens, or a check every day. Each opens its own page
   (pages/automations/). Which one is open is kept in one place here, `at`, so a caller could
   open the page on one of them. */
import { useCallback, useEffect, useState } from "react";
import { Head, Note, Q, Row, Value, Voice } from "../components/page";
import Sheet from "../components/Sheet";
import { Braid } from "../components/thread";
import { atlasEnabled } from "../brain/memory/atlas";
import { intentTrigger, listIntents } from "../brain/schedule/intents";
import { listRoutines } from "../brain/schedule/routines";
import { localISODate } from "../brain/schedule/store";
import { loadSkills } from "../brain/skillStore";
import { RecordDemonstration } from "../hud/TeachByShowing";
import { heldRecording, look } from "../hud/demoRecording";
import Learn, { KeptTask } from "./automations/Learn";
import Mission from "./automations/Mission";
import NewAutomation from "./automations/NewAutomation";
import { NewRoutine, Routine } from "./automations/Routine";
import Saying from "./automations/Saying";
import { InApp, Lines, Problem, SureSheet, ThingPage } from "./automations/Thing";
import { LEARN_VALUE, learnMode } from "./automations/learnMode";
import { cap, daysShort, draftOf } from "./automations/routineDraft";
import { lineOf, nameOf, resting } from "./automations/sayingWords";
import { useAutomations } from "./automations/useAutomations";
import { clock, clockAt, dayAhead } from "./dates";
import "./automations/automations.css";

export default function Automations(props) {
  // Mounted only while open: every visit reads everything again and starts at the list.
  return props.open ? <OpenAutomations {...props} /> : null;
}

/** "today at 22:30", "on Friday 1 January at 17:00". */
const moment = (at, now) => {
  const day = dayAhead(at, now);
  return `${/^To/.test(day) ? day.toLowerCase() : `on ${day}`} at ${clockAt(at)}`;
};
const FIRST = { disabled: 0, candidate: 1, promoted: 2 };

function OpenAutomations({
  onClose,
  nav,
  status,
  runAction,
  onSend,
  memory,
  onForget,
  onMemoryChanged,
}) {
  const [at, setAt] = useState(null); // {kind, id}: the page open over the list
  const [sheet, setSheet] = useState(null); // {kind: "new" | "later" | "standing", item}
  const [said, setSaid] = useState(null); // {where, ok, words}: what an action answered
  const [opened] = useState(Date.now);
  const [, again] = useState(0);
  const read = useAutomations();
  const { reminders, missions, learning, reload } = read;
  const now = read.at ?? opened;

  // App reads the memory snapshot only for Memory itself.
  useEffect(() => {
    void onMemoryChanged?.();
  }, [onMemoryChanged]);
  // A recording that is running, or finished and never looked at, comes first.
  useEffect(() => {
    let alive = true;
    look()
      .then((s) => {
        if (alive && (heldRecording() || s?.recording)) setAt({ kind: "record" });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const list = useCallback(() => setAt(null), []);
  const changed = () => {
    void onMemoryChanged?.();
    void reload();
  };

  // Kept in this phone's storage: read on every render, so one set by voice shows at once.
  const today = localISODate(new Date(now));
  const routines = listRoutines();
  const standing = listIntents().filter((i) => i.state === "armed");
  const guides = loadSkills().filter((s) => s.enabled).length;
  const atlasOn = atlasEnabled();

  const playbooks = memory?.playbooks ?? [];
  const drafts = playbooks.filter((p) => p.status === "draft");
  const sayings = playbooks
    .filter((p) => p.status !== "draft")
    .sort((a, b) => FIRST[a.status] - FIRST[b.status]);
  const routineKind = (kind) => routines.filter((r) => draftOf(r).when === kind);
  const asked = routineKind("ask");
  const timed = routineKind("time").sort((a, b) => a.time.localeCompare(b.time));
  const home = routineKind("home");
  const later = [...(reminders ?? [])].sort((a, b) => a.at - b.at);
  const checks = (missions ?? []).filter((m) => m.active);
  const ended = (missions ?? []).filter((m) => !m.active);

  const unread = [
    reminders === null && "your later reminders",
    missions === null && "what I check for you",
    learning === null && "what I kept of your phone tasks",
  ].filter(Boolean);
  const loading = !memory || reminders === undefined;
  const none =
    !loading &&
    !unread.length &&
    !playbooks.length &&
    !routines.length &&
    !standing.length &&
    !later.length &&
    !missions?.length;

  const answer = (where) =>
    said?.where !== where ? null : said.ok ? (
      <div role="status">
        <Note>{said.words}</Note>
      </div>
    ) : (
      <Problem>{said.words}</Problem>
    );
  const act = async (where, action) => {
    const res = await runAction(action);
    setSaid(res?.summary ? { where, ok: res.ok !== false, words: res.summary } : null);
    again((n) => n + 1);
    await reload();
  };

  const page = openPage();
  return (
    <>
      <Sheet
        open
        title="Automations"
        onClose={onClose}
        action={{
          label: none ? "Make the first one" : "New automation",
          onClick: () => setSheet({ kind: "new" }),
        }}
      >
        {none && (
          <Voice>
            Show me a task once and I’ll do it when you ask. Or give me a time and I’ll do it then.
          </Voice>
        )}
        {loading && <Voice>Looking at what I do for you…</Voice>}
        {unread.length > 0 && (
          <>
            <Problem>I couldn’t read {unread.join(" or ")}.</Problem>
            <button type="button" className="pg-link" onClick={() => void reload()}>
              Try again
            </button>
          </>
        )}

        {(sayings.length > 0 || asked.length > 0) && <Head>When you say it</Head>}
        {sayings.map((p) => (
          <Row
            key={p.id}
            say
            title={nameOf(p)}
            sub={lineOf(p, atlasOn)}
            end={
              p.status === "disabled" ? (
                <span className="pg-dot" />
              ) : p.status === "candidate" && !resting(p, atlasOn) ? (
                <Braid small passed={Math.min(3, p.verified)} />
              ) : null
            }
            onClick={() => setAt({ kind: "playbook", id: p.id })}
          />
        ))}
        {asked.map((r) => (
          <Row
            key={r.name}
            say
            title={`Run ${r.name}`}
            sub={r.prompt}
            className="pg-row pg-row--say auto-clip"
            onClick={() => setAt({ kind: "routine", id: r.name })}
          />
        ))}

        {(timed.length > 0 || later.length > 0 || said?.where === "time") && <Head>At a time</Head>}
        {timed.map((r) => (
          <Row
            key={r.name}
            big
            time={clock(r.time)}
            title={cap(r.name)}
            sub={[
              daysShort(draftOf(r).days),
              r.origin === "pc" && "on your PC",
              r.lastRun === today && "ran today",
            ]
              .filter(Boolean)
              .join(", ")}
            onClick={() => setAt({ kind: "routine", id: r.name })}
          />
        ))}
        {later.map((r) => (
          <Row
            key={r.id}
            big
            time={clockAt(r.at)}
            title={r.text}
            sub={`${dayAhead(r.at, now)}, once`}
            onClick={() => setSheet({ kind: "later", item: r })}
          />
        ))}
        {answer("time")}

        {(standing.length > 0 || home.length > 0 || said?.where === "happens") && (
          <Head>When something happens</Head>
        )}
        {home.map((r) => (
          <Row
            key={r.name}
            title="You get home"
            sub={`I offer to run ${r.name}`}
            onClick={() => setAt({ kind: "routine", id: r.name })}
          />
        ))}
        {standing.map((i) => (
          <Row
            key={i.id}
            title={cap(intentTrigger(i).replace(/^when /, ""))}
            sub={`I remind you: ${i.text}`}
            onClick={() => setSheet({ kind: "standing", item: i })}
          />
        ))}
        {answer("happens")}

        {checks.length > 0 && <Head>Checked every day</Head>}
        {checks.map((m) => (
          <Row
            key={m.id}
            big
            time={clock(m.time)}
            title={m.objective}
            sub={found(m)}
            bad={m.log[0]?.status === "failed"}
            end={m.log[0]?.status === "needs_attention" ? <span className="pg-dot" /> : null}
            onClick={() => setAt({ kind: "mission", id: m.id })}
          />
        ))}
        {ended.length > 0 && <Head>Not checked any more</Head>}
        {ended.map((m) => (
          <Row
            key={m.id}
            title={m.objective}
            sub={found(m)}
            onClick={() => setAt({ kind: "mission", id: m.id })}
          />
        ))}

        {drafts.length > 0 && <Head>Notes I read when it comes up</Head>}
        {drafts.map((p) => (
          <Row
            key={p.id}
            title={cap(p.name)}
            sub="Steps in words. I can’t run them by myself"
            onClick={() => setAt({ kind: "draft", id: p.id })}
          />
        ))}

        <Head>How I learn</Head>
        {learning?.available && (
          <Value
            name="After a phone task"
            value={LEARN_VALUE[learnMode(learning)]}
            onClick={() => setAt({ kind: "learn" })}
          />
        )}
        <Value
          name="Guides I follow"
          value={guides ? `${guides} on` : "None"}
          onClick={nav.skills}
        />
      </Sheet>

      {page}

      {sheet?.kind === "new" && (
        <NewAutomation
          onClose={() => setSheet(null)}
          onSay={nav.say}
          onRecord={() => {
            setSheet(null);
            setAt({ kind: "record" });
          }}
          onRoutine={(when) => {
            setSheet(null);
            setAt({ kind: "newRoutine", id: when });
          }}
        />
      )}
      {sheet?.kind === "later" && (
        <SureSheet
          title={sheet.item.text}
          go="Cancel it"
          onGo={() => act("time", { type: "reminder", do: "cancel", id: sheet.item.id })}
          onClose={() => setSheet(null)}
        >
          I remind you {moment(sheet.item.at, now)}. Cancel it and I won’t.
        </SureSheet>
      )}
      {sheet?.kind === "standing" && (
        <SureSheet
          title={cap(sheet.item.text)}
          go="Cancel it"
          onGo={() => act("happens", { type: "intent", do: "cancel", match: sheet.item.id })}
          onClose={() => setSheet(null)}
        >
          I remind you {intentTrigger(sheet.item)}, {upTo(sheet.item)}
          {sheet.item.on === "home" || sheet.item.on === "message"
            ? " While I’m closed it comes as a notification."
            : ""}
        </SureSheet>
      )}
    </>
  );

  /** The one open over the list. One that was deleted meanwhile leaves the list. */
  function openPage() {
    if (!at) return null;
    const { kind, id } = at;
    if (kind === "record") {
      return (
        <RecordDemonstration
          again={at.again}
          onClose={list}
          onSaved={(saved) => {
            changed();
            setAt({ kind: "playbook", id: saved, justSaved: true });
          }}
        />
      );
    }
    if (kind === "newRoutine") {
      return (
        <NewRoutine
          when={id}
          onClose={list}
          onSaved={(r) => setAt({ kind: "routine", id: r.name })}
        />
      );
    }
    if (kind === "learn" || kind === "trace") {
      if (!learning?.available) return null;
      const item = kind === "trace" && learning.kept.find((k) => k.trace.id === id);
      const back = () => setAt({ kind: "learn" });
      return (
        <>
          <Learn
            learning={learning}
            now={now}
            reload={reload}
            onChanged={() => void onMemoryChanged?.()}
            onOpen={(trace) => setAt({ kind: "trace", id: trace })}
            onClose={list}
          />
          {item && (
            <KeptTask
              item={item}
              onClose={back}
              onForgotten={() => {
                back();
                void reload();
              }}
              onSaved={(saved) => {
                changed();
                setAt({ kind: "playbook", id: saved, justSaved: true });
              }}
            />
          )}
        </>
      );
    }
    if (kind === "routine") {
      const r = routines.find((x) => x.name === id);
      return r ? (
        <Routine
          key={r.name}
          routine={r}
          today={today}
          status={status}
          runAction={runAction}
          onSend={onSend}
          onRan={nav.home}
          onSaved={(saved) => {
            setAt(saved ? { kind, id: saved.name } : null);
            again((n) => n + 1);
          }}
          onClose={list}
        />
      ) : null;
    }
    if (kind === "mission") {
      const m = missions?.find((x) => x.id === id);
      return m ? (
        <Mission mission={m} runAction={runAction} onChanged={reload} onClose={list} />
      ) : null;
    }
    const p = playbooks.find((x) => x.id === id);
    if (!p) return null;
    const remove = (gone) => {
      onForget("playbook", gone);
      list();
    };
    if (kind === "draft") return <Draft playbook={p} onDelete={remove} onClose={list} />;
    return (
      <Saying
        key={p.id}
        playbook={p}
        now={now}
        justSaved={at.justSaved}
        onChanged={() => void onMemoryChanged?.()}
        onDelete={remove}
        onShowAgain={() =>
          setAt({ kind: "record", again: { name: p.name, app: p.app, triggers: p.triggers } })
        }
        onClose={list}
      />
    );
  }
}

/** Under a check in the list: what the last one said, or until when it goes on. */
function found(m) {
  const last = m.log[0];
  if (!last) return m.active ? `I haven’t looked yet, ${m.until}` : m.state;
  return last.report || last.note || last.label;
}

/** How often a standing reminder still comes (core schedule/intents.rs). */
function upTo({ maxFires, fires }) {
  const left = maxFires - fires;
  const more = fires ? "more " : "";
  if (left === 1) return `one ${more}time.`;
  return `up to ${left} ${more}times, at most once a day.`;
}

/** Steps the model once wrote down in words. It reads them when they fit, and can't run them. */
function Draft({ playbook: p, onDelete, onClose }) {
  const [sure, setSure] = useState(false);
  return (
    <>
      <ThingPage
        name={cap(p.name)}
        onClose={onClose}
        actions={
          <button type="button" className="pg-tool" onClick={() => setSure(true)}>
            Delete
          </button>
        }
      >
        <div className="pg-g3">
          <Voice>
            I read these steps when you ask for something like it, but I can’t run them by myself.
            Show me the task once and I can.
          </Voice>
        </div>
        {p.triggers.length > 0 && (
          <Note>
            It comes up when you say{" "}
            {p.triggers.map((t, i) => (
              <span key={t}>
                {i > 0 && " or "}
                <Q>{t}</Q>
              </span>
            ))}
            .
          </Note>
        )}
        {p.app && <InApp>{p.app}</InApp>}
        {p.lines?.length ? <Lines lines={p.lines} /> : <p className="auto-prose">{p.steps}</p>}
      </ThingPage>
      {sure && (
        <SureSheet
          title={`Delete “${cap(p.name)}”?`}
          go="Delete it"
          onGo={() => onDelete(p.id)}
          onClose={() => setSure(false)}
        >
          These steps go for good.
        </SureSheet>
      )}
    </>
  );
}
