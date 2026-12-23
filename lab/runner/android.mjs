import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const win = process.platform === "win32";
const avd = "jarvis_lab";
const app = "com.jarvis.app";
const snapshot = "lab_clean";
// The slimmed phone before JARVIS is on it: a new build starts from here, not from a used one.
const base = "lab_base";
const spare = ["gms","gm","youtube","apps.youtube.music","apps.maps","apps.docs","apps.photos","googlequicksearchbox",
  "apps.wellbeing","apps.restore","apps.safetyhub","as","as.oss","federatedcompute","projection.gearhead","partnersetup",
  "adservices.api","ondevicepersonalization.services","odad","setupwizard","feedback","apps.accessibility.voiceaccess",
  "configupdater","marvin.talkback","glasses.core"].map(p=>"com.google.android."+p).concat("com.android.vending");
const home = resolve(import.meta.dirname, "../results/avd");
const env = {...process.env, ANDROID_AVD_HOME:home};
const opts = {env, windowsHide:true};

// A cloud machine draws the phone's screen in software, so everything there takes longer.
const patience = Number(process.env.LAB_PATIENCE) || 1;

export async function until(label, fn, ms = 20000, interval = 300) {
  const deadline = Date.now() + ms * patience;
  let error;
  do {
    try {
      const value = await fn();
      if (value) return value;
      error = null;
    } catch (e) { error = e; }
    await sleep(interval);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + label + (error ? " (" + error.message + ")" : ""));
}

export function assertEmulator(serial, qemu, name) {
  if (!/^emulator-\d+$/.test(serial) || qemu !== "1" || name !== avd)
    throw Error("Refusing device outside the jarvis_lab emulator");
}

function run(file, args, timeout = 30000) {
  return new Promise((resolve,reject) => {
    const child = spawn(file, args, {...opts, timeout});
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", s => out += s);
    child.stderr.setEncoding("utf8").on("data", s => err += s);
    child.on("error", reject);
    child.on("close", code => {
      if (code || code == null || /^(KO:|Error:|Error while accessing provider|Exception occurred|Failure \[)/m.test(out) ||
          /SecurityException|Permission Denial|Exception occurred/.test(err))
        reject(Error((err || out || "Command timed out").trim().slice(-500)));
      else resolve(out.trim());
    });
    child.stdin.on("error", () => {});
    child.stdin.end("no\n");
  });
}

async function prepare(sdk) {
  mkdirSync(home, {recursive:true});
  const ini = join(home, avd + ".ini");
  if (existsSync(ini)) return;
  const all = join(sdk, "system-images");
  const images = readdirSync(all).filter(v=>/^android-36(?:\.\d+)?$/.test(v)).sort().reverse();
  for (const api of images) {
    for (const tag of ["google_apis_playstore","google_apis","default"]) {
      const abi = process.arch === "arm64" ? "arm64-v8a" : "x86_64";
      if (!existsSync(join(all, api, tag, abi, "system.img"))) continue;
      const manager = join(sdk,"cmdline-tools","latest","bin","avdmanager" + (win ? ".bat" : ""));
      const args = ["create","avd","-n",avd,"-k",["system-images",api,tag,abi].join(";"),"-d","pixel_7","-p",join(home,avd+".avd")];
      if (win) await run("cmd.exe", ["/d","/c","call",manager,...args], 90000);
      else await run(manager,args,90000);
      // Older cmdline-tools write android-0, which crashes surfaceflinger on 36.1.
      writeFileSync(ini, readFileSync(ini,"utf8").replace(/^target=.*$/m,"target="+api));
      const cfg = join(home, avd+".avd","config.ini");
      const settings = {"avd.id":avd,"avd.name":avd,"hw.gpu.enabled":"yes","hw.gpu.mode":"host",
        "hw.ramSize":"3072","hw.keyboard":"yes","disk.dataPartition.size":"8G"};
      const keep = readFileSync(cfg,"utf8").split(/\r?\n/).filter(line => {
        const key = line.split("=")[0].trim().toLowerCase();
        return !Object.hasOwn(settings,key) && key !== "disk.datapartition.path";
      });
      writeFileSync(cfg,[...keep,...Object.entries(settings).map(pair=>pair.join("=")),""].join("\n"));
      return;
    }
  }
  throw Error("Install an API 36 or 36.1 system image for the host architecture first");
}

// A lab emulator left up by --keep. Booting one takes minutes, so the next run uses it.
async function already(adb, listed) {
  for (const [,serial] of listed.matchAll(/^(emulator-\d+)\s+device\b/gm))
    if ((await adb("-s",serial,"emu","avd","name")).split("\n")[0].trim() === avd) return serial;
  return null;
}

// What the emulator itself says, which is all there is to go on when it dies.
let logFile;
const log = () => logFile ??= openSync(resolve(home,"../emulator.txt"),"w");

const quote = s => "'" + String(s).replaceAll("'", "'\\''") + "'";

export async function boot(keep, show) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw Error("Set ANDROID_HOME");
  const exe = win ? ".exe" : "";
  const adb = (...args) => run(join(sdk,"platform-tools","adb"+exe),args,120000);
  const quick = (...args) => run(join(sdk,"platform-tools","adb"+exe),args,4000);
  const listed = await adb("devices");
  const running = await already(adb, listed);
  let port = 5580;
  while (listed.includes("emulator-"+port)) port += 2;
  if (port > 5682) throw Error("No free lab emulator port");
  if (!running) await prepare(sdk);
  const serial = running ?? "emulator-" + port;
  // The phone as it was last saved starts in seconds. Only the first time is a full boot.
  const saved = [snapshot,base].find(name=>existsSync(join(home,avd+".avd","snapshots",name,"snapshot.pb")));
  const known = !!running || !!saved;
  const emu = running ? {kill() {}} : spawn(join(sdk,"emulator","emulator"+exe),[
    "-avd",avd,"-port",String(port),...(show ? [] : ["-no-window"]),"-no-boot-anim","-no-snapshot-save",
    ...(saved ? ["-snapshot",saved] : ["-no-snapshot-load","-wipe-data"]),"-gpu",process.env.LAB_GPU || "host",
    "-memory",process.env.LAB_MEMORY || "2560",...(process.env.CI ? ["-no-audio"] : []),
    ...(process.env.LAB_FLAGS?.split(" ").filter(Boolean) ?? []),
  ], {...opts,stdio:["ignore",log(),log()],detached:true});
  let ended;
  if (!running) {
    emu.on("error", e => ended = e.message);
    emu.on("exit", (code,signal) => {
      ended = "Emulator exited " + (signal ?? code);
      writeSync(log(), new Date().toISOString() + " " + ended + "\n");
    });
    emu.unref();
  }
  const target = async (...args) => {
    if (ended) throw Error(ended + " (see results/emulator.txt)");
    return adb("-s",serial,...args);
  };
  const shell = (...args) => target("shell",args.map(quote).join(" "));
  async function ready() {
    const found = await until("emulator boot", async () => ended || await shell("getprop","sys.boot_completed") === "1",300000,2000);
    if (found !== true) throw Error(found);
    assertEmulator(serial, await shell("getprop","ro.kernel.qemu"), (await target("emu","avd","name")).split("\n")[0].trim());
    await target("reverse","tcp:8787","tcp:8787");
    await shell("wm","dismiss-keyguard");
  }
  // One that was already up may have been left silent by its last restore; loading fixes that.
  if (!running) try { await ready(); } catch (e) { emu.kill(); throw e; }
  const broadcast = async (...extras) => {
    const output = await shell("am","broadcast","--include-stopped-packages","-n","com.whatsapp/.LabReceiver","-a","com.jarvis.lab.SET",...extras);
    if (!/\bresult=1\b/.test(output)) throw Error("Lab Messenger did not acknowledge setup");
  };
  // Which two APKs the clean snapshot holds.
  const stamp = join(home,"build.txt");
  const has = async name => (await target("emu","avd","snapshot","list")).includes(name);
  // The phone's clock jumps ahead when a snapshot loads. A service that was still starting in it
  // then looks stuck for as long as the snapshot is old, and Android says "isn't responding".
  async function settled() {
    let quiet = 0;
    await until("every service to finish starting", async () => {
      const busy = /executeNesting=[1-9]/.test(await shell("dumpsys","activity","services"));
      quiet = busy ? 0 : quiet + 1;
      return quiet >= 4;
    }, 90000, 1000);
  }
  // A load now and then goes wrong: adb stays "offline" or silent for minutes, or the jump in time makes
  // Android restart itself or call an app stuck. Loading again clears it, so nothing starts on a
  // phone that came back like that.
  async function load(name) {
    for (let tries = 5; ; tries--) {
      await target("emu","avd","snapshot","load",name);
      try {
        // Listed as a device isn't enough: the connection can be dead behind it.
        await until("Android after the snapshot",async()=>
          /Service \w+: found/.test(await quick("-s",serial,"shell","service check window")),12000,500);
        await ready();
        // Saved with a launcher about to be called stuck, every load brings it back the same.
        if (/launcher/.test(await frozen())) await closeStuck({screen,shell,frozen});
        const stuck = await frozen();
        if (stuck) throw Error("The snapshot came back with " + stuck + " not responding");
        return;
      } catch (e) { if (!tries) throw e; }
    }
  }
  /** The app Android is showing an "isn't responding" dialog for, or "". */
  const frozen = async () =>
    (await shell("dumpsys","window","windows")).match(/Application Not Responding: ([\w.]+)/)?.[1] ?? "";
  async function save(name) {
    await settled();
    await target("emu","avd","snapshot","save",name);
    if (!(await has(name))) throw Error("Snapshot missing: " + name);
  }
  /** Every element with words on the phone's screen: any app's, and the system's. */
  const screen = async () => rows(await shell("content","query","--uri","content://com.jarvis.lab.messenger/eyes"));
  /** The package whose window has the focus. */
  const focus = async () => (await shell("dumpsys","window")).match(/mCurrentFocus=Window\{\S+ \S+ ([\w.]+)/)?.[1] ?? "";
  return {
    frozen, screen, focus,
    /** Taps the middle of the first element with exactly these words, or matching them, once it has stopped moving. */
    async press(label, where = () => true) {
      const says = label instanceof RegExp ? t => label.test(t) : t => t.toLowerCase() === label.toLowerCase();
      const find = async () => pressable((await screen()).filter(n => n.enabled && where(n) &&
        says(n.text.trim()) && n.right > n.left && n.bottom > n.top));
      const [n] = await find();
      if (!n) throw Error("not on screen");
      const [same] = await find();
      if (!same || same.top !== n.top || same.left !== n.left) throw Error("still moving");
      await shell("input","tap",(n.left+n.right)>>1,(n.top+n.bottom)>>1);
      return true;
    },
    serial, adb:target, shell, broadcast,
    async current(sha) {
      return known && existsSync(stamp) && readFileSync(stamp,"utf8") === sha && await has(snapshot);
    },
    /** A phone without JARVIS on it: the saved one, or this one slimmed down and saved. */
    async blank() {
      if (known && await has(base)) return load(base);
      await this.lighten();
      // Worth keeping only where there's a next run.
      if (!process.env.LAB_ONCE) await save(base);
    },
    open: () => open({shell,focus}),
    // The Play image syncs mail, photos and maps in the background, which on a small laptop is
    // enough to make JARVIS "not responding". A quarter of the pixels and still pictures help more.
    async lighten() {
      const have = new Set((await shell("pm","list","packages","-e")).split(/\r?\n/).map(l=>l.replace("package:","").trim()));
      for (const pkg of spare) if (have.has(pkg)) await shell("pm","disable-user","--user","0",pkg).catch(()=>{});
      for (const k of ["window_animation_scale","transition_animation_scale","animator_duration_scale"])
        await shell("settings","put","global",k,"0");
      await shell("settings","put","system","screen_off_timeout","1800000");
      await shell("settings","put","system","notification_cooldown_enabled","0");
      await shell("wm","size","720x1600");
      await shell("wm","density","280");
    },
    async keepTrace(id, files) {
      const dir = resolve(home,"..",id);
      mkdirSync(dir,{recursive:true});
      for (const [name,text] of Object.entries(files)) writeFileSync(join(dir,name),text);
      const png = "/data/local/tmp/lab.png";
      await shell("screencap","-p",png).then(()=>target("pull",png,join(dir,"screen.png"))).catch(()=>{});
      await target("logcat","-d","-v","time").then(log=>writeFileSync(join(dir,"logcat.txt"),log)).catch(()=>{});
    },
    /** The phone switched off and on. Android saves its settings a moment after they change. */
    async restart() {
      const id = () => shell("cat","/proc/sys/kernel/random/boot_id");
      await sleep(5000);
      const before = await id();
      await target("reboot");
      await until("the phone to restart",async()=>{ const now = await id(); return now && now !== before; },180000,2000);
      await ready();
    },
    swipeAway: () => swipeAway({shell,screen}),
    lock: () => lock({shell,screen}),
    unlock: () => unlock({shell,screen}),
    setClock: to => setClock({shell},to),
    async install(apk, messenger) {
      await target("install","-r",messenger);
      await target("install","-r",apk);
      for (const pkg of [app,"com.whatsapp"]) await shell("pm","grant",pkg,"android.permission.POST_NOTIFICATIONS");
      await shell("pm","grant","com.whatsapp","android.permission.WRITE_CONTACTS");
      for (const p of ["READ_CONTACTS","RECORD_AUDIO"]) await shell("pm","grant",app,"android.permission."+p);
      // Straight after an install Android can miss the setting, and then nothing turns the services on.
      const readers = [app+"/com.jarvis.phone.JarvisAccessibilityService","com.whatsapp/com.whatsapp.Eyes"];
      await until("both accessibility services", async () => {
        const on = (await shell("dumpsys","accessibility")).match(/Enabled services:\{([^\n]*)/)?.[1] ?? "";
        if (readers.every(r => on.includes(r))) return true;
        await shell("settings","delete","secure","enabled_accessibility_services");
        await shell("settings","put","secure","enabled_accessibility_services",readers.join(":"));
        await shell("settings","put","secure","accessibility_enabled","1");
      }, 60000, 3000);
      for (const l of [app+"/com.jarvis.phone.JarvisNotificationListener","com.whatsapp/com.whatsapp.Quiet"])
        await shell("cmd","notification","allow_listener",l);
    },
    async contacts() {
      await broadcast("--ez","contacts","true");
    },
    async save(sha) {
      await save(snapshot);
      writeFileSync(stamp,sha);
    },
    restore: () => load(snapshot),
    async close() {
      if (!keep) await target("emu","kill");
    },
  };
}

export const clockStep = /^(?=.)(?:\+(\d{1,3})([dhm]))?(?:^| |$)(?:([01]\d|2[0-3]):([0-5]\d))?$/;

/** Moves the phone's clock forward: "23:25" is the next 23:25 there, "+2h" two hours on, "+38d 08:00" the
 *  first 08:00 after 38 days. Alarms that fall due on the way go off, as they would. */
export async function setClock({shell}, to) {
  const [, n, unit, h, m] = to.match(clockStep) ?? [];
  const [seconds, zone] = (await shell("date","+%s %z")).split(" ");
  const offset = Number(zone[0] + "1") * (Number(zone.slice(1,3)) * 60 + Number(zone.slice(3,5))) * 60_000;
  let at = Number(seconds) * 1000 + Number(n ?? 0) * ({d:1440,h:60,m:1}[unit] ?? 0) * 60_000;
  if (h) {
    const day = 86_400_000, midnight = Math.floor((at + offset) / day) * day - offset;
    const next = midnight + (Number(h) * 60 + Number(m)) * 60_000;
    at = next > at ? next : next + day;
  }
  if (!Number.isFinite(at)) throw Error("Cannot read the phone's clock");
  await shell("settings","put","global","auto_time","0");
  const there = async () => Math.abs(Number(await shell("date","+%s")) * 1000 - at) < 60_000;
  let refused = "";
  // Neither needs root. Which one a shell may use depends on the Android image.
  for (const set of [
    () => shell("cmd","alarm","set-time",at),
    async () => shell("cmd","time_detector","suggest_manual_time","--elapsed_realtime",
      Math.round(Number((await shell("cat","/proc/uptime")).split(" ")[0]) * 1000),"--unix_epoch_time",at),
  ]) {
    try { await set(); } catch (e) { refused ||= e.message; }
    if (await there()) return;
  }
  throw Error("This Android won't let the lab set its clock" + (refused && ": " + refused));
}

/** Swipes JARVIS out of Recents, which stops its page. A slow phone doesn't always take the
 *  flick, and then JARVIS would come back as it was: so it is checked, and made again. */
export async function swipeAway({shell, screen}, pause = 1500) {
  /** Recents' lines about JARVIS. */
  const kept = async () => {
    const dump = await shell("dumpsys","activity","recents");
    if (!/Recent #\d+: /.test(dump)) throw Error("Cannot read Recents");
    return dump.match(/Recent #\d+: [^\n]*\bcom\.jarvis\.app\b/g) ?? [];
  };
  if (!(await kept()).length) throw Error("JARVIS isn't in Recents");
  for (let tries = 0; tries < 3; tries++) {
    await shell("input","keyevent","KEYCODE_APP_SWITCH");
    await sleep(pause);
    // Not the middle card when another app was used since.
    const card = (await screen().catch(()=>[])).find(n=>/launcher/.test(n.pkg) && /^JARVIS\b/.test(n.text));
    const x = card ? Math.min(700,Math.max(20,(card.left + card.right) >> 1)) : 360;
    // Far and slow: on a busy machine a short quick one reaches the launcher as a few jumps, and it lets the
    // card spring back (run 12: 740 px in 0.2 to 0.5 s worked about one time in five).
    await shell("input","swipe",x,1050,x,40,700 + tries * 300);
    await sleep(pause);
    await shell("input","keyevent","KEYCODE_HOME");
    if (!(await kept()).length) return;
    await sleep(pause);
  }
  // What the launcher itself asks Android for once a card is dismissed. Recents still has the last word.
  for (const line of await kept()) {
    const task = line.match(/ #(\d+) /)?.[1];
    if (task) await shell("am","stack","remove",task);
  }
  await sleep(pause);
  const left = await kept();
  if (left.length) throw Error("JARVIS is still in Recents after three swipes and removing its task: " + left.join("; "));
}

/** Closes an app Android calls stuck, as a person would. The launcher starts again by itself. */
export async function closeStuck({screen, shell, frozen}, wait = 8000) {
  await until("Close app",async () => {
    const n = (await screen()).find(n=>n.text === "Close app");
    if (!n) return !await frozen();
    await shell("input","tap",(n.left+n.right)>>1,(n.top+n.bottom)>>1);
    return until("the dialog to go",async()=>!await frozen(),wait/4,wait/25).catch(()=>false);
  },wait,wait/25).catch(()=>{}); // The caller looks again and says what's still stuck.
}

/** Which of several elements with the same words a person means: a button or row before the text box that holds
 *  the words, and anything before the keyboard, whose suggestions repeat what was typed. */
export function pressable(found) {
  const last = n => (n.window === 2 ? 2 : 0) + (n.field ? 1 : 0); // 2 is Android's TYPE_INPUT_METHOD
  return [...found].sort((a,b)=>last(a)-last(b));
}

/** The lab phone's PIN. */
export const pin = "4826";

/** Opens JARVIS and sees it come to the front. A Home key pressed just before can be handled after JARVIS's
 *  start and cover it before it has a screen (briefing-without-a-model, run 13), so it's asked for again. */
export async function open({shell, focus}, wait = 5000) {
  for (let tries = 0; tries < 3; tries++) {
    await shell("am","start","-W","-n",app+"/.MainActivity");
    // Anything else in front, a dialog or the shade, is for the scenario to deal with.
    if (await until("JARVIS in front",async()=>!/^$|launcher/.test(await focus()),wait,wait/25).catch(()=>false)) return;
  }
  throw Error("JARVIS didn't come to the front; the screen has " + (await focus() || "no focus"));
}

/** Locks the phone and shows its lock screen. Woken a moment after it was put to sleep, Android can draw the
 *  clock and nothing else, no status bar and no notifications (private-atlas, run 12). Then it's done again. */
export async function lock({shell, screen}, pause = 1500, wait = 8000) {
  const drawn = async () => {
    const words = (await screen()).filter(n=>n.pkg === "com.android.systemui").map(n=>n.text);
    return words.includes("Device locked") && words.some(w=>w.startsWith("Battery"));
  };
  for (let tries = 0; tries < 3; tries++) {
    await shell("input","keyevent","KEYCODE_SLEEP");
    // What the screen shows in the end decides, so a phone that never says it sleeps isn't an error here.
    await until("the phone to sleep",async()=>/mWakefulness=(Asleep|Dozing)/.test(await shell("dumpsys","power")),wait,wait/25).catch(()=>{});
    await sleep(pause);
    await shell("input","keyevent","KEYCODE_WAKEUP");
    if (await until("the lock screen",drawn,wait,wait/25).catch(()=>false)) return;
  }
  throw Error("The lock screen drew only its clock after three tries");
}

/** Unlocks the phone with its PIN. Android sometimes takes the swipe up for a short drag and shuts the
 *  PIN pad again, so the pad is asked for until it's there. */
export async function unlock({shell, screen}, pause = 1500) {
  const shows = async words => (await screen()).some(n=>n.pkg === "com.android.systemui" && words.test(n.text));
  for (let tries = 0; !await shows(/\bPIN\b/); tries++) {
    if (tries === 4) throw Error("The PIN pad didn't open after four tries");
    if (tries % 2) await shell("input","swipe",360,1300,360,310,250);
    else await shell("wm","dismiss-keyguard");
    await sleep(pause);
  }
  await shell("input","text",pin);
  await shell("input","keyevent","KEYCODE_ENTER");
  await until("the phone to unlock",async()=>!await shows(/\bPIN\b|Device locked/));
}

/** JARVIS's windows that float over other apps, one name a line. Android tells no screen reader about one
 *  that takes no touches (Blip). */
export function overlays(dump) {
  const windows = dump.split(/\n\s*Window #\d+ /).slice(1);
  if (!windows.length) throw Error("Cannot read the windows");
  return windows.filter(w=>/\bpackage=com\.jarvis\.app\b/.test(w) && /\bty=\w*OVERLAY\b/.test(w) && /\bisVisible=true\b/.test(w))
    .map(w=>w.match(/^Window\{\S+ u\d+ ([^\n]*)\}:/)?.[1] ?? "").join("\n");
}

export function music(dump) {
  const section = dump.split(/- STREAM_MUSIC:\s*/)[1]?.split(/\n\s*- STREAM_/)[0] ?? "";
  const max = Number(section.match(/\bMax:\s*(\d+)/)?.[1]);
  const current = section.match(/Current:\s*([^\r\n]+)/)?.[1] ?? "";
  const device = section.match(/Devices:\s*([\w-]+)/)?.[1] ?? "speaker";
  const values = Object.fromEntries([...current.matchAll(/\(([^)]+)\):\s*(\d+)/g)].map(m=>[m[1],Number(m[2])]));
  const level = values[device] ?? values.default;
  if (!max || level == null) throw Error("Could not read STREAM_MUSIC from dumpsys audio");
  return {max, percent:Math.floor(level * 100 / max)};
}

export function rows(output) {
  if (/^No result found\.?$/.test(output)) return [];
  return output.split(/\r?\n/).map(line => {
    if (!/^Row: \d+ /.test(line)) throw Error("Could not read Lab Messenger state");
    const row = {};
    for (const pair of line.replace(/^Row: \d+ /,"").split(", ")) {
      const [k,v] = pair.split("=");
      row[k] = ["text","chat","draft"].includes(k) ? Buffer.from(v,"hex").toString()
        : ["attachments","at","_id","window","left","top","right","bottom","enabled","field"].includes(k) ? Number(v) : v;
    }
    return row;
  });
}
