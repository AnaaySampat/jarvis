/* What JARVIS notices (Notices.kt, core `notice` domain). The phone decides and keeps the
 * history, because it speaks with JARVIS closed; this side hands over the coming days, puts what
 * was said yes to into the agenda, and shows what the phone says is true now. */

import { coreCall } from "../core";
import {
  noticeConfig,
  noticeHeard,
  noticeSync,
  noticeTake,
  type NoticeFacts,
  type NoticeKind,
  type NoticeStatus,
  type NoticeYes,
  type PhoneNotice,
} from "../platform";
import { changeAgenda, localISODate, readAgenda, type ScheduleItem } from "../schedule/store";
import { loadStudy, weakTopics, type RevisionBlock } from "../study/store";

type Agenda = Record<string, ScheduleItem[]>;

/** The phone looks at most a week ahead for two things at once. */
const AHEAD_DAYS = 8;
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

/** Puts blocks the user said yes to into the agenda, checked again by the core. */
function putIn(yes: NoticeYes[]): { done: RevisionBlock[]; gone: RevisionBlock[] } {
  let out = { done: [] as RevisionBlock[], gone: [] as RevisionBlock[] };
  changeAgenda((agenda) => {
    const { agenda: next, ...rest } = coreCall<{
      agenda: Agenda;
      done: RevisionBlock[];
      gone: RevisionBlock[];
    }>("notice.apply", yes, agenda, localNow());
    out = rest;
    return next;
  });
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
    for (const y of got.yes) (putIn([y]).done.length ? done : taken).push(y.key);
    await noticeTake(done, taken);
  }
  heardBack(await noticeSync(noticeFacts()));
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

/** "Put it in my days", pressed in the app. False when its hour was gone. */
export async function planNotice(n: PhoneNotice): Promise<boolean> {
  const { done } = putIn([{ key: n.key, title: n.title, act: n.act }]);
  if (done.length) await noticeHeard([about(n)], "yes").catch(() => null);
  await syncNotices();
  return done.length > 0;
}

/** A switch or the alarm's lead time. Null when the phone didn't take it. */
export const setNotices = async (
  action: "on" | "off" | "lead" | "told" | "get",
  kind: NoticeKind | "" = "",
  lead = 0,
): Promise<NoticeStatus | null> =>
  heardBack(await noticeConfig(action, kind, lead).catch(() => null));
