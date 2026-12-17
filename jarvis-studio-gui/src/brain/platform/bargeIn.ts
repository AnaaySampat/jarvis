/* Barge-in with earbuds (MASTERPLAN idea 7): while JARVIS reads a reply on a route where
 * the mic hears little of it (earbuds, a wired headset: core `voice.hands_free`), the
 * WebView mic listens for the user starting to talk, and hands the recording over the
 * moment they do (core `voice.barge_in`), so what they say becomes the next request and
 * the reply stops. Speech stays in the WebView (CLAUDE.md rule 9): this is a MicRecorder
 * from stt.ts, nothing native.
 *
 * Until it hears the user nothing leaves the phone: the recording is dropped when the
 * reply ends. It keeps at most the last two segments (MicRecorder.rotate), so a request
 * that cuts in carries a few seconds from before it, not the whole reply's length.
 */

import { MicRecorder } from "./stt";
import { bargeInOnset } from "../handsFree";

/** How often the recording starts a new segment: 3 s of 100 ms ticks. What goes with a
 *  request that cuts in starts 3–6 s before it (or when the mic opened, if sooner). */
export const BARGE_ROTATE_TICKS = 30;

/** What the watch needs of a recorder: MicRecorder, or a stand-in in tests. */
export interface BargeRecorder {
  start(): Promise<void>;
  onLevels(fn: (levels: number[]) => boolean | void): void;
  rotate(): void;
  keepOlder(): void;
  cancel(): void;
}

export interface BargeInOptions<R extends BargeRecorder> {
  /** The user started talking: `recorder` is still recording, and theirs to finish
   *  (onSpeechEnd, stop); `levels` are the ticks heard so far, for its end-of-speech. */
  onBargeIn: (recorder: R, levels: number[]) => void;
  recorder?: () => R;
  /** The onset check (core `voice.barge_in`). */
  onset?: (levels: number[]) => boolean;
}

/** One reply's worth of listening at a time: start() when the reply starts being read,
 *  stop() when it ends. A watch that heard the user has already handed its recorder over;
 *  stop() then only ends the watching. */
export class BargeInWatch<R extends BargeRecorder = MicRecorder> {
  private generation = 0;
  private recorder: R | null = null;

  constructor(private readonly opts: BargeInOptions<R>) {}

  /** A mic is open and waiting for the user. */
  get watching(): boolean {
    return this.recorder !== null;
  }

  /** Open the mic and wait for the user. False when it couldn't (no microphone: the
   *  reply goes on, and tap-to-talk is where a refused mic is reported) or was stopped
   *  before the mic opened. */
  async start(): Promise<boolean> {
    if (this.recorder) return true;
    const mine = ++this.generation;
    const recorder = this.opts.recorder
      ? this.opts.recorder()
      : (new MicRecorder() as unknown as R);
    try {
      await recorder.start();
    } catch {
      return false;
    }
    if (mine !== this.generation) {
      recorder.cancel();
      return false;
    }
    this.recorder = recorder;
    const onset = this.opts.onset ?? bargeInOnset;
    recorder.onLevels((levels) => {
      if (mine !== this.generation) return true; // stopped: stop reading the mic
      let heard = false;
      try {
        heard = onset(levels);
      } catch {
        heard = false; // the core restarting: this tick doesn't count
      }
      if (!heard) {
        if (levels.length % BARGE_ROTATE_TICKS === 0) recorder.rotate();
        return false;
      }
      this.generation += 1;
      this.recorder = null; // handed over: stop() leaves it alone
      recorder.keepOlder();
      this.opts.onBargeIn(recorder, [...levels]);
      return true;
    });
    return true;
  }

  /** The reply ended (or JARVIS left the screen): drop what was recorded, unheard. */
  stop(): void {
    this.generation += 1;
    const recorder = this.recorder;
    this.recorder = null;
    recorder?.cancel();
  }
}
