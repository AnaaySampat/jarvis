import assert from "node:assert/strict";
import test from "node:test";
import { look, press } from "./cdp.mjs";

test("a press that did nothing is an error to try again, and one that may have landed is never repeated", async () => {
  const client = got => {
    const sent = [];
    return {sent,touch:async type=>{sent.push(type);},evaluate:async()=>{
      if (got instanceof Error) throw got;
      return got;
    }};
  };
  const at = {x:1,y:2};
  await assert.rejects(press(client(false),at,"Cancel"),/did nothing/);
  // A press that reloads the page takes the count with it.
  for (const got of [true,Error("WebView disconnected")]) {
    const c = client(got);
    await press(c,at,"Cancel");
    assert.deepEqual(c.sent,["touchStart","touchEnd"]);
  }
});

test("scrolls a covered row clear of a fixed header and checks the hit again", async () => {
  let y = 0;
  const header = {tagName:"HEADER",contains:()=>false};
  const button = {
    tagName:"BUTTON",textContent:"New chat",getAttribute:()=>null,closest:()=>null,
    checkVisibility:()=>true,contains:n=>n===button,querySelectorAll:()=>[],
    getBoundingClientRect:()=>({left:0,right:100,top:y,bottom:y+40,width:100,height:40}),
    scrollIntoView:()=>{ y = 300; },
  };
  globalThis.innerWidth = 360;
  globalThis.innerHeight = 800;
  globalThis.document = {
    getElementById:()=>null,querySelectorAll:()=>[button],
    elementFromPoint:(_,top)=>top < 100 ? header : button,
  };
  globalThis.requestAnimationFrame = fn => fn();
  let heard;
  globalThis.addEventListener = (type,fn) => { if (type === "mousedown") heard = fn; };
  try {
    assert.deepEqual(await look({op:"tap",text:"New chat"}),{x:50,y:320});
    assert.equal(globalThis.__labTaps,0);
    heard({target:button});
    assert.equal(globalThis.__labTaps,1);
    // The page moved and the tap came down beside it: no press, so the step tries again.
    await look({op:"tap",text:"New chat"});
    heard({target:{tagName:"P",closest:()=>null}});
    assert.equal(globalThis.__labTaps,-1);
    // On another button it did press something, so it isn't repeated.
    await look({op:"tap",text:"New chat"});
    heard({target:{tagName:"SPAN",closest:()=>({})}});
    assert.equal(globalThis.__labTaps,1);
    globalThis.requestAnimationFrame = fn => { y += 30; fn(); };
    assert.match((await look({op:"tap",text:"New chat"})).why ?? "",/moving/);
    globalThis.requestAnimationFrame = fn => fn();
    y = 300;
    button.tagName = "TEXTAREA";
    button.textContent = "";
    button.placeholder = "gsk_…  one per line";
    button.labels = [{textContent:"Keys"}];
    assert.deepEqual(await look({op:"tap",text:button.placeholder}),{x:50,y:320,field:true});
    assert.equal(look({op:"focused",text:button.placeholder}),false);
    document.activeElement = button;
    assert.equal(look({op:"focused",text:button.placeholder}),true);
    button.textContent = "New chat";
    document.elementFromPoint = ()=>header;
    assert.match(look({op:"tap",text:"New chat"}).why,/covered/);
  } finally {
    delete globalThis.addEventListener;
    delete globalThis.__labTaps;
    delete globalThis.requestAnimationFrame;
    delete globalThis.document;
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
  }
});
