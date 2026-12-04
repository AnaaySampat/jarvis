/* talk.js — the bar at the bottom: type or say something to this page. It's a web page,
   not the app, so it only does page things (fly to a section, draw an icon, change colour,
   dance, stop, light up) and says plainly when something needs the app. Speech goes
   through the browser's own recognition where there is one; on a computer the sphere also
   follows the microphone's level, which is measured in the browser and goes nowhere. */
import { director } from "./scene.js";

const bar = document.getElementById("bar");
const ask = document.getElementById("ask");
const orb = document.getElementById("orb");
const heard = document.getElementById("heard");
const answer = document.getElementById("reply");
const flash = document.querySelector(".flash");
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const COLOURS = {
  red: "#ff4757",
  purple: "#a07cff",
  violet: "#a07cff",
  green: "#3ecf8e",
  gold: "#f5a524",
  yellow: "#ffd166",
  orange: "#ff8f4c",
  pink: "#ff6fa8",
  blue: "#5b8cff",
  white: "#eafcff",
  cyan: null,
  normal: null,
};
const go = (go, say) => ({ go, say });

// First match wins. Each answer is honest about being the website, not the app.
const SKILLS = [
  [/\b(stop|cancel|halt|freeze|enough)\b/, { mood: ["stop", 4000], say: "Stopped. In the app, a red STOP button does this over any app." }],
  [/\b(flash ?light|torch)\b/, { glyph: "torch", flash: true, say: "A web page can't reach your flashlight, so I lit up instead." }],
  [/\b(alarm|timer|wake me|remind)/, { glyph: "clock", say: "The app sets that. From here I can only draw you a clock." }],
  [/what('?s| is) on (my|the) tv/, go("#tv-h", "The app would look at your TV's screen and tell you. I can't see it from here.")],
  [/\b(play|music|songs?|lofi|spotify|dance)\b/, { glyph: "note", mood: ["dance", 8000], say: "The app would put it on. I'll just dance." }],
  [/\b(message|text|whatsapp|call|email)\b/, { glyph: "chat", say: "The app sends that, once you confirm it on screen." }],
  [/\bremember\b/, { say: "The app remembers that and syncs it to a paired PC. I forget everything when you close the tab." }],
  [
    new RegExp(`\\b(${Object.keys(COLOURS).join("|")})\\b`),
    ([, c]) => ({ tint: COLOURS[c], say: COLOURS[c] ? `${c[0].toUpperCase()}${c.slice(1)} it is.` : "Back to cyan." }),
  ],
  [/\b(tv|television|telly|netflix|youtube)\b/, go("#tv-h", "Here's what it does with your TV.")],
  [/\b(pc|computer|windows|laptop|desktop)\b/, go("#pc-h", "Here's the PC part.")],
  [/\b(download|install|apk|get (it|started)|set ?up)\b/, go("#start-h", "Four steps, and the download button.")],
  [/\b(phone|apps?|android)\b/, go("#phone-h", "Here's what it does on your phone.")],
  [/\b(agents?|specialists?|research)\b/, go("#agents-h", "Eight specialists. Pick one in chat or type its handle.")],
  [/\b(source|github|code|open source|licen[cs]e)\b/, go(".foot", "It's all on GitHub, MIT licensed.")],
  [/\b(help|examples?|what can (you|i)|what (should|do) i say)\b/, go("#say-h", "Try: show me the TV, play some music, or make it purple.")],
  [/\b(top|back|start over|sphere|orb)\b/, go("#top", "Back to the top.")],
  [/\b(who|what) are you\b/, { say: "I'm the JARVIS website. The real one lives in an Android app." }],
  [/^(hi|hello|hey|yo|hiya)?$/, { say: "Hi. I'm only the website, but ask for the phone, the PC or the TV and I'll show you." }],
];
const FALLBACK = { say: "That one's for the app. Here I can show you the phone, PC or TV parts, play music or change colour." };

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

function act(a) {
  if (a.glyph) {
    director.glyph = a.glyph;
    later("glyph", 6000, () => {
      director.glyph = null;
      director.poke();
    });
  }
  if (a.mood) {
    director.mood = a.mood[0];
    later("mood", a.mood[1], () => {
      director.mood = null;
      director.poke();
    });
  }
  if ("tint" in a) director.tint = a.tint;
  if (a.flash) {
    flash.classList.remove("on");
    void flash.offsetWidth; // restart the animation
    flash.classList.add("on");
  }
  if (a.go) {
    const el = document.querySelector(a.go);
    (el.closest("section") ?? el).scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
  }
  director.poke();
}

function speak(text, keepMood) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  if (!keepMood) {
    u.onstart = () => (director.mood = "speaking");
    u.onend = u.onerror = () => {
      if (director.mood === "speaking") director.mood = null;
      director.poke();
    };
  }
  speechSynthesis.speak(u);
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
  show(said, a.say);
  act(a);
  if (spoken) speak(a.say, !!a.mood);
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
      director.level = director.level * 0.6 + Math.sqrt(sum / buf.length) * 0.4;
      bar.style.setProperty("--lvl", Math.min(director.level * 6, 1).toFixed(3));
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
  director.level = 0;
  bar.style.removeProperty("--lvl");
}

function listen() {
  rec = new SR();
  rec.lang = navigator.language?.startsWith("en") ? navigator.language : "en-US";
  rec.interimResults = true;
  let said = "",
    error = "";
  rec.onstart = () => {
    director.mood = "listening";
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
    if (director.mood === "listening") director.mood = null;
    bar.classList.remove("listening");
    label();
    director.poke();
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
orb.addEventListener("click", () => {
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

// On phones and short windows the bar waits until the Download button has scrolled away (CSS).
const ctas = document.querySelector(".hero .ctas");
if (ctas && "IntersectionObserver" in window) {
  new IntersectionObserver(([e]) => document.documentElement.classList.toggle("cta-in", e.isIntersecting)).observe(ctas);
}
