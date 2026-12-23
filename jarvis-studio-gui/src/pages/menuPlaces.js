/* menuPlaces.js — the menu's six places and the line under each: what is going on there now.
   Said only from what is known; a place with nothing to say has no line. */

const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** What JARVIS starts by itself at a time (homeFeed.js names where each event comes from). */
const STARTED = new Set(["routine", "mission"]);

function devicesLine({ pcConfig, pcState, tvConfig }) {
  if (pcConfig) return pcState === "online" ? "Your PC is online" : "Your PC isn’t reachable";
  return tvConfig ? "This phone and your TV" : "Just this phone";
}

/** `nav` opens them (App.jsx); the rest is what the home already knows. */
export function menuPlaces({ nav, events = [], task, conversations = [], memory, muted, ...rest }) {
  const [next] = events;
  const timed = events.find((e) => STARTED.has(e.source));
  const facts = memory?.facts?.length ?? 0;
  return [
    {
      name: "Today",
      line: task ? task.goal : next ? `${next.label} at ${next.time}` : "Nothing planned",
      go: nav.today,
    },
    { name: "Chats", line: conversations[0]?.title || "", go: nav.chats },
    { name: "Memory", line: facts ? `${count(facts, "thing")} you told me` : "", go: nav.memory },
    {
      name: "Automations",
      line: timed ? `${timed.label} at ${timed.time}` : "",
      go: nav.automations,
    },
    { name: "Devices", line: devicesLine(rest), go: nav.devices },
    { name: "Settings", line: muted ? "I answer in words only" : "", go: () => nav.settings() },
  ];
}
