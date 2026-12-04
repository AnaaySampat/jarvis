/* talk.js — the bar at the bottom: type or say something to this page. It's a web page,
   not the app, so it only does page things (run a demo, fly to a section, turn the lights
   down, change colour) and says plainly when something needs the app. Speech goes
   through the browser's own recognition where there is one; on a computer the phone's
   sphere also follows the microphone's level, which is measured in the browser and goes
   nowhere. */
import { stage, live } from "./stage.js";

const html = document.documentElement;
const bar = document.getElementById("bar");
const ask = document.getElementById("ask");
const orb = document.getElementById("orb");
const heard = document.getElementById("heard");
const answer = document.getElementById("reply");
const torch = document.querySelector(".torch");
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

// [fill, text on it]; dark fills take paper-coloured text.
const COLOURS = {
  red: ["#e03131", "#fff"],
  purple: ["#7048e8", "#fff"],
  violet: ["#7048e8", "#fff"],
  green: ["#2f9e44", "#fff"],
  gold: ["#f0b400", "#16140f"],
  yellow: ["#ffd43b", "#16140f"],
  pink: ["#f06595", "#16140f"],
  blue: ["#1c7ed6", "#fff"],
  cyan: ["#22b8cf", "#16140f"],
  orange: null,
  normal: null,
};
const go = (go, say) => ({ go, say });

// First match wins. Each answer is honest about being the website, not the app.
const SKILLS = [
  [/\b(stop|cancel|halt|freeze|enough)\b/, { stop: true, say: "Stopped. In the app, the red STOP button does this over any app." }],
  [/\b(flash ?light|torch|lights?)\b/, { torch: true }],
  [/\b(alarm|timer|wake me|remind)/, { say: "The app sets that, and tells you if Android didn't confirm it. From here I can't." }],
  [/what('?s| is) on (my|the) tv/, { play: "tv", say: "The app would look at your TV's screen and tell you. Here's the TV part instead." }],
  [/\b(play|music|songs?|lofi|spotify)\b/, { play: "lofi", say: "Here's the app doing that, recreated in the page." }],
  [/\b(message|text|whatsapp|call|email)\b/, go("#phone-h", "The app sends that, once you confirm it on screen.")],
  [/\bremember\b/, { say: "The app remembers that and syncs it to a paired PC. I forget everything when you close the tab." }],
  [
    new RegExp(`\\b(${Object.keys(COLOURS).join("|")})\\b`),
    ([, c]) => ({ accent: COLOURS[c], say: COLOURS[c] ? `${c[0].toUpperCase()}${c.slice(1)} it is.` : "Back to orange." }),
  ],
  [/\b(tv|television|telly|netflix|youtube)\b/, { play: "tv", say: "Here's what it does with your TV." }],
  [/\b(pc|computer|windows|laptop|desktop|notes|shopping)\b/, { play: "pc", say: "Here's the PC part." }],
  [/\b(download|install|apk|get (it|started)|set ?up)\b/, go("#start-h", "Four steps, and the download button.")],
  [/\b(phone|apps?|android)\b/, { play: "lofi", say: "Here's what it does on your phone." }],
  [/\b(agents?|specialists?|research)\b/, go("#agents-h", "Eight specialists. Pick one in chat or type its handle.")],
  [/\b(source|github|code|open source|licen[cs]e)\b/, go(".foot", "It's all on GitHub, MIT licensed.")],
  [/\b(help|examples?|what can (you|i)|what (should|do) i say)\b/, go("#say-h", "Try: show me the TV, play some music, or make it purple.")],
  [/\b(top|back|start over|sphere|orb)\b/, { play: "hero", say: "Back to the top." }],
  [/\b(who|what) are you\b/, { say: "I'm the JARVIS website. The real one lives in an Android app." }],
  [/^(hi|hello|hey|yo|hiya)?$/, { say: "Hi. I'm only the website, but ask for the phone, the PC or the TV and I'll show you." }],
];
const FALLBACK = { say: "That one's for the app. Here I can show you the phone, PC or TV parts, turn the lights down or change colour." };

const timers = {};
const later = (key, ms, fn) => {
  clearTimeout(timers[key]);
  timers[key] = setTimeout(fn, ms);
};

function show(said, reply, note) {
  heard.textContent = said;
  answer.textContent = reply;
  if (note) answer.append(Object.assign(document.createElement("small"), { textContent: note }));
  bar.classList.add("open");
  later("bubble", 9000, () => !rec && bar.classList.remove("open"));
}

function lightsDown() {
  html.classList.add("torch-on");
  stage.lights("torch", true);
  later("torch", 7000, lightsUp);
}
function lightsUp() {
  clearTimeout(timers.torch);
  html.classList.remove("torch-on");
  stage.lights("torch", false);
}

function act(a) {
  if (a.stop) {
    stage.stop();
    lightsUp();
  }
  if (a.torch) {
    // In the room, the phone on the set turns its torch on; past it, the page gets a torch.
    if (stage.inTour) stage.play("hero");
    else lightsDown();
  }
  if (a.play) stage.play(a.play);
  if ("accent" in a) {
    if (a.accent) {
      html.style.setProperty("--accent", a.accent[0]);
      html.style.setProperty("--on-accent", a.accent[1]);
    } else {
      html.style.removeProperty("--accent");
      html.style.removeProperty("--on-accent");
    }
  }
  if (a.go) {
    const el = document.querySelector(a.go);
    (el.closest("section, footer") ?? el).scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  }
}

function speak(text) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

function route(said, spoken) {
  const text = said
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/^\W*((hey|ok|okay|hi)\W+)?jarvis\b\W*/, "")
    .replace(/[.!?,\s]+$/, "")
    .trim();
  let a = FALLBACK;
  for (const [re, then] of SKILLS) {
    const m = text.match(re);
    if (m) {
      a = typeof then === "function" ? then(m) : then;
      break;
    }
  }
  if (a.torch)
    a = {
      ...a,
      say: stage.inTour
        ? "Here's the phone doing it. A web page can't reach your real flashlight."
        : "A web page can't reach your flashlight, so I turned the lights down and gave you a torch.",
    };
  show(said, a.say);
  act(a);
  if (spoken) speak(a.say);
}

/* ---------- speech ---------- */

let rec = null,
  mic = null,
  warned = false;

// The microphone's level drives the sphere. Computers only: on a phone a second capture
// can starve the recogniser, so there the sphere just shows it's listening.
async function meter() {
  if (!matchMedia("(pointer: fine)").matches || !navigator.mediaDevices?.getUserMedia) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!rec) return stream.getTracks().forEach((t) => t.stop()); // it ended while we asked
    const ctx = new AudioContext(),
      an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    mic = { stream, ctx, raf: 0 };
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      live.level = live.level * 0.6 + Math.sqrt(sum / buf.length) * 0.4;
      bar.style.setProperty("--lvl", Math.min(live.level * 6, 1).toFixed(3));
      mic.raf = requestAnimationFrame(tick);
    };
    tick();
  } catch {
    // No level then; recognition reports its own errors.
  }
}

function unmeter() {
  if (mic) {
    cancelAnimationFrame(mic.raf);
    mic.stream.getTracks().forEach((t) => t.stop());
    mic.ctx.close();
    mic = null;
  }
  live.level = 0;
  bar.style.removeProperty("--lvl");
}

function listen() {
  rec = new SR();
  rec.lang = navigator.language?.startsWith("en") ? navigator.language : "en-US";
  rec.interimResults = true;
  let said = "",
    error = "";
  rec.onstart = () => {
    stage.hearing = true;
    bar.classList.add("listening");
    show(
      "",
      "Listening…",
      warned ? "" : "Your browser's speech service turns this into text, and may go online to do it. This page keeps nothing.",
    );
    warned = true;
    meter();
  };
  rec.onresult = (e) => {
    said = Array.from(e.results, (r) => r[0].transcript).join("");
    heard.textContent = said;
  };
  rec.onerror = (e) => (error = e.error);
  rec.onend = () => {
    rec = null;
    unmeter();
    stage.hearing = false;
    bar.classList.remove("listening");
    label();
    if (said.trim()) route(said, true);
    else if (error === "not-allowed" || error === "service-not-allowed") show("", "The microphone is blocked here. You can type instead.");
    else if (error === "network") show("", "Speech needs a connection here. You can type instead.");
    else show("", "I didn't catch that. Tap the orb and try again, or type.");
  };
  try {
    rec.start();
    show("", "Waiting for the microphone…"); // the permission prompt can take a while
  } catch {
    rec = null;
    show("", "Speech isn't available here. You can type instead.");
  }
}

/* ---------- wiring ---------- */

const label = () => {
  const talk = SR && !ask.value.trim();
  orb.setAttribute("aria-label", talk ? (rec ? "Stop listening" : "Talk to this page") : "Send");
  bar.classList.toggle("typing", !talk);
};
if (SR) ask.placeholder = "Ask this page, or tap the orb to talk";
label();

ask.addEventListener("input", label);
bar.addEventListener("submit", (e) => {
  e.preventDefault();
  const said = ask.value.trim();
  if (!said) return;
  ask.value = "";
  label();
  if (matchMedia("(pointer: coarse)").matches) ask.blur(); // let the keyboard go so the page shows
  route(said, false);
});
// The bar folds into its orb where it would cover text: on phones, and on computers once
// the tour is over. Tapping the folded orb opens it.
const folds = () => matchMedia("(max-width: 899px)").matches || !html.classList.contains("night");
new MutationObserver(() => bar.classList.toggle("folded", folds())).observe(html, { attributes: true, attributeFilter: ["class"] });
bar.classList.toggle("folded", folds());

orb.addEventListener("click", () => {
  if (bar.classList.contains("folded") && !bar.matches(":focus-within, .open, .listening")) {
    ask.focus();
    return;
  }
  if (ask.value.trim()) bar.requestSubmit();
  else if (!SR) ask.focus();
  else if (rec) rec.stop();
  else listen();
  label();
});
bar.addEventListener("keydown", (e) => {
  if (e.key === "Escape") bar.classList.remove("open");
});
// The suggestion chips, and the example lines in each chapter, ask the page for you.
document.addEventListener("click", (e) => {
  const b = e.target.closest?.(".chips button, .said button");
  if (b) route(b.textContent, false);
});
// The torch follows the pointer.
addEventListener("pointermove", (e) => {
  torch.style.setProperty("--fx", `${e.clientX}px`);
  torch.style.setProperty("--fy", `${e.clientY}px`);
});

// On phones and short windows the bar waits until the Download button has scrolled away (CSS).
const ctas = document.querySelector(".hero .ctas");
if (ctas && "IntersectionObserver" in window) {
  new IntersectionObserver(([e]) => html.classList.toggle("cta-in", e.isIntersecting)).observe(ctas);
}
