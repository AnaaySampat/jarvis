import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const win = process.platform === "win32";
const avd = "jarvis_lab";
const app = "com.jarvis.app";
const snapshot = "lab_clean";
const home = resolve(import.meta.dirname, "../results/avd");
const env = {...process.env, ANDROID_AVD_HOME:home};
const opts = {env, windowsHide:true};

export async function until(label, fn, ms = 20000, interval = 300) {
  const deadline = Date.now() + ms;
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
  const base = join(sdk, "system-images");
  const images = readdirSync(base).filter(v=>/^android-36(?:\.\d+)?$/.test(v)).sort().reverse();
  for (const api of images) {
    for (const tag of ["google_apis_playstore","google_apis","default"]) {
      const abi = process.arch === "arm64" ? "arm64-v8a" : "x86_64";
      if (!existsSync(join(base, api, tag, abi, "system.img"))) continue;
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

const quote = s => "'" + String(s).replaceAll("'", "'\\''") + "'";

export async function boot(keep) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw Error("Set ANDROID_HOME");
  const exe = win ? ".exe" : "";
  const adb = (...args) => run(join(sdk,"platform-tools","adb"+exe),args,120000);
  const listed = await adb("devices");
  let port = 5580;
  while (listed.includes("emulator-"+port)) port += 2;
  if (port > 5682) throw Error("No free lab emulator port");
  await prepare(sdk);
  const serial = "emulator-" + port;
  const emu = spawn(join(sdk,"emulator","emulator"+exe),[
    "-avd",avd,"-port",String(port),"-no-window","-no-boot-anim","-no-snapshot-load","-no-snapshot-save",
    "-wipe-data","-gpu","host",
  ], {...opts,stdio:"ignore",detached:true});
  let ended;
  emu.on("error", e => ended = e.message);
  emu.on("exit", code => ended = "Emulator exited " + code);
  emu.unref();
  const target = (...args) => adb("-s",serial,...args);
  const shell = (...args) => target("shell",args.map(quote).join(" "));
  async function ready() {
    const found = await until("emulator boot", async () => ended || await shell("getprop","sys.boot_completed") === "1",300000,2000);
    if (found !== true) throw Error(found);
    assertEmulator(serial, await shell("getprop","ro.kernel.qemu"), (await target("emu","avd","name")).split("\n")[0].trim());
    await target("reverse","tcp:8787","tcp:8787");
    await shell("wm","dismiss-keyguard");
  }
  try { await ready(); } catch (e) { emu.kill(); throw e; }
  const broadcast = async (...extras) => {
    const output = await shell("am","broadcast","--include-stopped-packages","-n","com.whatsapp/.LabReceiver","-a","com.jarvis.lab.SET",...extras);
    if (!/\bresult=1\b/.test(output)) throw Error("Lab Messenger did not acknowledge setup");
  };
  return {
    serial, adb:target, shell, broadcast,
    open: () => shell("am","start","-W","-n",app+"/.MainActivity"),
    async install(apk, messenger) {
      await target("install","-r",messenger);
      await target("install","-r",apk);
      for (const pkg of [app,"com.whatsapp"]) await shell("pm","grant",pkg,"android.permission.POST_NOTIFICATIONS");
      for (const p of ["READ_CONTACTS","RECORD_AUDIO"]) await shell("pm","grant",app,"android.permission."+p);
      await shell("settings","put","secure","enabled_accessibility_services",app+"/com.jarvis.phone.JarvisAccessibilityService");
      await shell("settings","put","secure","accessibility_enabled","1");
      await shell("cmd","notification","allow_listener",app+"/com.jarvis.phone.JarvisNotificationListener");
    },
    async contacts() {
      await shell("pm","grant","com.whatsapp","android.permission.WRITE_CONTACTS");
      await broadcast("--ez","contacts","true");
    },
    async save() {
      await target("emu","avd","snapshot","save",snapshot);
      if (!(await target("emu","avd","snapshot","list")).includes(snapshot)) throw Error("Clean snapshot missing");
    },
    async restore() {
      await target("emu","avd","snapshot","load",snapshot);
      await sleep(1500);
      await ready();
    },
    async close() {
      if (!keep) await target("emu","kill");
    },
  };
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
        : ["attachments","at","_id"].includes(k) ? Number(v) : v;
    }
    return row;
  });
}
