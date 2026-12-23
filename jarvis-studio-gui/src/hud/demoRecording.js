/* demoRecording.js — the one demonstration being recorded or reviewed (TeachByShowing.jsx,
   brain/memory/demonstration.ts), kept outside the page that shows it. */

import { recordingStatus, takeRecording } from "../brain/memory/demonstration";

// A recording taken from native but not yet saved or discarded. Native hands it over
// once, so it lives here, not in the component: leaving the page during review unmounts
// the component and would lose it.
let pending = null;

export const heldRecording = () => pending;
export const holdRecording = (rec) => {
  pending = rec;
};

// One look at the native recorder at a time, whoever asks. On a slow page two overlapped:
// the first took the recording, the second found nothing there and said "Recording stopped."
let looking = null;
export const look = () => {
  looking ??= lookOnce().finally(() => {
    looking = null;
  });
  return looking;
};
async function lookOnce() {
  if (pending) return { finished: true };
  const status = await recordingStatus();
  // Into `pending` before anything asks whether the component is still there.
  if (status?.finished) pending = await takeRecording();
  return status;
}
