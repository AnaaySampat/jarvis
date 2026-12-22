import assert from "node:assert/strict";
import test from "node:test";
import { overlays, setClock, swipeAway } from "./android.mjs";
import { alarms } from "./needs.mjs";

const recents = there => "ACTIVITY MANAGER RECENT TASKS (dumpsys activity recents)\n  Recent tasks:\n" +
  (there ? "  * Recent #0: Task{34ec6c1 #12 type=standard A=10220:com.jarvis.app U=0 visible=true}\n" : "") +
  "  * Recent #1: Task{90f1 #2 type=home I=com.google.android.apps.nexuslauncher/.NexusLauncherActivity U=0}\n";

function phone({takes, card}) {
  const swipes = [];
  return {swipes, screen: async () => card ? [{pkg:"com.google.android.apps.nexuslauncher",text:"JARVIS",left:card-20,right:card+20}] : [],
    shell: async (...args) => {
      if (args[0] === "dumpsys") return recents(swipes.length < takes);
      if (args[1] === "swipe") swipes.push(args.slice(2,6).map(Number));
      return "";
    }};
}

test("a swipe Android didn't take is made again, and one that never lands is an error", async () => {
  const second = phone({takes:2});
  await swipeAway(second,0);
  assert.equal(second.swipes.length,2);
  const never = phone({takes:Infinity});
  await assert.rejects(swipeAway(never,0),/still in Recents/);
  await assert.rejects(swipeAway(phone({takes:0}),0),/isn't in Recents/);
});

test("the clock goes forward to the time asked for, and says so when Android refuses", async () => {
  // 21 December 2026, 16:30:10 at UTC-5.
  const start = Date.UTC(2026,11,21,21,30,10);
  const phone = allowed => {
    let now = start;
    const calls = [];
    return {calls, now:()=>new Date(now - 5*3600_000).toISOString().slice(0,16), async shell(...args) {
      if (args[0] === "date") return Math.floor(now/1000) + (args[1].includes("%z") ? " -0500" : "");
      if (args[0] === "cat") return "812.34 100.00";
      calls.push(args.slice(0,3).join(" "));
      if (args[0] !== "cmd") return "";
      if (args[1] !== allowed) throw Error("SecurityException: SET_TIME");
      now = Number(args.at(-1));
      return "";
    }};
  };
  for (const [to,want] of [["23:25","2026-12-21T23:25"],["08:00","2026-12-22T08:00"],["+2h","2026-12-21T18:30"],
    ["+38d 08:00","2027-01-29T08:00"],["+15d","2027-01-05T16:30"]]) {
    const d = phone("alarm");
    await setClock(d,to);
    assert.equal(d.now(),want,to);
    assert.equal(d.calls[0],"settings put global");
  }
  const other = phone("time_detector");
  await setClock(other,"23:25");
  assert.equal(other.now(),"2026-12-21T23:25");
  await assert.rejects(setClock(phone("neither"),"23:25"),/won't let the lab set its clock.*SET_TIME/);
});

test("the card that is swiped is JARVIS's, wherever it is", async () => {
  const d = phone({takes:1,card:640});
  await swipeAway(d,0);
  assert.equal(d.swipes[0][0],640);
});

test("the Clock app's alarms are read to the end of the list", async () => {
  const list = ["6:00 AM","7:00 AM","8:30 AM","9:00 AM","7:00 PM"];
  const nav = ["Add alarm","Alarm","Clock","Timer"];
  let top = 0, back = 0;
  const d = {
    screen: async () => [...list.slice(top,top+3).flatMap(t=>[t,"Expand",t + " alarm"]),...nav]
      .map(text=>({pkg:"com.google.android.deskclock",text})),
    shell: async (...args) => {
      if (args[1] === "swipe") top = Number(args[3]) > Number(args[5]) ? Math.min(top+1,2) : 0;
      if (args[2] === "KEYCODE_BACK") back++;
      return "";
    },
  };
  const want = ["06:00 Expand 6:00 AM alarm","07:00 Expand 7:00 AM alarm","08:30 Expand 8:30 AM alarm",
    "09:00 Expand 9:00 AM alarm","19:00 Expand 7:00 PM alarm"].join("\n");
  assert.equal(await alarms(d,0),want);
  // From the top again, since the Clock app keeps its place.
  assert.equal(await alarms(d,0),want);
  assert.equal(back,2);
});

test("JARVIS's floating windows are listed by name, only while they show", () => {
  const w = (n,name,type,shown,pkg = "com.jarvis.app") => `  Window #${n} Window{6b0b8a${n} u0 ${name}}:\n    mOwnerUid=10220 package=${pkg} appop=NONE\n` +
    `    mAttrs={(20,64)(98x98) gr=TOP END sim={adjust=pan} ty=${type} fmt=TRANSLUCENT\n      fl=NOT_FOCUSABLE NOT_TOUCHABLE}\n    isOnScreen=${shown}\n    isVisible=${shown}\n`;
  const dump = "WINDOW MANAGER WINDOWS (dumpsys window windows)\n" + w(1,"Blip","ACCESSIBILITY_OVERLAY",true) +
    w(2,"com.jarvis.app","ACCESSIBILITY_OVERLAY",false) + w(3,"com.jarvis.app/com.jarvis.app.MainActivity","BASE_APPLICATION",true) +
    w(4,"StatusBar","STATUS_BAR",true,"com.android.systemui");
  assert.equal(overlays(dump),"Blip");
  assert.throws(()=>overlays("nothing like it"),/Cannot read/);
});
