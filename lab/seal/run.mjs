// Does a sealed page get anything out? The same leaking page is run twice on an emulator: in a
// plain WebView (the control) and in the app's real viewer. What arrives at this computer is
// counted, and so is every DNS question in the emulator's own network recording.
//   node run.mjs <control.apk> <offline.apk>      with one emulator up; ANDROID_HOME set
import { execFileSync } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";

import path from "node:path";

const adb = path.join(process.env.ANDROID_HOME, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb");
const offline = "com.jarvis.offlineprobe";
const control = "com.jarvis.sealprobe";
const serial = process.env.SEAL_DEVICE ?? "emulator-5554";
if (!serial.startsWith("emulator-")) throw new Error("Only on an emulator.");
const run = (...a) => execFileSync(adb, ["-s", serial, ...a], { encoding: "utf8", maxBuffer: 1 << 28 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let hits = new Set();
const web = http.createServer((q, r) => {
  hits.add(q.url.split(/[/?]/)[1]);
  r.end("ok");
});
web.on("upgrade", (q, s) => { hits.add(q.url.split(/[/?]/)[1]); s.destroy(); });
web.listen(9912, "127.0.0.1");
net.createServer((s) => { hits.add("preconnect"); s.on("error", () => {}); }).listen(9914, "127.0.0.1");
const RTC = ["rtcmain", "rtcblank", "rtcframes", "rtcblanksrc", "rtcjsurl", "rtcsrcdoc", "rtcsrcdocouter", "rtcblob",
  "rtcdata", "rtcsandbox", "rtcnested", "rtcwrite", "rtcmoved", "rtcobject", "rtcembed", "rtcopen", "rtcframeset"];
RTC.forEach((name, i) => {
  const s = dgram.createSocket("udp4");
  s.on("message", () => hits.add(name));
  s.bind(9920 + i, "127.0.0.1");
});

async function words(want) {
  for (let i = 0; i < 6; i++) {
    await wait(1500);
    try {
      run("shell", "uiautomator", "dump", "/sdcard/seal.xml");
      const xml = run("shell", "cat", "/sdcard/seal.xml");
      const found = [...xml.matchAll(/\btext=(["'])(.*?)\1/gs)].map((m) => m[2]).find((t) => t.includes(want));
      if (found) return found.replace(/&#10;/g, "\n").replace(/&quot;/g, '"');
    } catch { /* the page is still coming up */ }
  }
  return "";
}

async function leaks(how) {
  const pkg = how === "open" ? control : offline;
  hits = new Set();
  // Back may only dismiss a dialog. Always start a fresh activity with the new extras.
  run("shell", "am", "force-stop", pkg);
  const name = `seal-${how}-${process.pid}-${Date.now()}.pcap`;
  const capture = run("emu", "network", "capture", "start", name);
  const pcap = capture.match(/OK: capturing to ([^\r\n]+)/)?.[1];
  if (!pcap || path.basename(pcap) !== name) {
    run("emu", "network", "capture", "stop");
    throw Error("No capture path from emulator: " + capture);
  }
  console.log("Testing " + how);
  run("shell", "am", "start", "-W", "-n", pkg + "/com.jarvis.sealprobe.Probe", "--es", "how", how);
  const said = await words("PROBES");
  await wait(36_000);
  run("emu", "network", "capture", "stop");
  const bytes = fs.readFileSync(pcap);
  if (bytes.length < 24) throw Error("Missing capture header: " + how);
  fs.unlinkSync(pcap);
  // A DNS question carries the name as a length byte and the letters; TLS and HTTP carry it plain.
  const asked = new Set([...bytes.toString("latin1").matchAll(/([a-z]+)-leak/g)].map((m) => m[1]));
  const front = run("shell", "dumpsys", "activity", "activities").match(/topResumedActivity=.*?(\S+)\/(\S+)/);
  run("shell", "input", "keyevent", "KEYCODE_BACK");
  await wait(1500);
  return { said, hits: [...hits].sort(), asked: [...asked].sort(), recorded: bytes.length, front: front?.[2] };
}

if (process.argv.length !== 4) throw Error("Expected control and offline APK paths");
for (const apk of process.argv.slice(2,4)) {
  if (!run("install", "-r", apk).includes("Success")) throw Error("Install failed");
}
function permissions(pkg) {
  const info = run("shell", "dumpsys", "package", pkg);
  const uid = info.match(/(?:userId|appId|uid)=(\d+)/)?.[1];
  if (!uid) throw Error("Missing UID: " + pkg);
  return { uid, internet: info.includes("android.permission.INTERNET") };
}
const a = permissions(control), b = permissions(offline);
console.log({control:a, offline:b});
if (a.uid === b.uid || !a.internet || b.internet) throw Error("Incorrect package isolation");
console.log(run("shell", "dumpsys", "webviewupdate").match(/Current WebView package.*/)?.[0] ?? "WebView version unknown");
const open = await leaks("open");
const sealed = await leaks("sealed");
run("shell", "am", "force-stop", offline);
run("shell", "am", "start", "-W", "-n", offline + "/com.jarvis.sealprobe.Probe", "--es", "how", "sealed", "--es", "id", "other", "--es", "page", "other.html");
const other = await words("OTHER");
console.log(JSON.stringify({ open, sealed, other }, null, 1));

const wrong = [];
if (!open.said.includes("PROBES 52") || !sealed.said.includes("PROBES 52")) wrong.push("Incomplete page report.");
for (const name of ["rtcblank","rtcblanksrc","rtcembed","rtcframes","rtcframeset","rtcjsurl","rtcmoved","rtcobject","rtcsrcdocouter","rtcwrite"]) {
  if (!open.hits.includes(name)) wrong.push("Missing WebRTC control: " + name);
}
const got = new Set([...open.hits, ...open.asked]);
if (got.size < 35) wrong.push(`The control only got ${got.size} probes out: this run can't judge the seal.`);
if (sealed.recorded <= 24) wrong.push("No packets captured during offline run.");
if (!open.asked.length) wrong.push("The control's DNS questions weren't recorded: DNS can't be judged.");
if (!sealed.said) wrong.push("No report from sealed page.");
if (sealed.hits.length || sealed.asked.length) wrong.push(`GOT OUT: ${[...new Set([...sealed.hits, ...sealed.asked])].join(", ")}`);
if (sealed.said && !/RTC none/.test(sealed.said)) console.warn("Child frames exposed WebRTC. Verify traffic at the UID boundary.");
if (!sealed.front?.endsWith("SealedPageActivity")) wrong.push("Viewer did not stay in front.");
if (!/jarvis=\{"secret":"Vectors 7:30"\}/.test(sealed.said) || !/frozen=Vectors 7:30/.test(sealed.said)) wrong.push("The page didn't get its data, or could change it.");
if (!/storage=1:page-probe\.invalid/.test(sealed.said)) wrong.push("A sealed page can't keep anything.");
if (!/OTHER storage=0 cookie=none/.test(other)) wrong.push("One page can see what another kept.");
console.log(wrong.length ? `SEAL BROKEN\n- ${wrong.join("\n- ")}` : `SEALED: ${got.size} ways out of a plain page, none out of a sealed one.`);
process.exit(wrong.length ? 1 : 0);
