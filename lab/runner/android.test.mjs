import assert from "node:assert/strict";
import test from "node:test";
import { closeStuck, lock, open, overlays, pressable, setClock, swipeAway, unlock } from "./android.mjs";
import { alarms, evening } from "./needs.mjs";

const recents = there => "ACTIVITY MANAGER RECENT TASKS (dumpsys activity recents)\n  Recent tasks:\n" +
  (there ? "  * Recent #0: Task{34ec6c1 #12 type=standard A=10220:com.jarvis.app U=0 visible=true}\n" : "") +
  "  * Recent #1: Task{90f1 #2 type=home I=com.google.android.apps.nexuslauncher/.NexusLauncherActivity U=0}\n";

/** Recents, whose card springs back from a drag shorter than `far` px, and whose task `am` can remove or not. */
function phone({takes, card, far = 0, removes = false}) {
  const swipes = [], removed = [];
  let left = takes;
  return {swipes, removed,
    screen: async () => card ? [{pkg:"com.google.android.apps.nexuslauncher",text:"JARVIS",left:card-20,right:card+20}] : [],
    shell: async (...args) => {
      if (args[0] === "dumpsys") return recents(left > 0);
      if (args[1] === "swipe") {
        swipes.push(args.slice(2).map(Number));
        if (args[3] - args[5] >= far) left--;
      }
      if (args[0] === "am") {
        removed.push(args.join(" "));
        if (removes) left = 0;
      }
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

test("the card is dragged far and slowly, and one that still springs back is removed as the launcher does it", async () => {
  // Run 12: 740 px dismissed the card about one time in five; in the rest the launcher took the drag and sprang back.
  const far = phone({takes:1,far:900});
  await swipeAway(far,0);
  assert.equal(far.swipes.length,1);
  assert.ok(far.swipes[0][4] >= 600);
  const springy = phone({takes:1,far:Infinity,removes:true});
  await swipeAway(springy,0);
  assert.ok(springy.swipes.length >= 2);
  // JARVIS's own task and no other.
  assert.deepEqual(springy.removed,["am stack remove 12"]);
});

test("JARVIS is opened again when a Home that came late covered it", async () => {
  // Run 13: the launcher's start was folded into JARVIS's, whose screen was then never created.
  const phone = late => {
    let starts = 0;
    return {starts:()=>starts, focus:async()=>starts > late ? "com.jarvis.app" : "com.google.android.apps.nexuslauncher",
      shell:async(...args)=>{ if (args[0] === "am") starts++; return ""; }};
  };
  for (const [late,want] of [[0,1],[1,2]]) {
    const d = phone(late);
    await open(d,30);
    assert.equal(d.starts(),want);
  }
  await assert.rejects(open(phone(Infinity),30),/didn't come to the front.*nexuslauncher/);
});

/** A locked phone whose PIN pad opens on the `opens`-th time it's asked for. */
function locked({opens = 1, right = "4826"} = {}) {
  let asked = 0, typed = "", open = false, state = "Device locked";
  const calls = [];
  return {calls, screen: async () => [{pkg:"com.whatsapp",text:"PIN 1234"},{pkg:"com.android.systemui",text:open ? "Enter PIN" : state}],
    shell: async (...args) => {
      calls.push(args.join(" "));
      if (args[0] === "wm" || args[1] === "swipe") open = ++asked >= opens;
      if (args[1] === "text") typed = args[2];
      if (args[2] === "KEYCODE_ENTER" && typed === right) { open = false; state = "Wifi signal full."; }
      return "";
    }};
}

test("a PIN pad Android shut again is opened again, and the PIN is typed only once it's there", async () => {
  const flaky = locked({opens:3});
  await unlock(flaky,0);
  const typing = flaky.calls.findIndex(c=>c === "input text 4826");
  assert.equal(typing,3);
  assert.equal(flaky.calls.filter(c=>c.startsWith("input text")).length,1);
  const never = locked({opens:Infinity});
  await assert.rejects(unlock(never,0),/PIN pad didn't open/);
  assert.ok(!never.calls.some(c=>c.startsWith("input text")));
});

/** A phone that takes `slow` looks to fall asleep, and draws only its clock the first `bare` times it wakes. */
function wakeful({slow = 2, bare = 0} = {}) {
  let looks = 0, asleep = false, nights = 0, early = false;
  const calls = [];
  return {calls, early: () => early, nights: () => nights,
    screen: async () => [{pkg:"com.whatsapp",text:"Battery"},{pkg:"com.android.systemui",text:"9:05"},
      {pkg:"com.android.systemui",text:"Device locked"},
      ...nights > bare ? [{pkg:"com.android.systemui",text:"Battery charging, 100 percent."}] : []],
    shell: async (...args) => {
      calls.push(args.join(" "));
      if (args[2] === "KEYCODE_SLEEP") { asleep = false; looks = 0; }
      if (args[0] === "dumpsys") { asleep = ++looks >= slow; return "  mWakefulness=" + (asleep ? "Dozing" : "Awake"); }
      if (args[2] === "KEYCODE_WAKEUP") { nights++; early ||= !asleep; }
      return "";
    }};
}

test("a locked phone is woken once it sleeps, and again when it draws nothing but its clock", async () => {
  const once = wakeful();
  await lock(once,0,50);
  assert.equal(once.nights(),1);
  assert.equal(once.early(),false);
  const bare = wakeful({bare:1});
  await lock(bare,0,50);
  assert.equal(bare.nights(),2);
  const blank = wakeful({bare:Infinity});
  await assert.rejects(lock(blank,0,50),/only its clock/);
});

test("evening is reached at any hour, though the phone once answers with nothing", async () => {
  // 08:26 as in run 11, whose one empty answer was read as midnight; then the hour's second half and the date line.
  for (const [utc,want] of [["08:26","19:26"],["07:59","18:59"],["19:00","19:00"],["23:45","18:45"],["00:10","19:10"],["04:31","18:31"]]) {
    let zone = 0, blanks = 1;
    const [h,m] = utc.split(":").map(Number);
    const local = () => String((h + zone + 48) % 24).padStart(2,"0");
    const d = {shell: async (...args) => {
      if (args[0] === "date") return blanks-- > 0 ? "" : args[1] === "-u" ? utc : local();
      const [,sign,n] = args[3].match(/^Etc\/GMT([+-])(\d+)$/);
      assert.ok(Number(n) <= (sign === "-" ? 14 : 12),args[3]);
      zone = sign === "-" ? Number(n) : -Number(n);
      return "";
    }};
    await evening(d);
    assert.equal(local() + ":" + String(m).padStart(2,"0"),want);
  }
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

test("the row is pressed, not the text box with the same words or the keyboard's suggestion", () => {
  const found = [{id:"suggestion",window:2,field:0},{id:"box",window:1,field:1},{id:"row",window:1,field:0}];
  assert.deepEqual(pressable(found).map(n=>n.id),["row","box","suggestion"]);
});

test("a stuck launcher is closed with its dialog's own button, and one that stays stuck is left to the caller", async () => {
  const dialog = works => {
    let up = true;
    const taps = [];
    return {taps, frozen: async () => up ? "com.google.android.apps.nexuslauncher" : "",
      screen: async () => up ? [{text:"Close app",left:200,right:300,top:800,bottom:900}] : [],
      shell: async (...args) => { taps.push(args.slice(2)); if (works) up = false; return ""; }};
  };
  const goes = dialog(true), stays = dialog(false);
  await closeStuck(goes,200);
  assert.deepEqual(goes.taps,[[250,850]]);
  assert.equal(await goes.frozen(),"");
  await closeStuck(stays,200);
  assert.notEqual(await stays.frozen(),"");
});
