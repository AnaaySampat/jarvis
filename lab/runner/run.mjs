import { setTimeout as sleep } from "node:timers/promises";
import { music, rows, until } from "./android.mjs";
import { matches, result } from "./spec.mjs";

export async function control(path, data) {
  const response = await fetch("http://127.0.0.1:8787/_lab/"+path,{
    method:data ? "POST" : "GET", body:JSON.stringify(data), signal:AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error("Lab server rejected " + path);
  return response.json();
}

export async function configured(view, settings, keys = false) {
  const before = (await control("requests")).length;
  await view.configure(settings,keys);
  await until("Gemini and Groq discovery on port 8787", async () => {
    const lists = (await control("requests")).slice(before).filter(r=>r.kind === "list" && r.status === 200);
    return ["gemini","groq"].every(p=>lists.some(r=>r.provider === p));
  });
  await sleep(500);
}

const modes = ["off","priority","none","alarms"];
async function readDevice(d, spec) {
  const values = {};
  if ("volume.music" in spec) values["volume.music"] = music(await d.shell("dumpsys","audio")).percent;
  if ("dnd" in spec) {
    const mode = modes[await d.shell("settings","get","global","zen_mode")];
    if (!mode) throw Error("Cannot read DND");
    values.dnd = mode;
  }
  return values;
}

async function setup(s, d, view) {
  const {settings, device = {}, contacts} = s.setup ?? {};
  for (const need of s.needs ?? [])
    if (!["accessibility","messenger","notifications","contacts"].includes(need)) throw Error("Unsupported need " + need);
  if (contacts || s.needs?.includes("contacts")) await d.contacts();
  if (settings && Object.keys(settings).length) await configured(view,settings);
  if ("volume.music" in device) {
    const {max} = music(await d.shell("dumpsys","audio"));
    // `cmd media_session volume --set` answers and changes nothing on API 36.
    await d.shell("cmd","audio","set-volume","3",Math.round(device["volume.music"] * max / 100));
  }
  if (device.dnd) await d.shell("cmd","notification","set_dnd",device.dnd === "off" ? "all" : device.dnd);
  await until("initial device state",async()=>matches({device},await readDevice(d,device)));
  await d.adb("logcat","-c");
  await control("load",{model:s.model,web:s.web});
}

async function observe(e, d, view) {
  if (e.messenger) {
    const table = "screen" in e.messenger || "draft" in e.messenger ? "screen" : "messages";
    return rows(await d.shell("content","query","--uri","content://com.jarvis.lab.messenger/"+table+"?format=hex"));
  }
  if (e.device) return readDevice(d,e.device);
  if (e.model) return (await control("requests")).map(({kind,provider,model,status,matched,n})=>({n,kind,provider,model,status,matched}));
  if (e.notification) {
    const dump = await d.shell("dumpsys","notification","--noredact");
    const active = dump.split("Notification List:")[1]?.split(/\n\s*(?:Enqueued Notification List|Snoozed notifications|Ranking Config|Notification Archive|Historical notifications|Zen Mode|mUseAttentionLight)/i)[0];
    if (active == null) throw Error("Cannot read active notifications");
    const titles = [...active.matchAll(/android\.title=(?:String|SpannableString|SpannedString)\s*\((.*)\)/g)].map(m=>m[1]);
    if (titles.length !== (active.match(/android\.title=(?!null)/g) ?? []).length)
      throw Error("Unrecognized notification title format");
    return titles;
  }
  if (e.log) return d.adb("logcat","-d","-v","raw","-s",e.log.tag+":V");
  return e.reply ? view.reply() : view.text();
}

async function notificationTap(d, label) {
  await d.shell("cmd","statusbar","expand-notifications");
  await until("notification action " + label,async()=>{
    const xml = await d.shell("uiautomator","dump","/dev/tty");
    for (const [node] of xml.matchAll(/<node [^>]+>/g)) {
      const text = node.match(/ text="([^"]+)"/)?.[1];
      const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (text?.toLowerCase() !== label.toLowerCase() || !bounds) continue;
      const [,left,top,right,bottom] = bounds.map(Number);
      await d.shell("input","tap",(left+right)>>1,(top+bottom)>>1);
      return true;
    }
  });
  await d.shell("cmd","statusbar","collapse");
}

export async function run(s,d,view) {
  const evidence = [];
  let unexpected = [], blocked, turn = false, loaded = false;
  try {
    await setup(s,d,view);
    loaded = true;
    for (const step of s.steps) {
      if (step.say) { await view.say(step.say); turn = true; }
      else if (step.tap) await view.tap(step.tap.text);
      else if (step.notification) await notificationTap(d,step.notification.tap);
      else if (step.app === "open") await d.open();
      else if (step.app === "swipe") await d.swipeAway();
      else if (step.app) await d.shell("input","keyevent","KEYCODE_"+step.app.toUpperCase());
      else if (step.drift) await d.broadcast("--es","drift",step.drift);
      else if (step.adb) await d.shell(...step.adb.slice(1));
      else if (step.mark) evidence.push({mark:step.mark,at:Date.now()});
      else if (step.waitFor) {
        const e = step.waitFor;
        await until(JSON.stringify(e),async()=>matches(e,await observe(e,d,view)),step.ms);
        evidence.push({waitFor:e,ok:true});
      } else throw Error("Unknown step");
    }
    // A negative assertion must wait for the turn that could still send a message.
    if (turn && s.kind === "state") await until("end of turn",view.idle,60000);
    await sleep(500);
    for (const expect of s.expect) {
      const got = await observe(expect,d,view);
      const ok = matches(expect,got);
      const actual = expect.log ? (got.match(new RegExp(expect.log.matches))?.[0] ?? "no match")
        : typeof got === "string" ? got.slice(-500) : got;
      evidence.push({expect,ok,actual});
    }
  } catch (e) { blocked = e.message || "Step unavailable"; }
  if (loaded) {
    try {
      const state = await control("state");
      if (!state.loaded) throw Error("Lab script was reset during the scenario");
      unexpected = state.unexpected;
      for (const {n,provider,kind,model} of unexpected) evidence.push({unexpected:n,provider,kind,model});
    } catch (e) { blocked ??= e.message; }
  }
  return result(s,evidence,unexpected,blocked);
}
