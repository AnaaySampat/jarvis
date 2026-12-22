const providers = {
  "generativelanguage.googleapis.com": "gemini", "api.groq.com": "groq",
  "api.openai.com": "openai", "api.mistral.ai": "mistral", "openrouter.ai": "openrouter",
  "integrate.api.nvidia.com": "nvidia",
};

function words(parts) {
  return typeof parts === "string" ? parts : (parts ?? []).map(p => p.text).filter(Boolean).join("\n");
}

export function read(host, path, body) {
  const provider = host.endsWith("aiplatform.googleapis.com") ? "vertex" : providers[host] ?? "";
  const gemini = path.match(/\/models\/([^/]+):generateContent$/);
  const openai = path.endsWith("/chat/completions");
  if (!gemini && !openai) {
    const kind = /\/models\/?$/.test(path) ? "list" : provider && /:(predict|embedContent)$|\/embeddings$/.test(path) ? "other" : "web";
    return { kind, provider, model: "", user: "", answered: "", tools: [] };
  }
  const messages = body.contents ?? body.messages ?? [];
  const said = m => !m.role || m.role === "user" ? words(m.parts ?? m.content) : "";
  const last = messages.findLastIndex(said);
  const user = last < 0 ? "" : said(messages[last]);
  // What the tools answered since: a later round's prompt has no new words of the person's.
  const answered = messages.slice(last + 1).flatMap(m => m.role === "tool" ? [words(m.content)]
    : (m.parts ?? []).filter(p => p.functionResponse).map(p => JSON.stringify(p.functionResponse.response ?? ""))).join("\n");
  const system = words(body.systemInstruction?.parts ?? messages.find(m => m.role === "system")?.content);
  const tools = (body.tools ?? []).flatMap(t => t.functionDeclarations ?? [t.function]).map(t => t?.name).filter(Boolean);
  const kind = tools.includes("reply") ? "chat"
    : system.includes("independent completion checker") ? "check"
    : /^CURRENT SCREEN \(app:/m.test(user) ? "operator" : "other";
  return { kind, provider: provider || (gemini ? "gemini" : "openai"), model: gemini?.[1] ?? body.model ?? "", user, answered, tools };
}

// renderObs ranks controls before printing them. Only the bracketed index is a target.
export function command(op, user) {
  const t = op.target;
  if (!t || typeof t !== "object") return op;
  const listing = user.split(/^CURRENT SCREEN \(app:.*\n/m)[1]?.split("\n\n")[0] ?? "";
  const matches = [];
  for (const line of listing.split("\n")) {
    const row = line.match(/^\[(\d+)\] \S+(?: #(\S+))? (?:"(.*)"( \(desc\))?|\(no text\))(?: |$)/);
    if (!row) continue;
    const [, index, id, label, desc] = row;
    if (t.id && id !== t.id.split(":id/").at(-1)) continue;
    if (t.text && (desc || label !== t.text)) continue;
    if (t.desc && (!desc || label !== t.desc)) continue;
    matches.push(Number(index));
  }
  return matches.length === 1 ? { ...op, target: matches[0] } : null;
}

export function encode(gemini, {text, toolCalls = [], cutOff}, n) {
  if (gemini) {
    const parts = text ? [{text}] : [];
    for (const functionCall of toolCalls) parts.push({functionCall});
    return { candidates: [{content: {role: "model", parts}, finishReason: cutOff ? "MAX_TOKENS" : "STOP"}] };
  }
  const message = { role: "assistant", content: text ?? null };
  if (toolCalls.length) message.tool_calls = toolCalls.map(({name, args}, i) => ({
    id: "lab_" + n + "_" + i, type: "function", function: {name, arguments: JSON.stringify(args)},
  }));
  return { choices: [{message, finish_reason: cutOff ? "length" : toolCalls.length ? "tool_calls" : "stop"}] };
}

export function defaults({host, path, kind, provider}) {
  if (kind === "list") return {json: provider === "gemini" || provider === "vertex"
    ? {models: [{name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent"]}]}
    : {data: [{id: "openai/gpt-oss-120b", active: true}]}};
  const place = {latitude: 1, longitude: 1, success: true, city: "Lab City", region: "Lab", timezone: "UTC"};
  if (["ipwho.is", "ipapi.co"].includes(host)) return {json: place};
  if (host === "geocoding-api.open-meteo.com") return {json: {results: [{...place, name: place.city}]}};
  if (host === "nominatim.openstreetmap.org") {
    const result = {lat: "1", lon: "1", display_name: place.city, address: {city: place.city}};
    return {json: path.startsWith("/reverse") ? result : [result]};
  }
  if (host === "api.open-meteo.com") return {json: {
    current: {temperature_2m: 23, apparent_temperature: 24, weather_code: 0, relative_humidity_2m: 50, wind_speed_10m: 4},
    daily: {time: ["2026-01-01","2026-01-02","2026-01-03"], weather_code: [0,1,2],
      temperature_2m_max: [26,25,24], temperature_2m_min: [18,17,16], precipitation_probability_max: [0,5,10]},
  }};
  if (["worldtimeapi.org","timeapi.io"].includes(host)) return {json: {
    datetime: "2026-01-01T12:00:00Z", dateTime: "2026-01-01T12:00:00Z", timezone: "UTC", unixtime: 1767268800,
  }};
}
