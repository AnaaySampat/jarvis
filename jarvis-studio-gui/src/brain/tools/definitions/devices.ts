/**
 * Phone, PC and TV as one (MASTERPLAN idea 12, devices-v1, docs/DEVICES.md): the user's
 * devices as one assistant. `devices` reads where they are and moves a link, text or file
 * between this phone and the paired PC; `device_plan` runs one plan across them. Each act
 * waits for the phone's yes (remote/deviceApproval.ts) and is reported as the other device
 * said. Neither is offered to a command from the PC, WhatsApp or Telegram (they are not in
 * registry FROM_* lists).
 */

import { str, type ToolDef } from "./define";

const anyDevice = (f: { pcPaired: boolean; tvPaired: boolean }) => f.pcPaired || f.tvPaired;

export const DEVICES_ACTIONS = ["status", "continue_on_pc", "send_to_pc", "get_from_pc"];

export const DEVICE_TOOLS: ToolDef[] = [
  {
    name: "devices",
    description:
      "The user's devices as one: this phone, their paired PC and their TV. 'status': " +
      "where each is (online, idle, away, locked) — no approval needed. " +
      "'continue_on_pc': open a link on the PC, or show text there ('continue this on my " +
      "laptop'); give url or text, or neither for 'this' (the link on screen, the last " +
      "shared link, else JARVIS's last reply). 'send_to_pc': a file JARVIS made (its " +
      "artifact id), or one the user attached in this chat (its name), or 'this'. " +
      "'get_from_pc': bring one of the PC's recent files to the phone by the id in its " +
      "'[file:<id>]' (list them first with pc_tool call files.recent). Each act asks the " +
      "user on the phone first; say only what the result says the PC did.",
    params: {
      action: str("What to do.", DEVICES_ACTIONS),
      url: str("continue_on_pc: an http(s) link to open on the PC."),
      text: str("continue_on_pc: text to show on the PC (and put on its clipboard)."),
      title: str("continue_on_pc: a short title for it."),
      file: str("send_to_pc: the artifact id, the attached file's name, or 'this'."),
      artifact_id: str("get_from_pc: the id from the PC's files.recent '[file:<id>]'."),
      name: str("get_from_pc: the file's name as the PC listed it."),
    },
    required: ["action"],
    group: "devices",
    offered: anyDevice,
    lower: (a) => ({
      type: "devices",
      do: DEVICES_ACTIONS.includes(String(a.action)) ? String(a.action) : "status",
      url: String(a.url ?? ""),
      text: String(a.text ?? ""),
      title: String(a.title ?? ""),
      file: String(a.file ?? ""),
      artifact_id: String(a.artifact_id ?? ""),
      name: String(a.name ?? ""),
    }),
  },
  {
    name: "device_plan",
    description:
      "One job across the user's devices, as up to 6 steps run in order, e.g. 'download " +
      "the circular on my PC, then send it to the class group'. steps is a JSON array; " +
      'each step is one of: {"kind":"pc.task","goal":…,"where":"browser"|"computer"}, ' +
      '{"kind":"pc.tool","tool":…,"arguments":{…}}, {"kind":"pc.get_newest_file",' +
      '"query":…} (the newest file on the PC since the plan started, brought to the ' +
      'phone), {"kind":"pc.open","url":…}, {"kind":"pc.send_file","file":…}, ' +
      '{"kind":"phone.tool","tool":…,"args":{…}} (one phone tool), ' +
      '{"kind":"tv.cast","what":"this"|<link>}. A later step names an earlier ' +
      'step\'s file as {"from_step": n}; never a path. The whole plan is checked before ' +
      "anything runs; each act asks the user; the first step that fails or is declined " +
      "stops it. Use it only for a job that spans devices.",
    params: {
      steps: str("The plan: a JSON array of steps, as described."),
    },
    required: ["steps"],
    group: "devices",
    offered: anyDevice,
    lower: (a) => ({
      type: "device_plan",
      steps: typeof a.steps === "string" ? a.steps : JSON.stringify(a.steps ?? []),
    }),
  },
];
