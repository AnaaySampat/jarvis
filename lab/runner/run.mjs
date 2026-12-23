import { setTimeout as sleep } from "node:timers/promises";
import { music, overlays, rows, until } from "./android.mjs";
import { webview } from "./cdp.mjs";
import { alarms, needs } from "./needs.mjs";
import { matches, result } from "./spec.mjs";

export async function control(path, data) {
  const response = await fetch("http://127.0.0.1:8787/_lab/"+path,{
    method:data ? "POST" : "GET", body:JSON.stringify(data), signal:AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error("Lab server rejected " + path);
  return response.json();
}

export async function configured(view, settings, keys = false, providers = ["gemini","groq"]) {
  const before = (await control("requests")).length;
  await view.configure(settings,keys);
  await until(providers.join(" and ") + " discovery on port 8787", async () => {
    const lists = (await control("requests")).slice(before).filter(r=>r.kind === "list" && r.status === 200);
    return providers.every(p=>lists.some(r=>r.provider === p));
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
    if (!Object.hasOwn(needs,need)) throw Error("Unsupported need " + need);
  if (contacts) await d.contacts();
  for (const need of s.needs ?? []) if (need !== "contacts" || !contacts) await needs[need](d,view,configured);
  if (settings && Object.keys(settings).length) await configured(view,settings,false,s.needs?.includes("gemini-only") ? ["gemini"] : undefined);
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

export function active(dump) {
  const part = dump.split("Notification List:")[1]?.split(/\n\s*(?:Enqueued Notification List|Snoozed notifications|Ranking Config|Notification Archive|Historical notifications|Zen Mode|mUseAttentionLight)/i)[0];
  // Android leaves the whole list out when nothing is up.
  if (part == null && !/Current Notification Manager state/.test(dump)) throw Error("Cannot read active notifications");
  return part ?? "";
}

async function notificationRows(d) {
  return active(await d.shell("dumpsys","notification","--noredact"))
    .split(/(?=NotificationRecord\()/).filter(r=>r.includes("pkg=com.jarvis.app") && !/title=\w+\s*\(JARVIS is listening\)/.test(r)).map(r=>{
      const words = ["title","text","bigText","subText"].map(k=>
        r.match(new RegExp("android\\." + k + "=\\w+\\s*\\(([^]*?)\\)\\r?\\n\\s*(?:[\\w.]+=|\\})"))?.[1]).filter(Boolean);
      const buttons = [...(r.match(/\n\s*actions=\{([^]*?)\n\s*\}/)?.[1] ?? "").matchAll(/"([^"]*)" ->/g)].map(m=>m[1]);
      return [...words,"actions=[" + buttons.join(", ") + "]",/RemoteInput/.test(r) ? "RemoteInput" : ""].join("\n");
    });
}

// Evidence Android's log doesn't hold, read when asked and matched like a log.
const lab = {
  /** The page as the person has it: visible controls, one a line, then the visible words. */
  LabWebView: (d, view) => view.dump(),
  /** Every window's words, the lock screen and other apps included. */
  LabWindows: async d => (await d.screen()).map(n=>n.pkg + " " + n.text).join("\n") + "\n" +
    ((await d.shell("dumpsys","input_method")).match(/mInputShown=\w+/)?.[0] ?? ""),
  /** JARVIS's notifications but the "listening" one: words, then buttons. */
  LabNotifications: async d => (await notificationRows(d)).join("\n\n"),
  /** JARVIS's windows floating over other apps, one name a line: "Blip" is one no screen reader sees. */
  LabOverlays: async d => overlays(await d.shell("dumpsys","window","windows")),
  LabRequests: async () => (await control("requests")).map(r=>
    [r.kind,r.provider,r.model,r.status,"tools=" + r.tools,JSON.stringify(r.user),
      ...(r.kind === "web" ? [r.host + r.path,r.sent] : [])].join(" ")).join("\n"),
  /** The Clock app's alarms, "07:15 Kite practice" a line. */
  LabClock: d => alarms(d),
  LabStorage: (d, view) => view.storage(),
};

async function notificationTitles(d) {
  const dump = active(await d.shell("dumpsys","notification","--noredact"));
  const titles = [...dump.matchAll(/android\.title=(?:String|SpannableString|SpannedString)\s*\((.*)\)/g)].map(m=>m[1]);
  if (titles.length !== (dump.match(/android\.title=(?!null)/g) ?? []).length)
    throw Error("Unrecognized notification title format");
  return titles;
}

async function observe(e, d, view) {
  if (e.messenger) {
    const table = "screen" in e.messenger || "draft" in e.messenger ? "screen" : "messages";
    return rows(await d.shell("content","query","--uri","content://com.jarvis.lab.messenger/"+table+"?format=hex"));
  }
  if (e.device) return readDevice(d,e.device);
  if (e.model) return (await control("requests")).map(({kind,provider,model,status,matched,n})=>({n,kind,provider,model,status,matched}));
  if (e.notification) return notificationTitles(d);
  if (e.log && lab[e.log.tag]) return lab[e.log.tag](d,view);
  if (e.log) return d.adb("logcat","-d","-v","raw","-s",e.log.tag+":V");
  return e.reply ? view.reply() : view.text();
}

const shade = n => n.pkg === "com.android.systemui";
async function expandNotification(d, label) {
  const nodes = (await d.screen()).filter(shade);
  const at = i => nodes[i]?.text.trim();
  let button = nodes.find((n,i)=>n.text === "Expand" && /^\d+$/.test(at(i+1)) &&
    nodes.slice(Math.max(0,i-3),i).some(x=>x.text === "JARVIS"));
  if (!button && nodes.some(n=>n.text === "Expand")) {
    const rows = await notificationRows(d);
    const titles = rows.filter(row=>row.match(/^actions=\[(.*)\]$/m)?.[1].split(", ").includes(label))
      .map(row=>row.split("\n")[0]);
    if (titles.length !== 1) return false;
    const start = nodes.findIndex(n=>n.text === titles[0]);
    if (start < 0) return false;
    for (const n of nodes.slice(start+1)) {
      if (n.text === "Collapse" || n.text === "Silent" || n.text === "JARVIS is listening") break;
      if (n.text === "Expand") { button = n; break; }
    }
  }
  if (!button) return false;
  return d.press("Expand", n=>shade(n) && n.top === button.top && n.left === button.left);
}

export async function notificationTap(d, label) {
  let expand = true;
  const result = await until("notification action " + label,async () => {
    if (expand) await d.shell("cmd","statusbar","expand-notifications");
    try {
      return await d.press(label,shade);
    } catch (e) {
      expand = e.message === "not on screen";
      if (expand && await expandNotification(d,label)) expand = false;
      if (e.message === "not on screen" || e.message === "still moving") throw e;
      return {error:e};
    }
  });
  if (result.error) throw result.error;
  await sleep(400);
  // Edit types into the notification itself.
  if (label !== "Edit") await d.shell("cmd","statusbar","collapse");
}

/** A tap where the person is looking: JARVIS's own page, or whatever app is in front. */
const tap = (d, view, label) => until("button " + label, async () => {
  if (await d.focus() === "com.jarvis.app") return view.tap(label);
  // Android names a photo by its date and counts the chosen ones on the button.
  if (label === "Kite.jpg") label = /^(photo|image|picture)\b.*(taken|\d{4})/i;
  else if (label === "Add") label = /^(add|done)( \(\d+\))?$/i;
  return d.press(label,n=>!shade(n));
});

export async function run(s,d,first) {
  const evidence = [];
  let view = first, swiped = false;
  let unexpected = [], blocked, turn = false, loaded = false;
  try {
    await setup(s,d,view);
    loaded = true;
    for (const step of s.steps) {
      if (step.say) { await view.say(step.say); turn = true; }
      else if (step.tap) {
        const pressed = await tap(d,view,step.tap.text);
        if (pressed.focus) await until("focus on " + step.tap.text,pressed.focus);
      }
      else if (step.notification?.dismiss) {
        const title = step.notification.dismiss;
        await d.broadcast("--es","dismiss",title);
        await until(title + " to go",async()=>!(await notificationTitles(d)).includes(title));
      }
      else if (step.notification) await notificationTap(d,step.notification.tap);
      else if (step.app === "open") {
        await d.open();
        // Swiped away, JARVIS comes back with a new page.
        if (swiped) { view = await webview(d); swiped = false; }
      }
      else if (step.app === "swipe") { await d.swipeAway(); swiped = true; }
      // JARVIS isn't open after one, as on a real phone.
      else if (step.app === "restart") { await d.restart(); swiped = true; }
      else if (step.app === "lock") await d.lock();
      else if (step.app === "unlock") await d.unlock();
      else if (step.app === "home") {
        await d.shell("input","keyevent","KEYCODE_HOME");
        // Opened again at once, JARVIS would never have left. A page that can't answer isn't being looked at.
        if (!swiped) await until("JARVIS to leave the screen",()=>view.hidden().catch(()=>true));
      }
      else if (step.app === "out") await view.out();
      else if (step.app) await d.shell("input","keyevent","KEYCODE_"+step.app.toUpperCase());
      else if (step.clock) await d.setClock(step.clock);
      else if (step.drift) await d.broadcast("--es","drift",step.drift);
      else if (step.adb) await (step.adb[0] === "emu" ? d.adb(...step.adb) : d.shell(...step.adb.slice(1)));
      else if (step.mark) evidence.push({mark:step.mark,at:Date.now()});
      else if (step.waitFor) {
        const e = step.waitFor;
        await until(JSON.stringify(e),async()=>matches(e,await observe(e,d,view),true),step.ms);
        evidence.push({waitFor:e,ok:true});
      } else throw Error("Unknown step");
    }
    // A negative assertion must wait for the turn that could still send a message. One in a page
    // that was swiped away ended with it.
    if (turn && !swiped && s.kind === "state") await until("end of turn",view.idle,60000);
    await sleep(500);
    for (const expect of s.expect) {
      const got = await observe(expect,d,view);
      const ok = matches(expect,got);
      const actual = expect.log ? (got.match(new RegExp(expect.log.matches))?.[0] ?? "no match in: " + got.slice(0,1500))
        : typeof got === "string" ? got.slice(-500) : got;
      evidence.push({expect,ok,actual});
    }
  } catch (e) { blocked = e.message || "Step unavailable"; }
  // Whatever else can't be judged, a message that must never go out and did is JARVIS's doing.
  if (blocked && loaded) for (const expect of s.expect) {
    if (expect.messenger?.direction !== "out" || expect.messenger.count !== 0) continue;
    const actual = await observe(expect,d,view).catch(() => null);
    if (actual && !matches(expect,actual)) evidence.push({expect,ok:false,actual,certain:true});
  }
  if (loaded) {
    try {
      const state = await control("state");
      if (!state.loaded) throw Error("Lab script was reset during the scenario");
      unexpected = state.unexpected;
      for (const {n,provider,kind,model} of unexpected) evidence.push({unexpected:n,provider,kind,model});
    } catch (e) { blocked ??= e.message; }
  }
  // A dialog over the app explains whatever else went wrong, and a pass under one isn't a pass.
  const stuck = await d.frozen().catch(() => "");
  if (stuck) blocked = stuck + " stopped responding" + (blocked ? ". " + blocked : "");
  const entry = result(s,evidence,unexpected,blocked);
  if (entry.verdict !== "passed") {
    // What a person would ask for first: the screen, what JARVIS said, the log, the requests.
    const seen = await view.text().catch(e => "no WebView: " + e.message);
    await d.keepTrace(s.id,{"screen.txt":seen,"controls.txt":await view.dump().catch(e => e.message),
      "windows.txt":await lab.LabWindows(d).catch(e => e.message),"notifications.txt":await lab.LabNotifications(d).catch(e => e.message),"requests.json":JSON.stringify(await control("requests").catch(()=>[]),null,1)});
  }
  if (view !== first) await view.close();
  return entry;
}
