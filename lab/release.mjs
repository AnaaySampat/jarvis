// The app people get, not the lab's: no trace of the fake internet in it, it starts, and with no key at
// all it still does what a direct command says. node lab/release.mjs <release.apk> <dist>
import { join, resolve } from "node:path";
import { assertRelease } from "./runner/build.mjs";
import { boot, music, until } from "./runner/android.mjs";

const [apk, dist] = process.argv.slice(2).map(p=>resolve(p));
assertRelease(apk,dist);
console.log("Nothing of the lab is in it");

const d = await boot();
const volume = async () => music(await d.shell("dumpsys","audio")).percent;
try {
  await d.lighten();
  await d.install(apk,join(import.meta.dirname,"messenger/build/outputs/apk/debug/messenger-debug.apk"));
  if (await d.shell("run-as","com.jarvis.app","id").catch(()=>"")) throw Error("The release app can be debugged");
  await d.shell("cmd","media_session","volume","--stream","3","--set","12");
  const before = await volume();
  await d.open();
  await until("its first screen",()=>d.press("Explore without an AI key"),90000);
  console.log("It starts");
  await until("the ask bar",()=>d.press(/^ask jarvis/i),60000);
  await d.shell("input","text","Set%svolume%sto%s20%");
  await d.shell("input","keyevent","KEYCODE_ENTER");
  await until("the volume to go from " + before + "% to 20%",async()=>await volume() === 20);
  console.log("With no key, \"Set volume to 20%\" took it from " + before + "% to 20%");
  const crash = await d.adb("logcat","-b","crash","-d");
  if (/com\.jarvis\.app/.test(crash)) throw Error("It crashed on the way: " + crash.slice(0,1500));
} catch (e) {
  await d.keepTrace("release",{"why.txt":String(e.stack),
    "windows.txt":(await d.screen().catch(()=>[])).map(n=>n.pkg + " " + n.text).join("\n")});
  throw e;
} finally { await d.close(); }
