import { script } from "../server/index.mjs";
import { clockStep } from "./android.mjs";
import { isDeepStrictEqual } from "node:util";

const states = ["messenger","device","notification","model","log"];
const counts = ["chat","operator","other","check","list","web"];
const string = v => typeof v === "string" && v.trim().length > 0;
const count = v => Number.isSafeInteger(v) && v >= 0;
const record = v => !!v && typeof v === "object" && !Array.isArray(v);
function requireThat(ok, label) {
  if (!ok) throw Error("Invalid " + label);
}
function fields(v, allowed, label) {
  requireThat(record(v) && Object.keys(v).every(k => allowed.includes(k)), label);
}
function device(v) {
  fields(v, ["volume.music","dnd"], "device setting");
  for (const [key,value] of Object.entries(v))
    requireThat(key === "dnd" ? ["off","priority","none","alarms"].includes(value) : count(value) && value <= 100, key);
}

function expectation(e) {
  fields(e, [...states,"reply","ui"], "expectation");
  const [key] = Object.keys(e);
  const v = e[key];
  requireThat(Object.keys(e).length === 1 && record(v) && Object.keys(v).length, "expectation");
  if (key === "device") return device(v);
  if (key === "model") {
    fields(v, [...counts,"routes"], "model expectation");
    for (const [k,n] of Object.entries(v))
      requireThat(k === "routes" ? Array.isArray(n) && n.length && n.every(r => /^[a-z]+:\d{3}$/.test(r)) : count(n), k);
  } else if (key === "messenger") {
    const screen = "screen" in v || "draft" in v;
    fields(v, screen ? ["screen","chat","draft","attachments"] : ["chat","direction","text","attachments","count"], key);
    for (const [k,val] of Object.entries(v))
      requireThat(["attachments","count"].includes(k) ? count(val) : k === "direction" ? ["in","out"].includes(val)
        : typeof val === "string" && (k === "draft" || k === "text" || string(val)), k);
  } else if (key === "notification") {
    fields(v, ["title","present"], key);
    requireThat(string(v.title) && (!("present" in v) || typeof v.present === "boolean"), key);
  } else if (key === "log") {
    fields(v, ["tag","matches"], key);
    requireThat(/^[\w.-]+$/.test(v.tag ?? "") && string(v.matches), key);
    new RegExp(v.matches);
  } else {
    const field = key === "reply" ? "contains" : "text";
    fields(v, [field], key);
    requireThat(string(v[field]), key);
  }
}

export function validate(s) {
  fields(s, ["id","title","checks","kind","needs","setup","model","web","steps","expect","allowUnexpected"], "scenario");
  requireThat(string(s.id) && /^[a-z0-9-]+$/.test(s.id) && string(s.title), "scenario id/title");
  requireThat(["state","ui"].includes(s.kind), "scenario kind");
  for (const k of ["checks","needs","model","web","steps","expect"]) requireThat(!(k in s) || Array.isArray(s[k]), k);
  requireThat((s.checks ?? []).every(string) && (s.needs ?? []).every(string), "checks/needs");
  requireThat(!("allowUnexpected" in s) || typeof s.allowUnexpected === "boolean", "allowUnexpected");
  const setup = s.setup ?? {};
  fields(setup, ["device","settings","contacts"], "setup");
  device(setup.device ?? {});
  requireThat(!("contacts" in setup) || typeof setup.contacts === "boolean", "contacts");
  requireThat(record(setup.settings ?? {}) && !Object.keys(setup.settings ?? {}).some(k => /key$|token|secret|password|saJson|__proto__/i.test(k)), "public settings");
  script(s);
  requireThat(s.steps?.length && s.expect?.length, "steps/expect");
  s.expect.forEach(expectation);
  if (s.kind === "state" && !s.expect.some(e => states.includes(Object.keys(e)[0]))) throw Error("Missing state expectation");
  for (const step of s.steps) {
    fields(step, ["say","tap","notification","waitFor","adb","app","clock","drift","mark","ms"], "step");
    const keys = Object.keys(step).filter(k => k !== "ms");
    const [k] = keys, v = step[k];
    requireThat(keys.length === 1 && (!("ms" in step) || (k === "waitFor" && count(step.ms) && step.ms > 0)), "step");
    if (k === "waitFor") expectation(v);
    else if (k === "tap" || k === "notification") {
      const prop = k === "tap" ? "text" : record(v) && "dismiss" in v ? "dismiss" : "tap";
      fields(v, [prop], k);
      requireThat(string(v[prop]), k);
    } else if (k === "app") requireThat(["home","back","out","swipe","open","lock","unlock","restart"].includes(v), k);
    else if (k === "clock") requireThat(string(v) && clockStep.test(v), k);
    else if (k === "drift") requireThat(["none","moved","renamed","textonly"].includes(v), k);
    else if (k === "adb") {
      // No transport switches, shell programs, command chaining or lifecycle resets.
      // "emu gsm" is the emulator's pretend phone network: someone rings, or hangs up.
      const network = Array.isArray(v) && v.length === 4 && v[0] === "emu" && v[1] === "gsm" &&
        ["call","cancel"].includes(v[2]) && /^555\d{4}$/.test(v[3]);
      requireThat(network || Array.isArray(v) && v[0] === "shell" && v.every(a => string(a) && !/[;&|<>$'"\x60\\\r\n]/.test(a)) &&
        (["input","dumpsys","content","settings","getprop"].includes(v[1]) ||
         (v[1] === "cmd" && ["media_session","notification","statusbar"].includes(v[2])) ||
         (v[1] === "am" && ["broadcast","start"].includes(v[2]) && !v.includes("-S"))), "adb step");
    } else requireThat(string(v), k);
  }
  return s;
}

/** `waiting`: model calls can come faster than anyone looks, so a wait for one is met by more. */
export function matches(e, actual, waiting = false) {
  const [[k,want]] = Object.entries(e);
  if (k === "ui") return actual.includes(want.text);
  if (k === "reply") return actual.includes(want.contains);
  if (k === "log") return new RegExp(want.matches).test(actual);
  if (k === "notification") return actual.includes(want.title) === (want.present ?? true);
  if (k === "model") return Object.entries(want).every(([key,value]) => key === "routes"
    ? JSON.stringify(actual.filter(r=>r.kind === "chat").map(r=>r.provider + ":" + r.status)) === JSON.stringify(value)
    : waiting && value ? actual.filter(r=>r.kind === key).length >= value : actual.filter(r=>r.kind === key).length === value);
  const {count, ...props} = want;
  const subset = row => Object.entries(props).every(([key,val]) => row[key] === val);
  if (k === "device") return subset(actual);
  const n = actual.filter(subset).length;
  return count == null ? n > 0 : n === count;
}

export function result(s, evidence, unexpected = [], blocked) {
  const failures = evidence.filter(e => e.ok === false).map(e => "Unmet " + JSON.stringify(e.expect));
  if (unexpected.length && !s.allowUnexpected) failures.push("Unexpected model requests " + unexpected.map(r => r.n).join(", "));
  const checked = evidence.filter(e => e.expect);
  if (!blocked && (!s.expect.length || !s.expect.every((e,i) =>
    isDeepStrictEqual(checked[i]?.expect,e) && typeof checked[i].ok === "boolean")))
    blocked = "Incomplete expectation checks";
  if (blocked) failures.push(blocked);
  return {id:s.id, checks:s.checks ?? [], verdict:blocked && !evidence.some(e => e.certain) ? "blocked" : failures.length ? "failed" : "passed", failures, evidence};
}
