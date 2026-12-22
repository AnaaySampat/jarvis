import { createServer } from "node:http";
import { setTimeout as pause } from "node:timers/promises";
import { read, encode, command, defaults } from "./wire.mjs";

const buckets = ["chat", "operator", "check", "other"];
const object = v => !!v && typeof v === "object" && !Array.isArray(v);
const positive = v => Number.isSafeInteger(v) && v > 0;
const status = v => Number.isInteger(v) && v >= 200 && v <= 599;
const string = v => typeof v === "string" && !!v;

function validOperator(op) {
  if (!string(op?.do)) return false;
  if (!object(op.target)) return op.do !== "tap" && op.target == null;
  return Object.keys(op.target).length > 0 && Object.entries(op.target).every(
    ([field,value]) => ["id","text","desc"].includes(field) && string(value));
}

function validReply(r, kind) {
  if (!buckets.includes(kind) || !object(r)) return false;
  if ("times" in r && r.times !== "always" && !positive(r.times)) return false;
  if ("when" in r && !string(r.when)) return false;
  const only = (...keys) => Object.keys(r).every(k=>["for","when","times",...keys].includes(k));
  if ("text" in r) return only("text","drip","cutOff") && typeof r.text === "string" &&
    (!("drip" in r) || positive(r.drip)) && (!("cutOff" in r) || r.cutOff === true);
  if ("status" in r) return only("status","retryAfter","body") && status(r.status) &&
    (!("retryAfter" in r) || (Number.isFinite(r.retryAfter) && r.retryAfter >= 0));
  if ("stallMs" in r) return only("stallMs") && positive(r.stallMs);
  if ("operator" in r) return only("operator") && kind === "operator" && validOperator(r.operator);
  return only("toolCalls") && Array.isArray(r.toolCalls) && r.toolCalls.length > 0 &&
    r.toolCalls.every(t => string(t?.name) && object(t.args));
}

export function script({model = [], web = []}) {
  if (!Array.isArray(model) || !Array.isArray(web)) throw Error("Expected model and web arrays");
  const queues = Object.fromEntries(buckets.map(k => [k, []]));
  for (const r of model) {
    const k = r?.for ?? "chat";
    if (!validReply(r,k)) throw Error("Invalid model reply for " + k);
    queues[k].push({...r, remaining: r.times === "always" ? Infinity : r.times ?? 1, re: new RegExp(r.when ?? "")});
  }
  const routes = web.map(w => {
    if (Object.keys(w).some(f=>!["host","path","body","times","status","json","text","stallMs"].includes(f)) ||
        !string(w.host) || ("path" in w && !string(w.path)) || ("body" in w && !string(w.body)) ||
        ("times" in w && !positive(w.times)) || ("stallMs" in w && !positive(w.stallMs)) || ("status" in w && !status(w.status)) ||
        ("text" in w && (typeof w.text !== "string" || "json" in w))) throw Error("Invalid web route");
    const {host, times = Infinity, path = "", body = "", ...reply} = w;
    return {host, left: times, re: new RegExp(path), sent: new RegExp(body), reply};
  });
  return {queues, routes, requests: [], unexpected: []};
}

function state({queues, unexpected, loaded}) {
  const repliesLeft = {chat: 0, operator: 0, other: 0};
  for (const [k, queue] of Object.entries(queues)) {
    const key = k === "check" ? "other" : k;
    for (const r of queue) repliesLeft[key] += r.remaining;
  }
  for (const k in repliesLeft) if (!Number.isFinite(repliesLeft[k])) repliesLeft[k] = "always";
  return {loaded: !!loaded, repliesLeft, unexpected};
}

function play(s, row, url, raw) {
  if (["web","list"].includes(row.kind)) {
    const route = s.routes.find(w => w.left > 0 && row.host === w.host && w.sent.test(raw) &&
      (w.re.test(row.path) || w.re.test(row.path + url.search)));
    if (route) route.left--;
    return route?.reply ?? defaults(row) ?? {status: 404, matched: false};
  }
  const queue = s.queues[row.kind];
  const fits = r => r.re.test(row.user) || (row.answered && r.re.test(row.answered));
  // One-time replies keep their order. A standing one ("always") with a `when` waits beside
  // them for its own words, since the call it is for can come at any moment.
  const standing = r => r.remaining === Infinity;
  let r = queue.find(r => !standing(r) || fits(r));
  if (r && !fits(r)) r = queue.find(r => standing(r) && r.when && fits(r));
  if (!r) return;
  if (--r.remaining === 0) queue.splice(queue.indexOf(r), 1);
  if (r.status || r.stallMs) return r;
  const op = r.operator && command(r.operator, row.user);
  if (op === null) return;
  return {drip: r.drip, json: encode(row.path.endsWith(":generateContent"),
    op ? {text: JSON.stringify(op)} : r, row.n)};
}

async function send(res, {status = 200, retryAfter, body, json, text, stallMs, drip}) {
  const data = body ?? text ?? json ?? {};
  res.setHeader("Content-Type", typeof data === "string" ? "text/plain; charset=utf-8" : "application/json");
  if (retryAfter != null) res.setHeader("Retry-After", retryAfter);
  res.writeHead(status);
  res.flushHeaders();
  const bytes = Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
  const abort = new AbortController();
  res.once("close", () => abort.abort());
  if (stallMs) await pause(stallMs, null, {signal: abort.signal});
  if (drip) {
    const size = Math.ceil(bytes.length / 8);
    let i = 0;
    for (; i + size < bytes.length; i += size) {
      res.write(bytes.subarray(i, i + size));
      await pause(drip, null, {signal: abort.signal});
    }
    return res.end(bytes.subarray(i));
  }
  res.end(bytes);
}

export function start(port = 8787) {
  let s = script({});
  const server = createServer(async (req, res) => {
    try {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] ?? "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Private-Network", "true");
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      const url = new URL(req.url, "http://localhost");
      const [, host, ...rest] = url.pathname.split("/");
      const path = "/" + rest.join("/");
      let raw = "";
      req.setEncoding("utf8");
      for await (const part of req) raw += part;
      if (host === "_lab") {
        if (req.method === "POST" && path === "/reset") s = script({});
        else if (req.method === "POST" && path === "/load") s = {...script(JSON.parse(raw)), loaded: true};
        else if (req.method !== "GET" || !["/requests","/state"].includes(path)) return send(res, {status: 404});
        return send(res, {json: path === "/requests" ? s.requests : state(s)});
      }
      let body = {};
      try { body = JSON.parse(raw); } catch { /* web forms */ }
      const row = {n: s.requests.length + 1, at: Date.now(), host, path, ...read(host, path, body ?? {})};
      const reply = play(s, row, url, raw);
      if (row.kind === "web") row.sent = raw.slice(0, 2000);
      row.matched = !!reply && reply.matched !== false;
      row.status = reply ? reply.status ?? 200 : 500;
      // Keep just the public fields. Strip credentials echoed in prompts or paths too.
      const secrets = [];
      for (const [name,value] of url.searchParams)
        if (/key|token|auth|secret|signature/i.test(name)) secrets.push(value);
      for (const [name,value] of Object.entries(req.headers)) {
        if (/authorization|key|token|secret/.test(name)) secrets.push(value.replace(/^Bearer /i, ""));
      }
      const clean = v => secrets.filter(Boolean).reduce((t,key) => t.replaceAll(key,"[redacted]"), String(v))
        .replace(/lab-(?:gemini|groq)-\d+/gi, "[redacted]");
      for (const field of ["user","answered","sent","model","path","host"]) if (field in row) row[field] = clean(row[field]);
      row.tools = row.tools.map(clean);
      s.requests.push(row);
      if (!reply) s.unexpected.push(row);
      await send(res, reply ?? {status: 500, json: {error: "Unexpected model request or missing control"}});
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
      else res.destroy();
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (import.meta.main) await start();
