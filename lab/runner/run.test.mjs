import assert from "node:assert/strict";
import test from "node:test";
import { active, notificationTap, run } from "./run.mjs";

test("Home can close the shade before Allow appears", async () => {
  const commands = [];
  let taps = 0;
  await notificationTap({
    screen: async () => [],
    shell: async (...args) => commands.push(args.at(-1)),
    async press(label, where) {
      assert.equal(label, "Allow");
      assert.ok(where({pkg:"com.android.systemui"}));
      if (commands.length === 1) throw Error("not on screen");
      taps++;
      return true;
    },
  },"Allow");
  assert.deepEqual(commands,["expand-notifications","expand-notifications","collapse"]);
  assert.equal(taps,1);
});

test("a lost tap response never repeats the approval", async () => {
  let attempts = 0;
  await assert.rejects(notificationTap({
    shell: async () => {},
    async press() {
      if (++attempts === 1) throw Error("lost response");
      return true;
    },
  },"Allow"), /lost response/);
  assert.equal(attempts,1);
});

test("a Gemini-only turn waits for fresh discovery after the key reload", async t => {
  const list = {kind:"list",provider:"gemini",status:200};
  let ready = false, loaded;
  t.mock.method(globalThis,"fetch",async url => {
    const path = url.split("/").at(-1);
    if (path === "load") loaded = ready;
    const body = path === "requests" ? (ready ? [list,list] : [list]) : {loaded:true,unexpected:[]};
    return Response.json(body);
  });
  const d = {adb:async()=>{}, frozen:async()=>""};
  const view = {configure:async () => { setTimeout(()=>{ ready = true; },30); }};
  await run({id:"keys",needs:["gemini-only"],steps:[],expect:[{model:{chat:0}}],kind:"state"},d,view);
  assert.equal(loaded,true);
});

test("opens only the JARVIS bundle and matching row before one approval", async () => {
  const taps = [];
  const pkg = "com.android.systemui";
  const screen = async () => (taps.length === 0
    ? ["JARVIS","•","now","Expand","2","Allow this step?","JARVIS finished","Expand"]
    : ["JARVIS","Collapse","Allow this step?","Press Send","Expand","JARVIS finished","Expand"]
  ).map((text,top)=>({pkg,text,top,enabled:1}));
  let misses = 0;
  await notificationTap({
    screen,
    shell: async () => 'Notification List:\nNotificationRecord(pkg=com.jarvis.app\n  actions={\n    "Allow" -> x\n  }\n  android.title=String (Allow this step?)\n  android.bigText=String (Press Send\n\nReview the message)\n  }',
    async press(label,where) {
      if (label === "Allow") {
        if (taps.length < 2) throw Error(++misses > 2 ? "still collapsed" : "not on screen");
        taps.push(label);
      } else {
        const matches = (await screen()).filter(n=>n.text === label && where(n));
        assert.equal(matches.length,1);
        taps.push(matches[0].top);
      }
      return true;
    },
  },"Allow");
  assert.deepEqual(taps,[3,4,"Allow"]);
});

const quiet = t => t.mock.method(globalThis,"fetch",async url => Response.json(url.endsWith("/requests") ? [] : {loaded:true,unexpected:[]}));

test("home ends once JARVIS's page knows it has been left", async t => {
  quiet(t);
  let looks = 0, opened;
  const d = {adb:async()=>{}, frozen:async()=>"", shell:async()=>{}, focus:async()=>"com.google.android.apps.nexuslauncher",
    open:async()=>{ opened = looks; }};
  const view = {hidden:async()=>++looks === 2};
  await run({id:"home",steps:[{app:"home"},{app:"open"}],expect:[{model:{chat:0}}],kind:"state"},d,view);
  assert.equal(opened,2);
});

test("a page that was swiped away isn't asked whether its turn is over", async t => {
  quiet(t);
  const d = {adb:async()=>{}, frozen:async()=>"", swipeAway:async()=>{}};
  const view = {say:async()=>{}, idle:async()=>{ throw Error("CDP timeout"); }};
  const entry = await run({id:"swiped",steps:[{say:"hello"},{app:"swipe"}],expect:[{model:{chat:0}}],kind:"state"},d,view);
  assert.equal(entry.verdict,"passed");
});

test("a notification can be swiped away like a person would", async t => {
  quiet(t);
  let there = true, asked;
  const d = {adb:async()=>{}, frozen:async()=>"", broadcast:async(...extras)=>{ asked = extras; there = false; },
    shell:async()=>"Notification List:\n" + (there ? "NotificationRecord(pkg=com.jarvis.app\n android.title=String (JARVIS finished)\n" : "")};
  const entry = await run({id:"dismiss",steps:[{notification:{dismiss:"JARVIS finished"}}],
    expect:[{notification:{title:"JARVIS finished",present:false}}],kind:"state"},d,{});
  assert.deepEqual(asked,["--es","dismiss","JARVIS finished"]);
  assert.equal(entry.verdict,"passed");
});

test("waits for text focus after the only tap, before sending keys", async t => {
  t.mock.method(globalThis,"fetch",async url => Response.json(url.endsWith("/requests") ? [] : {loaded:true,unexpected:[]}));
  let taps = 0, polls = 0, typed;
  const d = {adb:async()=>{}, frozen:async()=>"", focus:async()=>"com.jarvis.app",
    shell:async()=>{ typed = polls; }};
  const view = {tap:async()=>{ taps++; return {focus:async()=>++polls === 2}; }};
  const steps = [{tap:{text:"Search the docs"}},{adb:["shell","input","text","whatsapp"]}];
  await run({id:"focus",steps,expect:[{model:{chat:0}}],kind:"state"},d,view);
  assert.equal(typed,2);
  assert.equal(taps,1);
});

test("a phone with no notifications up reads as none, and an unreadable dump is still an error", () => {
  const head = "Current Notification Manager state:\n";
  assert.equal(active(head + "  mUseAttentionLight=false\n"),"");
  assert.match(active(head + "  Notification List:\n    NotificationRecord(1)\n  mUseAttentionLight=false\n"),/NotificationRecord\(1\)/);
  assert.throws(()=>active("cmd: Can't find service"),/Cannot read active/);
});
