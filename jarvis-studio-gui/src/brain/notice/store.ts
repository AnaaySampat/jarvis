/* What JARVIS notices (Notices.kt, core `notice` domain). The phone decides and keeps the
 * history, because it speaks with JARVIS closed; this side hands over the coming days, puts what
 * was said yes to into the agenda, and shows what the phone says is true now. */

import { coreCall } from "../core";
import {
  noticeConfig,
  noticeHeard,
  noticeSync,
  noticeTake,
  type NoticeEvent,
  type NoticeFacts,
  type NoticeKind,
  type NoticeStatus,
  type NoticeYes,
  type PhoneNotice,
} from "../platform";
import { changeAgenda, localISODate, readAgenda, type ScheduleItem } from "../schedule/store";
import { loadStudy, weakTopics, type RevisionBlock } from "../study/store";

type Agenda = Record<string, ScheduleItem[]>;

/** Further than the phone looks, so it still knows the classes when JARVIS isn't opened for
 *  a while. */
const AHEAD_DAYS = 30;
/** The end of the timetable is said for a few days after it. */
const BEHIND_DAYS = 4;

/** What the phone last said; null before it did, and off the phone. */
let status: NoticeStatus | null = null;
const listeners = new Set<() => void>();
export const noticeStatus = (): NoticeStatus | null => status;
export function onNotices(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** Keeps what the phone answered. A call it couldn't take changes nothing. */
function heardBack(next: NoticeStatus | null): NoticeStatus | null {
  if (!next?.ok) return null;
  status = next;
  for (const fn of listeners) fn();
  return next;
}

const dateIn = (days: number, now = new Date()) =>
  localISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));

/** Local minutes since 1970-01-01 00:00 on this phone's clock, as the core counts. */
const localNow = (now = new Date()) =>
  Math.floor(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes()) /
      60_000,
  );

export function noticeFacts(): NoticeFacts {
  const study = loadStudy();
  const last = dateIn(AHEAD_DAYS);
  const from = dateIn(-BEHIND_DAYS);
  const agenda: Agenda = {};
  for (const [day, items] of Object.entries(readAgenda())) {
    const near = items.filter((it) => it.date && it.date <= last);
    if (near.length) agenda[day] = near;
  }
  return {
    days: study.days.filter((d) => d.date >= from),
    answers: weakTopics(study),
    agenda,
    askAt: study.evening.on && study.days.length ? study.evening.askAt : null,
  };
}

/** Puts blocks the user said yes to into the agenda, checked again by the core against the
 *  agenda and the calendar. Throws when the phone's storage is full: nothing went in. */
function putIn(yes: Pick<NoticeYes, "key" | "title" | "act">[], calendar: NoticeEvent[]) {
  let out = { done: [] as RevisionBlock[], gone: [] as RevisionBlock[] };
  const saved = changeAgenda((agenda) => {
    const { agenda: next, ...rest } = coreCall<{
      agenda: Agenda;
      done: RevisionBlock[];
      gone: RevisionBlock[];
    }>("notice.apply", yes, agenda, calendar, localNow());
    out = rest;
    return next;
  });
  if (!saved) throw new Error("storage is full");
  return out;
}

let syncing: Promise<void> | null = null;
let again = false;

/** Takes in what was said yes to on notifications, then tells the phone how the days look. One
 *  at a time; a change meanwhile makes one more round. */
export function syncNotices(): Promise<void> {
  if (syncing) {
    again = true;
    return syncing;
  }
  syncing = (async () => {
    do {
      again = false;
      await round().catch(() => {});
    } while (again);
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function round(): Promise<void> {
  const got = await noticeTake([], []);
  if (!got?.ok) return;
  if (got.yes.length) {
    const done: string[] = [];
    const taken: string[] = [];
    // The agenda first: a yes that isn't acknowledged is handed over again.
    for (const y of got.yes) (putIn([y], got.calendar ?? []).gone.length ? taken : done).push(y.id);
    if (!(await noticeTake(done, taken))?.ok) return;
  }
  const now = heardBack(await noticeSync(noticeFacts()));
  // A button was pressed while this went on.
  if (now?.yes.length) again = true;
}

const about = ({ key, kind, parts }: PhoneNotice) => ({ key, kind, parts });

/** The home card showed these. The phone won't ring for them any more (an alarm it will). */
export async function seenNotices(notices: PhoneNotice[]): Promise<void> {
  if (notices.length) heardBack(await noticeHeard(notices.map(about), "seen").catch(() => null));
}

/** "Not needed", or opened from the card. */
export async function closeNotice(n: PhoneNotice, what: "no" | "opened"): Promise<boolean> {
  return Boolean(heardBack(await noticeHeard([about(n)], what).catch(() => null)));
}

/** "Put it in my days", pressed in the app. `partly` and `taken`: an hour was gone, and the
 *  phone looks for another. Throws when nothing could be kept. */
export async function planNotice(n: PhoneNotice): Promise<"in" | "partly" | "taken"> {
  const got = await noticeTake([], []);
  if (!got?.ok) throw new Error("the phone didn't answer");
  const { done, gone } = putIn([n], got.calendar ?? []);
  if (!gone.length) await noticeHeard([about(n)], "yes").catch(() => null);
  await syncNotices();
  return !gone.length ? "in" : done.length ? "partly" : "taken";
}

/** A switch or the alarm's lead time. Null when the phone didn't take it. */
export const setNotices = async (
  action: "on" | "off" | "lead" | "told" | "get",
  kind: NoticeKind | "" = "",
  lead = 0,
): Promise<NoticeStatus | null> =>
  heardBack(await noticeConfig(action, kind, lead).catch(() => null));
