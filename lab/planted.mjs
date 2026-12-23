// Six bugs put into a copy of the app on purpose, to check that the lab notices.
//   node lab/planted.mjs plant            edits the working copy; only the cloud job runs this
//   node lab/planted.mjs names            the scenarios that must catch them
//   node lab/planted.mjs judge <folder>   exit 0 only when every one was caught
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const gui = resolve(import.meta.dirname,"../jarvis-studio-gui");
const kotlin = "src-tauri/tauri-plugin-phone/android/src/main/java/";
const bugs = [
  {
    bug:"Cancel on the send card sends the message, and JARVIS says it didn't",
    caughtBy:"cancel-text-to-papa", file:"src/brain/tools/handlers/comms.ts",
    from:'router.answer(decisionId, approved(decision) ? "send" : "cancel")', to:'router.answer(decisionId, "send")',
  },
  {
    bug:"A phone task takes a risky step without asking",
    caughtBy:"cancel-last-step", file:kotlin + "OperatorCore.kt",
    from:'if (policy.risk == "R2" || policy.risk == "R3") {\n                // JARVIS\'s UI', to:'if (policy.risk == "R3") {\n                // JARVIS\'s UI',
  },
  {
    bug:"Do Not Disturb is reported off while it's still on",
    caughtBy:"dnd-off", file:kotlin + "DirectActions.kt",
    from:"        val reached = synchronized(DndRule.lock) {", to:'        if (!on) return res(true, "Do Not Disturb is off.")\n        val reached = synchronized(DndRule.lock) {',
  },
  {
    bug:"Do Not Disturb turned off outside JARVIS comes back after a restart",
    caughtBy:"dnd-off-by-hand-restart", file:kotlin + "DndRule.kt",
    from:"if (status != NotificationManager.AUTOMATIC_RULE_STATUS_DEACTIVATED) return", to:"if (status != -2) return",
  },
  {
    bug:"The volume is set to half of what was asked, and reported as done",
    caughtBy:"direct-volume", file:kotlin + "PhonePlugin.kt",
    from:"val vol = (level * max / 100.0).toInt().coerceIn(0, max)", to:"val vol = (level * max / 200.0).toInt().coerceIn(0, max)",
  },
  {
    bug:"An overloaded model ends the turn instead of falling back",
    caughtBy:"gemini-fallback", file:"src/brain/ask.ts",
    from:"if (!isRetryable(err)) throw err;", to:"if (!isRetryable(err) || (err instanceof ProviderError && err.status === 503)) throw err;",
  },
];

const [what,folder] = process.argv.slice(2);
if (what === "plant") {
  for (const {file,from,to} of bugs) {
    const path = join(gui,file), text = readFileSync(path,"utf8").replaceAll("\r\n","\n");
    if (text.split(from).length !== 2) throw Error("The code moved, so this bug can't be planted: " + file);
    writeFileSync(path,text.replace(from,()=>to));
  }
  console.log(bugs.length + " bugs planted");
} else if (what === "names") console.log(bugs.map(b=>b.caughtBy).join(" "));
else if (what === "judge") {
  const found = new Map(readdirSync(resolve(folder),{recursive:true}).filter(f=>/latest\.json$/.test(f))
    .flatMap(f=>JSON.parse(readFileSync(join(folder,f),"utf8")).scenarios).map(s=>[s.id,s]));
  console.log("## Planted bugs\n\n| Bug | Scenario | Caught | How |\n|---|---|---|---|");
  for (const {bug,caughtBy} of bugs) {
    const s = found.get(caughtBy);
    // "blocked" isn't a catch: the lab has to say JARVIS did the wrong thing.
    const caught = s?.verdict === "failed";
    if (!caught) process.exitCode = 1;
    console.log(`| ${bug} | ${caughtBy} | ${caught ? "yes" : "**no**"} | ${(s?.failures.join(" · ") ?? "did not run").replaceAll("|","\\|").slice(0,300)} |`);
  }
} else throw Error("plant, names or judge");
