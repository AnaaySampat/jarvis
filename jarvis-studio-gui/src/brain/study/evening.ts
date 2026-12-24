/* The evening question about each topic: what the phone may ask (StudyEvening.kt), and the
 * answers given on its notifications coming in. */

import { coreCall } from "../core";
import {
  studyEveningAnswers,
  studyEveningDone,
  studyEveningSet,
  type StudyEveningDay,
  type StudyEveningState,
} from "../platform";
import { localISODate, readAgenda } from "../schedule/store";
import {
  keepAnswers,
  everStudied,
  keepEvening,
  loadStudy,
  type EveningChoice,
  type TopicAnswer,
  type Went,
} from "./store";

/** How a topic went, said in the app: the phone won't ask it any more. False when it couldn't
 *  be kept. */
export function answerTopic(topic: TopicAnswer, answer: Went, at = Date.now()): boolean {
  const ok = keepAnswers([{ ...topic, answer, at }]);
  if (ok) void studyEveningDone([topic.id]).catch(() => {});
  return ok;
}

/** Saves the choice and tells the phone. What the phone answered, or null when it couldn't. */
export async function setEvening(evening: EveningChoice): Promise<StudyEveningState | null> {
  keepEvening(evening);
  return sendEvening();
}

function sendEvening(): Promise<StudyEveningState | null> {
  const { evening } = loadStudy();
  const days = coreCall<StudyEveningDay[]>("study.evening_days", readAgenda(), localISODate());
  return studyEveningSet({ ...evening, days }).catch(() => null);
}

let syncing: Promise<StudyEveningState | null> | null = null;
let again = false;

/** Takes the answers given on notifications in, and tells the phone what it may ask on the
 *  coming evenings. One at a time; a change meanwhile makes one more round. Null when there
 *  never was a timetable, or no phone. */
export function syncEvening(): Promise<StudyEveningState | null> {
  if (syncing) {
    again = true;
    return syncing;
  }
  syncing = (async () => {
    let state: StudyEveningState | null;
    do {
      again = false;
      state = await round().catch(() => null);
    } while (again);
    return state;
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function round(): Promise<StudyEveningState | null> {
  if (!everStudied()) return null;
  const got = await studyEveningAnswers();
  if (got?.ok && got.answers?.length) {
    // Saved first: one that isn't saved is handed over again.
    if (keepAnswers(got.answers))
      await studyEveningAnswers(got.answers.map(({ id, at }) => ({ id, at })));
  }
  return sendEvening();
}
