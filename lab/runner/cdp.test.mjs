import assert from "node:assert/strict";
import test from "node:test";
import { look } from "./cdp.mjs";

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
  try {
    assert.deepEqual(await look({op:"tap",text:"New chat"}),{x:50,y:320});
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
    delete globalThis.requestAnimationFrame;
    delete globalThis.document;
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
  }
});
