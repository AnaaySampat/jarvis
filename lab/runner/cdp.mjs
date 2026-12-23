import { until } from "./android.mjs";

function connect(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let id = 0;
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    pending.get(msg.id)?.(msg);
  };
  socket.onclose = () => {
    for (const finish of pending.values()) finish({error:{message:"WebView disconnected"}});
  };
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(Error("CDP timeout " + method));
      }, 15000);
      pending.set(key, ({error,result}) => {
        pending.delete(key);
        clearTimeout(timer);
        if (error) reject(Error(error.message));
        else resolve(result);
      });
      socket.send(JSON.stringify({id:key,method,params}));
    });
  }
  return new Promise((resolve,reject) => {
    const timeout = setTimeout(() => {socket.close(); reject(Error("WebView handshake timeout"));},5000);
    socket.onerror = () => { clearTimeout(timeout); reject(Error("WebView connection failed")); };
    socket.onopen = () => {
      clearTimeout(timeout);
      resolve({
        close: () => socket.close(),
        touch: (type, points) => call("Input.dispatchTouchEvent",{type,touchPoints:points}),
        async evaluate(fn, arg) {
          const response = await call("Runtime.evaluate", {
            expression:"(" + fn + ")(" + JSON.stringify(arg) + ")", returnByValue:true, awaitPromise:true, userGesture:true,
          });
          if (response.exceptionDetails) throw Error("WebView evaluation failed in " + (fn.name || "page") + ": " +
            (response.exceptionDetails.exception?.description ?? response.exceptionDetails.text).split("\n")[0]);
          return response.result.value;
        },
      });
    };
  });
}

function ready() {
  return !!(window.__TAURI_INTERNALS__?.invoke && document.querySelector("form.ph-field input[aria-label='Ask JARVIS']"));
}

async function networkMarker() {
  const sources = new Set([...document.scripts].map(s=>s.src).concat(performance.getEntriesByType("resource").map(r=>r.name)));
  for (const url of sources) {
    if (!url.startsWith(location.origin + "/") || !/\.js(?:\?|$)/.test(url)) continue;
    if ((await (await fetch(url)).text()).includes("127.0.0.1:8787")) return true;
  }
  return false;
}

async function seed({settings, keys}) {
  const store = window.__TAURI_INTERNALS__;
  if (keys) {
    for (const [name,value] of Object.entries(keys)) {
      if (!(await store.invoke("plugin:phone|" + (value ? "config_secret_set" : "config_secret_delete"),{name,value})).ok ||
          ((await store.invoke("plugin:phone|config_secret_get",{name})).value ?? "") !== value) return false;
    }
  }
  const key = "jarvis.android.config.v1";
  localStorage.setItem(key,JSON.stringify({...JSON.parse(localStorage.getItem(key) || "{}"), ...settings}));
  localStorage.setItem("jarvis.explore-local.v1","true");
  window.__labReload = true;
  setTimeout(()=>location.reload(), 50);
  return true;
}

function submit(text) {
  const input = document.querySelector("form.ph-field input[aria-label='Ask JARVIS']");
  if (!input?.getClientRects().length || input.disabled || document.querySelector("[role=alertdialog]")) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,text);
  input.dispatchEvent(new Event("input",{bubbles:true}));
  if (!input.form.querySelector(".ph-go--send")) return false;
  input.form.requestSubmit();
  return true;
}

// One function, since the page gets its source text. What a person can see or press: not what a
// closed panel still holds, and not a button with something else on top of it.
export function look({op, text}) {
  const shown = el => el.checkVisibility({visibilityProperty:true,opacityProperty:true}) && !el.closest("[inert],[aria-hidden=true]");
  const flat = s => (s ?? "").replace(/\s+/g," ").trim();
  const words = el => {
    // A `display: contents` wrapper has no box of its own to be visible.
    if (!shown(el) && (getComputedStyle(el).display !== "contents" || el.closest("[inert],[aria-hidden=true]"))) return "";
    let out = "";
    for (const n of el.childNodes) {
      if (n.nodeType === 3) out += n.data.replace(/\s+/g," ");
      else if (n.nodeType !== 1) continue;
      else if (n.tagName === "BR") out += "\n";
      else {
        const inner = words(n);
        if (inner) out += /^(inline|contents)/.test(getComputedStyle(n).display) ? inner : "\n" + inner + "\n";
      }
    }
    return out;
  };
  const text_ = () => words(document.body).replace(/[ \t]*\n\s*/g,"\n").trim();
  if (op === "text") return text_();
  const controls = [...document.querySelectorAll("button,a[href],summary,label,input,textarea,select,form," +
    "[role=button],[role=tab],[role=switch],[role=menuitem],[role=option],[role=checkbox],[role=radio]")].filter(shown);
  const name = el => flat(el.getAttribute("aria-label")) ||
    flat((el.getAttribute("aria-labelledby") ?? "").split(" ").map(id=>document.getElementById(id)?.textContent).join(" ")) ||
    flat(el.labels?.[0]?.textContent) || flat(el.textContent) || flat(el.placeholder) || flat(el.title);
  // Where a finger would land, and what it would land on.
  const spot = el => {
    const r = el.getBoundingClientRect(), x = r.left + r.width/2, y = r.top + r.height/2;
    const top = document.elementFromPoint(x,y);
    return {x, y, inside:r.left >= -1 && r.top >= -1 && r.right <= innerWidth+1 && r.bottom <= innerHeight+1,
      hit:!!top && (el.contains(top) || top.contains(el) && top.matches("label,button")), top};
  };
  if (op === "dump") return controls.map(el => {
    const at = spot(el);
    const bits = [el.tagName.toLowerCase(), 'class="' + el.className + '"'];
    if (el.getAttribute("aria-label")) bits.push('aria-label="' + el.getAttribute("aria-label") + '"');
    for (const k of ["aria-checked","aria-selected","aria-expanded","aria-disabled"]) if (el.hasAttribute(k)) bits.push(k + "=" + el.getAttribute(k));
    if ("value" in el && el.type !== "password" && el.tagName !== "BUTTON") bits.push('value="' + el.value + '"');
    if (el === document.activeElement) bits.push("focused");
    if (el.type === "checkbox") bits.push("checked=" + el.checked);
    if (el.placeholder) bits.push('placeholder="' + el.placeholder + '"');
    if (el.disabled) bits.push("disabled");
    if (!at.inside) bits.push("clipped"); else if (!at.hit) bits.push("occluded");
    return "<" + bits.join(" ") + ">" + (el.tagName === "FORM" ? "" : flat(el.textContent)) + "</" + el.tagName.toLowerCase() + ">";
  }).join("\n") + "\n" + text_();
  const free = controls.filter(el=>el.tagName !== "FORM");
  // Its name, all its words, one line of a row that has a title and a description, or the start of a
  // longer name ("Open menu, new reply").
  text = flat(text);
  const found = [el=>name(el) === text, el=>el.placeholder && flat(el.placeholder) === text, el=>flat(el.textContent) === text,
    el=>[...el.querySelectorAll("*")].some(x=>flat(x.textContent) === text),
    el=>name(el).startsWith(text + ", ") || name(el).startsWith(text + ": ")].map(is=>free.filter(is)).find(l=>l.length) ?? [];
  if (op === "focused") return found.includes(document.activeElement);
  if (!found.length) return {why:"no such button"};
  const live = found.filter(el=>!el.disabled && el.getAttribute("aria-disabled") !== "true");
  if (!live.length) return {why:"it's switched off"};
  for (const el of live) {
    const at = spot(el);
    if (!at.inside || !at.hit) el.scrollIntoView({block:"center",behavior:"instant"});
  }
  const open = live.map(el=>({el,...spot(el)})).filter(s=>s.hit);
  if (!open.length) return {why:"covered by <" + spot(live[0]).top?.tagName + " " + spot(live[0]).top?.className + ">"};
  // A label and its input are one control to a finger.
  const first = open[0];
  if (open.some(s=>s.el !== first.el && !s.el.contains(first.el) && !first.el.contains(s.el) && first.el.control !== s.el && s.el.control !== first.el))
    return {why:open.length + " buttons say that"};
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
    const now = spot(first.el);
    if (!now.hit || now.x !== first.x || now.y !== first.y || !shown(first.el) || first.el.disabled ||
        first.el.getAttribute("aria-disabled") === "true") return resolve({why:"control still moving or covered"});
    const field = first.el.tagName === "TEXTAREA" ||
      first.el.tagName === "INPUT" && /^(text|email|password|search|tel|url|number)$/.test(first.el.type);
    // press() asks whether this came. Chrome sends it only for a finished tap, and before the
    // click, so before a list or a reload can take over.
    globalThis.__labTaps = 0;
    // -1: the page moved under the finger and the tap came down on nothing that can be pressed.
    globalThis.addEventListener("mousedown",e=>{
      globalThis.__labTaps = first.el.contains(e.target) || e.target.closest?.("button,a,summary,label,input,textarea,select,[role]") ? 1 : -1;
    },{capture:true,once:true});
    resolve({x:first.x,y:first.y,...(field && {field:true})});
  })));
}

function landed() {
  const end = Date.now() + 1000;
  return new Promise(resolve => {
    const check = () => globalThis.__labTaps !== 0 ? resolve(globalThis.__labTaps !== -1) : Date.now() > end ? resolve(false) : setTimeout(check,50);
    check();
  });
}

/** One finger, down and up. A press that may have landed is never repeated: what comes next
 *  will show. One the page took for no tap pressed nothing (Chrome drops a tap made while the page
 *  scrolls, or as the app comes back), so it is an error and the step tries again. */
export async function press(client, at, text) {
  await client.touch("touchStart",[at]).then(()=>client.touch("touchEnd",[]))
    .catch(e=>console.error("Pressed " + text + " once: " + e.message));
  if (!await client.evaluate(landed).catch(()=>true)) throw Error("the press on " + text + " did nothing");
}

export async function webview(device) {
  const pid = await until("JARVIS process", async () => (await device.shell("pidof","com.jarvis.app")).split(" ")[0]);
  if (!/^\d+$/.test(pid)) throw Error("Missing JARVIS pid");
  const port = await device.adb("forward","tcp:0","localabstract:webview_devtools_remote_"+pid);
  let client;
  const close = async () => {
    client?.close();
    await device.adb("forward","--remove","tcp:"+port);
  };
  try {
    const base = "127.0.0.1:"+port;
    client = await until("debug JARVIS WebView",async () => {
      const list = await (await fetch("http://"+base+"/json/list",{signal:AbortSignal.timeout(2000)})).json();
      const page = list.find(p=>p.type === "page" && /^https?:\/\/tauri\.localhost\/(?:index\.html)?(?:[?#]|$)/.test(p.url));
      return page && connect("ws://"+base+new URL(page.webSocketDebuggerUrl).pathname);
    },45000);
    const js = client.evaluate;
    await until("JARVIS home",()=>js(ready),45000);
    await until("accessibility service",()=>js(async () =>
      (await window.__TAURI_INTERNALS__.invoke("plugin:phone|observe",{})).ready));
    return {
      close,
      /** `keys` are the dummies to store, or true for both providers'. */
      async configure(settings, keys = false) {
        if (keys === true) keys = {geminiKey:"lab-gemini-1",groqKey:"lab-groq-1"};
        if (keys && !await js(networkMarker)) throw Error("Missing JS lab rewrite in debug WebView");
        if (!await js(seed,{settings,keys})) throw Error("Unable to store dummy keys");
        await until("WebView reload",()=>js(()=>!window.__labReload && document.readyState === "complete"));
        await until("JARVIS home",()=>js(ready));
      },
      async say(text) {
        const before = await js(()=>document.querySelectorAll(".ph-q").length);
        if (!await js(submit,text)) throw Error("Could not submit request");
        await until("submitted turn",()=>js(({text,before})=>{
          const qs = document.querySelectorAll(".ph-q");
          return qs.length > before && qs[qs.length-1].innerText.trim() === text;
        },{text,before}));
      },
      /** Presses the control with this name. Throws the reason it can't. */
      async tap(text) {
        const {why, field, ...at} = await js(look,{op:"tap",text});
        if (why) throw Error(why);
        await press(client,at,text);
        return field ? {focus:()=>js(look,{op:"focused",text})} : true;
      },
      /** Back out of JARVIS's own pages to its home, one page at a time, as the arrow does. */
      async out() {
        await until("JARVIS home",async () => {
          const way = await js(()=>[...document.querySelectorAll(".sp[aria-modal]")].at(-1)?.querySelector(".sp-back,.sp-close")?.getAttribute("aria-label") ?? "");
          if (way) await this.tap(way);
          return !way;
        });
      },
      text: () => js(look,{op:"text"}),
      dump: () => js(look,{op:"dump"}),
      storage: () => js(()=>Object.entries(localStorage).map(([k,v])=>k + "=" + v).join("\n")),
      hidden: () => js(()=>document.visibilityState !== "visible"),
      reply: () => js(()=>document.querySelector(".ph-a[aria-live]")?.innerText ?? ""),
      idle: () => js(()=>!document.querySelector(".ph-wait,[role=alertdialog]") && 
        (!!document.querySelector(".ph--answer") || !document.querySelector(".ph-q"))),
    };
  } catch (err) { await close(); throw err; }
}
