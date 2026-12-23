/**
 * The nightly look at what failed (`LessonsNight.kt`), from this side: its switch, handing
 * over the failures when JARVIS is left, and taking what a night proposed when it's back.
 * Off by default. What comes back only waits in Memory ▸ What I’ve learned for the user (proof.ts).
 */
import { lessonsNightly } from "./platform";
import { addProposed, failures, lessons, type Lesson } from "./proof";

/** "get" reads the switch, "on"/"off" sets it. Null off the phone or when the phone didn't
 *  answer; never throws. Turning it on hands over the failures there are, for tonight. */
export async function lessonsSwitch(
  action: "get" | "on" | "off",
  call: typeof lessonsNightly = lessonsNightly,
): Promise<boolean | null> {
  try {
    const res = await call(action);
    if (typeof res?.enabled !== "boolean") return null;
    if (action === "on" && res.enabled) await handOver(call);
    return res.enabled;
  } catch {
    return null;
  }
}

/** Off natively, "sync" keeps nothing. */
const handOver = (call: typeof lessonsNightly) =>
  call("sync", JSON.stringify(failures()), JSON.stringify(lessons()));

/** JARVIS came to the front (`visible`) or left it. */
export async function exchangeLessons(
  visible: boolean,
  call: typeof lessonsNightly = lessonsNightly,
): Promise<void> {
  if (!visible) {
    await handOver(call);
    return;
  }
  const res = await call("take");
  if (Array.isArray(res?.proposed) && res.proposed.length) addProposed(res.proposed as Lesson[]);
}
