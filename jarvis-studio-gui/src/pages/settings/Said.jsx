/* Said.jsx — what came of the last gesture or button in Hands-free. Hints on how to hold the hand
   are the page's own business; only results are said here. */
import { Note } from "../../components/page";
import { Needs } from "./parts";

export function Said({ controls }) {
  const { message, messageIsHint, status, history } = controls;
  if (message && !messageIsHint)
    return history[0]?.state === "failed" && history[0].summary === message ? (
      <Needs>{message}</Needs>
    ) : (
      <div role="status">
        <Note>{message}</Note>
      </div>
    );
  // The camera turned itself off, and says why.
  if (!message && !status.running && !status.starting && !status.idle && status.summary)
    return (
      <div role="status">
        <Note>{status.summary}</Note>
      </div>
    );
  return null;
}
