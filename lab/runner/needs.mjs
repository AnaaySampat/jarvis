import { setTimeout as sleep } from "node:timers/promises";
import { pin, until } from "./android.mjs";

// What a scenario's `needs` puts on the phone before it starts. Loading the snapshot undoes all of it.
const nothing = async () => {};
const day = 86_400_000;

/** Tomorrow at this hour, by the phone's clock and time zone. */
async function tomorrow(d, hour) {
  const [,now,h,m,s] = await until("the phone's clock",async()=>
    (await d.shell("date","+%s %H %M %S")).match(/^(\d+) (\d\d) (\d\d) (\d\d)$/));
  return (now - h*3600 - m*60 - s) * 1000 + day + hour*3600_000;
}

/** Gives the phone the time zone where it's between 18:30 and 19:29 now: evening whenever the run starts,
 *  with half an hour left before 8. */
export async function evening(d) {
  await until("evening",async()=>{
    // `date` once came back empty, which read as midnight and set a zone where it was 3 in the morning.
    const [,h,m] = (await d.shell("date","-u","+%H:%M")).match(/^(\d\d):(\d\d)$/) ?? [];
    if (!h) return false;
    const want = m < 30 ? 19 : 18, hours = want - h, ahead = hours > 14 ? hours - 24 : hours;
    await d.shell("cmd","alarm","set-timezone","Etc/GMT" + (ahead > 0 ? "-" : "+") + Math.abs(ahead));
    return await d.shell("date","+%H") === String(want);
  });
}

const insert = (d, uri, row) => d.shell("content","insert","--uri",uri,
  ...Object.entries(row).flatMap(([k,v])=>["--bind",k + (typeof v === "number" ? (v > 2**31 ? ":l:" : ":i:") : ":s:") + v]));

export const needs = {
  // On the lab phone already, or the runner reading or tapping something it can always read or tap.
  accessibility:nothing, messenger:nothing, notifications:nothing,
  "accessible-taps":nothing, "webview-dump":nothing, "window-dump":nothing, "notification-dump":nothing,
  "native-controls":nothing, "request-details":nothing, "debug-storage":nothing, "clock-state":nothing,
  "decision-timing":nothing, "recents-reconnect":nothing,
  contacts: d => d.contacts(),
  "four-rahuls": d => d.broadcast("--ez","rahuls","true"),
  // Locked, with whole notifications (Android 16 shows icons alone) that keep private words private.
  async lockscreen(d) {
    for (const [k,v] of [["lock_screen_notification_minimalism","0"],["lock_screen_show_only_unseen_notifications","0"],
      ["lock_screen_show_notifications","1"],["lock_screen_allow_private_notifications","0"]]) await d.shell("settings","put","secure",k,v);
    await d.shell("locksettings","set-pin",pin);
  },
  "bluetooth-off": d => d.shell("cmd","bluetooth_manager","disable"),
  "gemini-only": (d, view, configured) => configured(view,{},{geminiKey:"lab-gemini-1",groqKey:""},["gemini"]),
  "no-keys": (d, view) => view.configure({},{geminiKey:"",groqKey:""}),
  /** One picture for the system photo picker, which names it by its date. A tap on "Kite.jpg" finds it. */
  async "photo-picker"(d) {
    await d.shell("mkdir","-p","/sdcard/Pictures");
    await d.shell("screencap","-p","/sdcard/Pictures/Kite.png");
    await d.shell("content","call","--uri","content://media","--method","scan_volume","--arg","external_primary");
  },
  evening,
  /** Kite practice at 07:00 tomorrow, and a first alarm at 07:15, set in the evening: JARVIS only looks then. */
  async "calendar-clash"(d) {
    await evening(d);
    for (const p of ["READ_CALENDAR","WRITE_CALENDAR"]) await d.shell("pm","grant","com.jarvis.app","android.permission."+p).catch(()=>{});
    const sync = "?caller_is_syncadapter=true&account_name=lab&account_type=LOCAL";
    await insert(d,"content://com.android.calendar/calendars"+sync,{account_name:"lab",account_type:"LOCAL",name:"lab",
      calendar_displayName:"Lab",calendar_access_level:700,ownerAccount:"lab",visible:1,sync_events:1});
    const id = Number((await d.shell("content","query","--uri","content://com.android.calendar/calendars","--projection","_id"))
      .match(/_id=(\d+)\s*$/)?.[1]);
    const start = await tomorrow(d,7);
    await insert(d,"content://com.android.calendar/events",{calendar_id:id,title:"Kite practice",dtstart:start,dtend:start+3600_000,
      eventTimezone:await d.shell("getprop","persist.sys.timezone") || "UTC"});
    await d.shell("am","start","-a","android.intent.action.SET_ALARM","--ei","android.intent.extra.alarm.HOUR","7",
      "--ei","android.intent.extra.alarm.MINUTES","15","--ez","android.intent.extra.alarm.SKIP_UI","true");
    await until("the 07:15 alarm",async()=>/07:15/.test(await alarms(d)));
  },
};

/** The alarms on the Clock app's screen now, each as its time and then its other words. */
async function alarmsShown(d) {
  const words = await until("the Clock app's alarms", async () => {
    const seen = (await d.screen()).filter(n=>n.pkg.endsWith(".deskclock")).map(n=>n.text.replace(/\s+/g," "));
    return seen.length && seen;
  });
  const rows = [];
  for (const w of words) {
    const at = w.match(/^(\d{1,2}):(\d\d) ?([ap])m$/i) ?? w.match(/^(\d\d):(\d\d)$/);
    if (at) rows.push([String(at[3] ? at[1]%12 + (/p/i.test(at[3]) ? 12 : 0) : at[1]).padStart(2,"0") + ":" + at[2]]);
    else rows.at(-1)?.push(w);
  }
  // The app's own buttons come after the last alarm.
  while (/^(Add alarm|Alarm|Clock|Timer|Stopwatch|Bedtime)$/.test(rows.at(-1)?.at(-1) ?? "")) rows.at(-1).pop();
  return rows;
}

/** The Clock app's alarms, "07:15 Kite practice on", one a line. Leaves the phone where it was. */
export async function alarms(d, pause = 700) {
  await d.shell("am","start","-W","-a","android.intent.action.SHOW_ALARMS");
  let scrolled = 0;
  try {
    let rows = await alarmsShown(d);
    // Three fit on the screen; later ones have to be scrolled to.
    while (rows.length > 2 && scrolled < 8) {
      await d.shell("input","swipe",360,1200,360,700,800);
      scrolled++;
      await sleep(pause);
      const more = await alarmsShown(d);
      // The rows both pages show: the end of what is known is the start of this page.
      let same = Math.min(rows.length,more.length);
      while (same && !more.slice(0,same).every((r,i)=>r[0] === rows[rows.length-same+i][0])) same--;
      if (same === more.length) break;
      rows = [...rows,...more.slice(same)];
    }
    return rows.map(r=>r.join(" ")).join("\n");
  } finally {
    // The app keeps its place, and the next look starts from the top.
    for (; scrolled > 0; scrolled--) await d.shell("input","swipe",360,600,360,1300,150);
    await d.shell("input","keyevent","KEYCODE_BACK");
  }
}
