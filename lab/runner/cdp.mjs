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
        async evaluate(fn, arg) {
          const response = await call("Runtime.evaluate", {
            expression:"(" + fn + ")(" + JSON.stringify(arg) + ")", returnByValue:true, awaitPromise:true, userGesture:true,
          });
          if (response.exceptionDetails) throw Error("WebView evaluation failed in " + (fn.name || "page"));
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
    for (const [name,value] of [["geminiKey","lab-gemini-1"],["groqKey","lab-groq-1"]]) {
      if (!(await store.invoke("plugin:phone|config_secret_set",{name,value})).ok ||
          (await store.invoke("plugin:phone|config_secret_get",{name})).value !== value) return false;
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
  if (!input?.getClientRects().length || input.disabled || document.querySelector(".perm-dialog")) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,text);
  input.dispatchEvent(new Event("input",{bubbles:true}));
  if (!input.form.querySelector(".ph-go--send")) return false;
  input.form.requestSubmit();
  return true;
}

function tap(text) {
  const container = document.querySelector(".perm-dialog") || document;
  const buttons = [...container.querySelectorAll("button,[role=button]")].filter(b =>
    b.getClientRects().length && !b.disabled && b.textContent.trim() === text);
  if (buttons.length !== 1) return false;
  buttons[0].click();
  return true;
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
    const page = await until("debug JARVIS WebView",async () => {
      const list = await (await fetch("http://"+base+"/json/list",{signal:AbortSignal.timeout(2000)})).json();
      return list.find(p=>p.type === "page" && /^https?:\/\/tauri\.localhost\/(?:index\.html)?(?:[?#]|$)/.test(p.url));
    },45000);
    client = await connect("ws://"+base+new URL(page.webSocketDebuggerUrl).pathname);
    const js = client.evaluate;
    await until("JARVIS home",()=>js(ready),45000);
    await until("accessibility service",()=>js(async () =>
      (await window.__TAURI_INTERNALS__.invoke("plugin:phone|observe",{})).ready));
    return {
      close,
      async configure(settings, keys = false) {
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
      tap: text => until("button " + text,()=>js(tap,text)),
      text: () => js(()=>document.body.innerText),
      reply: () => js(()=>document.querySelector(".ph-a[aria-live]")?.innerText ?? ""),
      idle: () => js(()=>!document.querySelector(".ph-wait,.perm-dialog") && !!document.querySelector(".ph--answer")),
    };
  } catch (err) { await close(); throw err; }
}
