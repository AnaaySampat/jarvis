/* Shared agent-activity-feed reducer — used by both useWebSocket (desktop/paired-PC
 * events over the socket) and useBrain (in-app brain / RemotePC events on the phone),
 * so autopilot tasks render identically no matter which transport produced them. */

export const AGENT_TASK_CAP = 10; // keep the last N autopilot tasks in the activity feed

/** Each step code's icon: OperatorCore.kt's StepKind and the actions its commands, the
 *  TV's and a taught workflow's run (agent_step `kind`). */
const STEP_ICONS = {
  plan: "🧭",
  look: "📷",
  note: "📝",
  wait: "⏳",
  check: "✓",
  done: "✓",
  warn: "⚠",
  open_app: "🚀",
  tap: "🖱",
  tap_point: "🖱",
  tap_xy: "🖱",
  long_press: "🖱",
  double_tap: "🖱",
  drag: "🖱",
  focus: "🎯",
  set_text: "⌨",
  type: "⌨",
  enter: "⌨",
  keys: "⌨",
  scroll: "↕",
  back: "↩",
  home: "⌂",
  quick_settings: "⚙",
  power: "⏻",
};

/** The icon for one step row of an activity feed, from its code (`step`: the agent_step
 *  event's `kind`); a failed step is ✕.
 *  A step without a code (the desktop's own feed sends only text) gets a plain dot: its
 *  words are never read to guess one. */
export function stepIcon(item) {
  if (item?.ok === false) return "✕";
  return STEP_ICONS[item?.step] ?? "•";
}

/** Normalise a raw base64 `agent_shot` payload into an <img>-ready src. */
export function agentImageSrc(image) {
  const s = String(image || "").trim();
  if (!s) return "";
  if (/^(data:|blob:|https?:)/i.test(s)) return s;
  return `data:image/jpeg;base64,${s}`;
}

/**
 * Fold an agent_task/agent_step/agent_shot/agent_task_end event into the activity feed
 * (one task → steps + shots + final status). `opts.imageSrc` lets a caller normalise the
 * `agent_shot` image payload (the phone's RemotePC events arrive as bare base64; the
 * desktop socket's are already a ready-to-use src) — defaults to passing it through as-is.
 */
export function reduceAgentEvent(prev, ev, opts = {}) {
  const toImageSrc = opts.imageSrc || ((image) => image);
  const d = ev.data || {};
  switch (ev.event) {
    case "agent_task":
      if (!d.id) return prev;
      return [
        ...prev.filter((t) => t.id !== d.id),
        { id: d.id, kind: d.kind, goal: d.goal || "", items: [], status: "running", summary: "" },
      ].slice(-AGENT_TASK_CAP);
    case "agent_step":
      return prev.map((t) =>
        t.id === d.id
          ? {
              ...t,
              items: [
                ...t.items,
                // `kind` is the item's type in the feed; `step` is the step's own code.
                { kind: "step", step: d.kind, line: d.line || "", ok: d.ok !== false },
              ],
            }
          : t,
      );
    // A phone task's plan, as its steps (handlers/phone.ts): the task card lists it.
    case "agent_plan":
      if (!Array.isArray(d.plan)) return prev;
      return prev.map((t) =>
        t.id === d.id
          ? { ...t, outline: d.plan.filter((s) => typeof s === "string").slice(0, 5) }
          : t,
      );
    case "agent_shot": {
      const image = toImageSrc(d.image);
      if (!image) return prev;
      return prev.map((t) => {
        if (t.id !== d.id) return t;
        return { ...t, items: [...t.items, { kind: "shot", image }] };
      });
    }
    case "agent_task_end":
      return prev.map((t) =>
        t.id === d.id
          ? {
              ...t,
              status: d.stopped ? "stopped" : d.ok ? "done" : "failed",
              summary: d.summary || "",
            }
          : t,
      );
    default:
      return prev;
  }
}
