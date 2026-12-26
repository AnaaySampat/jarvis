/* Today.jsx — the day on one line: what was planned, what ran and how it ended above "now",
   what is coming under it, and on top what waits for the user or is running. The plan comes
   from the home's feed (homeFeed.js dayEvents), the tasks from the task list (today/tasks.js). */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { noticeStatus, onNotices } from "../brain/notice/store";
import { Card, Head, Row, Voice } from "../components/page";
import Sheet from "../components/Sheet";
import { dayEvents, laterReminders, untimedRows } from "../hud/homeFeed";
import { clockAt, dayWords } from "./dates";
import Said from "./Said";
import { Why } from "./settings/parts";
import AddSheet from "./today/AddSheet";
import DayLine from "./today/DayLine";
import DoneBefore from "./today/DoneBefore";
import HowItGoes from "./today/HowItGoes";
import ItemSheet from "./today/ItemSheet";
import Missed from "./today/Missed";
import { missedLine, readMissed } from "./today/missedLog";
import { noticeLine } from "./today/noticeWords";
import Running from "./today/Running";
import TaskPage from "./today/TaskPage";
import { timetableLine } from "./today/timetableWords";
import { isBad, pieces, STATE_WORDS } from "./today/tasks";
import { useDo } from "./useDo";
import "./today/today.css";

/** Every request that used a tool is a task: the last of them, the rest one press further. */
const TASKS_SHOWN = 8;
const NONE = {};

const CHECKED = {
  started: "Checked",
  on_track: "Checked",
  done: "Found it",
  needs_attention: "Needs you",
  failed: "The check failed",
  skipped: "Skipped",
};

/** What is going on with a planned thing, in one line. */
function eventLine(e) {
  if (e.source === "mission") {
    if (!e.past) return "I’ll check it then";
    return [CHECKED[e.status] ?? "Checked", e.note].filter(Boolean).join(". ");
  }
  if (e.source === "routine")
    return e.missed ? "Hasn’t run today" : e.past ? "Ran today" : "Automation";
  if (e.source === "timer") return "Your timer ends";
  if (e.source === "reminder") return "I’ll remind you";
  return [e.rings && "Reminder", e.item?.duration].filter(Boolean).join(", ");
}

/** Pages over this one: only one kind of thing is open at a time, a task over the list of them. */
function Day({ onClose, nav, hud, tasks, timings, taskActions, runAction }) {
  const { sources = NONE, needs = [], now: tick } = hud.feed;
  const [over, setOver] = useState(null); // "add" | "missed" | "before" | "numbers"
  const [item, setItem] = useState(null);
  const notices = useSyncExternalStore(onNotices, noticeStatus);
  const [task, setTask] = useState(null);
  const [run, said] = useDo(runAction);
  const [log, setLog] = useState(null);
  useEffect(() => {
    if (over === "missed") return undefined;
    let live = true;
    void readMissed(Date.now()).then((r) => live && setLog(r));
    return () => {
      live = false;
    };
  }, [over]);

  const work = useMemo(() => pieces(tasks), [tasks]);
  // A task that ended since the last tick has ended: "now" is never before it.
  const now = Math.max(tick, ...work.map((p) => p.at));
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const running = work.filter((p) => p.active);
  const today = work.filter((p) => !p.active && p.at >= midnight);
  const waiting = needs.filter((n) => n.kind === "waiting");
  const plan = dayEvents(sources, now);
  const next = dayEvents(sources, now, 1);
  const later = laterReminders(sources.reminders, now);
  const untimed = untimedRows(sources.agenda, now);
  const needYou = work.filter((p) => p.state === "needs_you").length;

  const openEvent = (e) => {
    if (e.source === "routine" || e.source === "mission") return nav.automations;
    return e.item || e.id ? () => setItem(e) : undefined;
  };
  const planned = (e) => ({
    key: `${e.source}|${e.at}|${e.label}`,
    at: e.at,
    time: clockAt(e.at),
    past: e.past,
    // A routine is named the way it is said ("bedtime").
    title: e.source === "routine" ? e.label.replace(/^./u, (c) => c.toUpperCase()) : e.label,
    sub: eventLine(e),
    bad: e.status === "failed",
    needs: e.status === "needs_attention",
    onClick: openEvent(e),
  });
  const rows = [
    ...plan.map(planned),
    ...today.slice(0, TASKS_SHOWN).map((p) => ({
      key: p.id,
      at: p.at,
      time: clockAt(p.at),
      past: true,
      title: p.goal,
      sub:
        p.state === "completed"
          ? p.verified
            ? "Done, and checked"
            : "Done"
          : STATE_WORDS[p.state],
      bad: isBad(p.state),
      needs: p.state === "needs_you",
      onClick: () => setTask(p.id),
    })),
  ].sort((a, b) => a.at - b.at);
  const nowRow = {
    key: "now",
    at: now,
    time: clockAt(now),
    now: true,
    title: "What did I miss?",
    sub: missedLine(log, now),
    onClick: () => setOver("missed"),
  };
  const line = [...rows.filter((r) => r.past), nowRow, ...rows.filter((r) => !r.past)];
  const picked = work.find((p) => p.id === task);

  return (
    <>
      <Sheet
        open
        title="Today"
        onClose={onClose}
        actions={
          <>
            <Why title="What this page shows">
              <p>
                Your day on one line: what you planned, what I ran and how it ended, and what is
                still coming.
              </p>
              <p>
                I mark a task done only after I’ve checked the result. Leaving this page doesn’t
                stop anything; Stop does.
              </p>
            </Why>
            <button type="button" className="pg-tool" onClick={() => setOver("add")}>
              Add
            </button>
          </>
        }
      >
        {(waiting.length > 0 || running.length > 0) && (
          <div className="td-cards">
            {waiting.map((n) => (
              <Card
                key={n.id}
                title={n.title}
                sub={n.detail}
                left={n.left == null ? null : n.left * 100}
                onClick={n.open}
              />
            ))}
            {running.map((p) => (
              <Running
                key={p.id}
                piece={p}
                onOpen={() => setTask(p.id)}
                onStop={() => p.tasks.forEach((t) => taskActions.onStopTask(t.id))}
              />
            ))}
            {running.length > 0 && (
              <button
                type="button"
                className="pg-link pg-link--stop"
                onClick={taskActions.onStopAll}
              >
                Stop everything
              </button>
            )}
          </div>
        )}
        <Said said={said} />
        {!rows.length && !untimed.length && (
          <Voice>
            Nothing is planned for today. Add something, or ask me to remind you: it shows up here.
          </Voice>
        )}
        <DayLine rows={line} />
        {today.length > TASKS_SHOWN && (
          <button type="button" className="pg-link" onClick={() => setOver("before")}>
            {`${today.length - TASKS_SHOWN} more things I did today`}
          </button>
        )}
        {untimed.length > 0 && (
          <>
            <Head>Any time today</Head>
            {untimed.map((r, i) => (
              <Row key={i} title={r.label} sub={r.when} onClick={() => setItem(r)} />
            ))}
          </>
        )}
        {next.length > 0 && (
          <>
            <Head>Tomorrow</Head>
            <DayLine rows={next.map(planned)} />
          </>
        )}
        {later.length > 0 && (
          <>
            <Head>Later</Head>
            {later.map((r) => (
              <Row
                key={r.id}
                title={r.label}
                sub={`${dayWords(r.at, now)}, ${clockAt(r.at)}`}
                onClick={() => setItem(r)}
              />
            ))}
          </>
        )}
        <div className="pg-g5" />
        <Row title="Timetable" sub={timetableLine(now)} onClick={nav.timetable} />
        <Row title="What I notice" sub={noticeLine(notices)} onClick={nav.notices} />
        <Row
          title="Everything I’ve done"
          sub={
            work.length
              ? `${work.length} ${work.length === 1 ? "thing" : "things"}${needYou ? `, ${needYou} ${needYou === 1 ? "needs" : "need"} you` : ""}`
              : "Nothing yet"
          }
          onClick={() => setOver("before")}
        />
        <Row
          title="How it’s been going"
          sub="What works here, and how long I take"
          onClick={() => setOver("numbers")}
        />
      </Sheet>
      <AddSheet
        open={over === "add"}
        onClose={() => setOver(null)}
        onAdd={({ task: what, time }) =>
          void run({ type: "schedule", do: "add", day: "today", time, task: what })
        }
        onSay={nav.say}
      />
      <ItemSheet
        key={item ? `${item.label}|${item.at}` : "none"}
        row={item}
        onClose={() => setItem(null)}
        run={run}
      />
      <Missed open={over === "missed"} now={now} onClose={() => setOver(null)} />
      <HowItGoes
        open={over === "numbers"}
        tasks={tasks}
        timings={timings}
        onClose={() => setOver(null)}
      />
      <DoneBefore
        open={over === "before"}
        work={work.filter((p) => !p.active)}
        now={now}
        onOpen={setTask}
        onClear={taskActions.onClear}
        onClose={() => setOver(null)}
      />
      <TaskPage
        key={picked?.id}
        piece={picked}
        now={now}
        taskActions={taskActions}
        nav={nav}
        onClose={() => setTask(null)}
      />
    </>
  );
}

export default function Today(props) {
  return props.open ? <Day {...props} /> : null;
}
