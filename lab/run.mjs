import { createHash } from "node:crypto";
import { readFileSync, readdirSync, mkdirSync, writeFileSync, accessSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { start } from "./server/index.mjs";
import { validate, result } from "./runner/spec.mjs";
import { nativeLab } from "./runner/build.mjs";
import { boot } from "./runner/android.mjs";
import { webview } from "./runner/cdp.mjs";
import { configured, run } from "./runner/run.mjs";

const root = import.meta.dirname;
const debug = "../jarvis-studio-gui/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk";
const messenger = join(root,"messenger/build/outputs/apk/debug/messenger-debug.apk");

async function main() {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{
    list:{type:"boolean"},keep:{type:"boolean"},show:{type:"boolean"},apk:{type:"string"},shard:{type:"string"},
  }});
  const folder = join(root,"scenarios");
  const specs = new Map();
  for (const file of readdirSync(folder).filter(f=>f.endsWith(".json")).sort()) {
    const s = validate(JSON.parse(readFileSync(join(folder,file),"utf8")));
    if (specs.has(s.id)) throw Error("Duplicate scenario " + s.id);
    specs.set(s.id,s);
  }
  // "2/8": every eighth one from the third, so eight machines share them out.
  const [part,parts] = (values.shard ?? "0/1").split("/").map(Number);
  if (!(Number.isInteger(part) && part >= 0 && part < parts)) throw Error("Use --shard 0/8 to 7/8");
  const selected = (positionals.length ? positionals.map(id=>{
    if (!specs.has(id)) throw Error("Unknown scenario " + id);
    return specs.get(id);
  }) : [...specs.values()]).filter((_,i)=>i % parts === part);
  if (!selected.length) throw Error("No scenarios");
  if (values.list) {
    for (const s of selected) console.log(s.id + "  " + s.title);
    return;
  }
  const apk = values.apk ? resolve(process.env.INIT_CWD || process.cwd(),values.apk) : resolve(root,debug);
  const report = {build:apk,apk_sha256:null,device:null,started:new Date().toISOString(),scenarios:[]};
  const results = join(root,"results");
  mkdirSync(results,{recursive:true});
  function note(entry, since) {
    entry.ms = Date.now()-since;
    report.scenarios.push(entry);
    writeFileSync(join(results,"latest.json"),JSON.stringify(report,null,2)+"\n");
    console.log(entry.id,entry.verdict,...entry.failures);
    if (entry.verdict !== "passed") process.exitCode = 1;
  }
  let server, d;
  const started = Date.now();
  try {
    const bytes = readFileSync(apk);
    report.apk_sha256 = createHash("sha256").update(bytes).digest("hex");
    if (!nativeLab(bytes)) throw Error("Use a JARVIS_LAB debug APK with the native network rewrite");
    accessSync(messenger);
    server = await start();
    d = await boot(values.keep,values.show);
    report.device = d.serial + " jarvis_lab";
    const sha = createHash("sha256").update(bytes).update(readFileSync(messenger)).digest("hex");
    if (await d.current(sha)) await d.restore();
    else {
      await d.blank();
      await d.install(apk,messenger);
      await d.open();
      const initial = await webview(d);
      try { await configured(initial,{providerMode:"gemini",model:"gemini-3.6-flash",autoSwitchModels:true},true); }
      finally { await initial.close(); }
      // How long JARVIS's first start took, for whoever wonders.
      writeFileSync(join(results,"first-start.txt"),await d.adb("logcat","-d","-v","time","-s","JarvisWW:V","Choreographer:V","ActivityTaskManager:I"));
      await d.save(sha);
    }
    for (const [index,s] of selected.entries()) {
      const since = Date.now();
      let view, broken;
      // Getting the phone ready may be tried again. The scenario itself never is.
      for (let tries = 3; tries && !view; tries--) {
        try {
          if (index || broken) await d.restore();
          view = await webview(d);
        } catch (e) { broken = e; }
      }
      if (!view) { note(result(s,[],[],broken.message),since); continue; }
      try { note(await run(s,d,view),since); }
      catch (e) { note(result(s,[],[],e.message),since); }
      finally { await view.close().catch(()=>{}); }
    }
  } catch (err) {
    await d?.keepTrace("setup",{"why.txt":String(err.stack ?? err)}).catch(()=>{});
    for (const s of selected.slice(report.scenarios.length)) note(result(s,[],[],err.message),started);
  } finally {
    server?.close();
    server?.closeAllConnections();
    await d?.close();
  }
}

main().catch(e=>{ console.error(e.message); process.exitCode = 1; });
