import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { matches, result, validate } from "./spec.mjs";
import { assertEmulator, music, rows } from "./android.mjs";
import { assertRelease, nativeLab } from "./build.mjs";

const base = {id:"example",title:"Example",kind:"state",steps:[{say:"go"}],expect:[{model:{chat:1}}]};
const entry = {expect:base.expect[0],ok:true};

test("accept only the lab emulator's serial, property and AVD name", () => {
  assertEmulator("emulator-5580","1","jarvis_lab");
  for (const args of [["usb","1","jarvis_lab"],["emulator-5580","0","jarvis_lab"],
    ["emulator-5580","","jarvis_lab"],["emulator-5580","1","jarvis_test"]])
    assert.throws(()=>assertEmulator(...args),/Refusing/);
});

test("a state scenario cannot rely on an answer, a UI step or a wait",()=>{
  const onlyUI = {...base,steps:[{waitFor:{model:{chat:1}}}],expect:[{ui:{text:"ok"}},{reply:{contains:"yes"}}]};
  assert.throws(()=>validate(onlyUI),/state expectation/);
  validate({...onlyUI,kind:"ui",expect:[{ui:{text:"ok"}}]});
});

test("validate steps, scripts, expectations, settings and adb scope",()=>{
  validate({...base,steps:[{say:"hi"},{tap:{text:"Send"}},{notification:{tap:"Send"}},
    {notification:{dismiss:"JARVIS finished"}},{clock:"23:25"},{clock:"+38d 08:00"},{clock:"+90m"},{app:"back"},{app:"out"},{drift:"moved"},{mark:"ok"},{waitFor:{messenger:{count:0}},ms:40},
    {adb:["shell","input","keyevent","KEYCODE_HOME"]}]});
  for (const patch of [{steps:[]},{expect:[]},{steps:[{waitFor:{unknown:{}}}]},
    {steps:[{say:"a",tap:{text:"b"}}]},{steps:[{notification:{tap:"Send",dismiss:"Send"}}]},{steps:[{clock:"yesterday"}]},{steps:[{clock:"25:00"}]},{steps:[{clock:""}]},{steps:[{adb:["-s","usb","shell"]}]},
    {steps:[{adb:["shell","am","start","-S"]}]},{steps:[{adb:["shell","input","x; reboot"]}]},
    {expect:[{model:{chat:-1}}]},{expect:[{device:{}}]},{expect:[{messenger:{what:0}}]},
    {model:[{text:"a",status:503}]},{model:[{when:"[",text:"a"}]},{web:[{host:"test",path:"["}]},
    {setup:{settings:{geminiKey:"dummy"}}},{model:[{toolCalls:[]}]},{model:[{text:"abc",times:0}]}])
    assert.throws(()=>validate({...base,...patch}));
});

test("no partial passes, unexpected calls fail unless allowed, a blocked step wins",()=>{
  assert.equal(result(base,[entry]).verdict,"passed");
  assert.equal(result(base,[{...entry,ok:false}]).verdict,"failed");
  assert.equal(result(base,[entry],[{n:2}]).verdict,"failed");
  assert.equal(result({...base,allowUnexpected:true},[entry],[{n:2}]).verdict,"passed");
  assert.equal(result(base,[entry],[],"missing step").verdict,"blocked");
  assert.equal(result(base,[{...entry,ok:false}],[],"missing step").verdict,"blocked");
  assert.equal(result(base,[{...entry,ok:false,certain:true}],[],"missing step").verdict,"failed");
  assert.equal(result({...base,expect:[...base.expect,{model:{check:1}}]},[entry]).verdict,"blocked");
});

test("matching counts all rows, compares each field, and keeps provider order",()=>{
  const row = {chat:"Papa",direction:"out",text:"hello"};
  const one = {messenger:{...row,count:1}};
  assert.ok(matches(one,[row]));
  assert.ok(!matches(one,[row,row]));
  assert.ok(!matches(one,[{...row,direction:"in"}]));
  assert.ok(matches({messenger:{direction:"out",count:0}},[]));
  assert.ok(matches({notification:{title:"Lab",present:false}},["Other"]));
  assert.ok(matches({log:{tag:"Lab",matches:"finished ok=true"}},"task finished ok=true"));
  assert.ok(!matches({device:{"volume.music":20,dnd:"off"}},{"volume.music":20}));
  const calls = [{kind:"chat",provider:"gemini",status:503},{kind:"chat",provider:"groq",status:200}];
  const e = {model:{chat:2,routes:["gemini:503","groq:200"]}};
  assert.ok(matches(e,calls));
  assert.ok(!matches(e,calls.reverse()));
  const checks = [{kind:"check"},{kind:"check"}];
  assert.ok(matches({model:{check:1}},checks,true));
  assert.ok(!matches({model:{check:1}},checks));
  assert.ok(!matches({model:{check:0}},checks,true));
});

test("parse Android speaker level and content query including punctuation",()=>{
  assert.deepEqual(music("- STREAM_MUSIC:\n  Min: 0\n  Max: 15\n  Current: 2 (speaker): 3, 40000000 (default): 8\n  Devices: speaker\n- STREAM_ALARM:\n  Max: 7"),{max:15,percent:20});
  assert.throws(()=>music("unknown format"));
  assert.deepEqual(rows("Row: 0 _id=1, chat=50617061, direction=in, text=412c20420a43, attachments=0, at=10"),
    [{_id:1,chat:"Papa",direction:"in",text:"A, B\nC",attachments:0,at:10}]);
  assert.deepEqual(rows("No result found."),[]);
  assert.throws(()=>rows("Permission denied"));
});

test("index covers every open check, with unique IDs",()=>{
  const folder = join(import.meta.dirname,"..");
  const checks = JSON.parse(readFileSync(join(folder,"checks.json")));
  const doc = readFileSync(join(folder,"../docs/TESTS-NEEDED.md"),"utf8");
  assert.equal(checks.length,doc.match(/^- \[ \] /gm).length);
  assert.equal(new Set(checks.map(c=>c.id)).size,checks.length);
  for (const c of checks) {
    assert.match(c.id,/^[a-z0-9-]+-\d\d$/);
    assert.ok(c.title && c.section && c.why && Array.isArray(c.needs) && ["emulator","person","phone"].includes(c.where));
  }
});

test("reject a non-APK before starting the emulator",()=>{
  assert.throws(()=>nativeLab(Buffer.from("not an apk")),/central directory/);
});

test("scenario files validate and reference known checks",()=>{
  const folder = join(import.meta.dirname,"..");
  const ids = new Set(JSON.parse(readFileSync(join(folder,"checks.json"))).map(c=>c.id));
  const scenarios = new Set();
  for (const file of readdirSync(join(folder,"scenarios")).filter(f=>f.endsWith(".json"))) {
    const s = validate(JSON.parse(readFileSync(join(folder,"scenarios",file))));
    assert.ok(s.checks.every(id=>ids.has(id)));
    assert.ok(!scenarios.has(s.id));
    scenarios.add(s.id);
  }
  assert.ok(scenarios.size >= 5);
});

test("release JS and Kotlin have no lab origin",{
  skip:process.env.LAB_RELEASE_APK ? false : "needs LAB_RELEASE_APK and matching release dist",
},()=>{
  assertRelease(process.env.LAB_RELEASE_APK,join(import.meta.dirname,"../../jarvis-studio-gui/dist"));
});
