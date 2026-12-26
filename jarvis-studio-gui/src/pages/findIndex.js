/* findIndex.js — everything "Find anything" can lead to: [name, where it is, other words for
   it, go]. Pages first, then what the user has on them. */
import { cap } from "./asking";

export function findIndex({ nav, settings, chat, memory, routines }) {
  const chatTo = (id) => () => {
    chat.onOpenConversation(id);
    nav.conversation();
  };
  return [
    ["Today", "Menu", "tasks agenda calendar reminders running done missed schedule", nav.today],
    ["Timetable", "Today", "class lecture test exam revision topics doubts jee", nav.timetable],
    [
      "What I notice",
      "Today",
      "alarm warning late notice suggest overlap clash revise quiet notifications",
      nav.notices,
    ],
    ["Chats", "Menu", "conversations history messages", nav.chats],
    ["This conversation", "Chats", "chat talk messages", nav.conversation],
    ["Things I made for you", "Chats", "artifacts pages documents code files", nav.artifacts],
    ["Memory", "Menu", "facts remember forget learned lessons", nav.memory],
    ["Automations", "Menu", "routines playbooks missions teach record", nav.automations],
    ["Things to say", "Automations", "ideas help examples features capabilities", nav.ideas],
    ["Devices", "Menu", "pc computer tv cast whatsapp telegram pair screen", nav.devices],
    [
      "This phone",
      "Devices",
      "wifi bluetooth battery volume brightness flashlight ringer do not disturb",
      nav.phone,
    ],
    ["Settings", "Menu", "preferences options", () => nav.settings()],
    ["How to use JARVIS", "Settings", "help docs guide manual faq", nav.help],
    ...settings.map(([id, name, , words]) => [name, "Settings", words, () => nav.settings(id)]),
    ...(routines ?? []).map((r) => [cap(r.name), "Automations", "routine", nav.automations]),
    ...(memory?.playbooks ?? []).map((p) => [
      cap(p.triggers?.[0] || p.name),
      "Automations",
      `${p.name} ${p.app}`,
      nav.automations,
    ]),
    ...(chat.conversations ?? []).map((c) => [c.title, "Chats", "", chatTo(c.id)]),
    ...(memory?.facts ?? []).map((f) => [f.text, "Memory", "", nav.memory]),
  ].filter(([name]) => name);
}

const flat = (s) => s.toLowerCase().replace(/[’‘]/g, "'");
const parts = (s) => flat(s).split(/[^\p{L}\p{N}']+/u);

/** What `query` leads to, the closest first: its words start the name, then words in it, then
 *  the other words for it. Every word has to fit. */
export function find(index, query, most = 24) {
  const asked = parts(query).filter(Boolean);
  if (!asked.length) return [];
  const starts = (list, w) => list.some((x) => x.startsWith(w));
  const rank = ([name, where, words]) => {
    const inName = parts(name);
    const around = [...parts(where), ...parts(words)];
    let sum = flat(name).startsWith(flat(query.trim())) ? -2 : 0;
    for (const w of asked) {
      if (starts(inName, w)) continue;
      if (!starts(around, w)) return null;
      sum += 1;
    }
    return sum;
  };
  return index
    .map((hit, i) => ({ hit, i, r: rank(hit) }))
    .filter((x) => x.r !== null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, most)
    .map((x) => x.hit);
}
