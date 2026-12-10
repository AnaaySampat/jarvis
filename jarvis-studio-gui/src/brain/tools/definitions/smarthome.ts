/**
 * Smart-home tools: the lights, plugs and robot vacuum the user saved on their own
 * Wi-Fi (Settings ▸ Smart home). The device list itself is in the system prompt, so the
 * model knows the names it may ask for; this declaration is only the verbs.
 */

import { str, type ToolDef } from "./define";

export const SMART_HOME_TOOLS: ToolDef[] = [
  {
    name: "smart_home",
    description:
      "Control the smart devices saved on the user's own Wi-Fi: lights, plugs and switches " +
      "(Shelly, Tasmota, ESPHome, Philips Hue, Home Assistant) and robot vacuums (through Home " +
      "Assistant). Use it for 'turn on the kitchen lamp', 'spegni la luce del salotto', " +
      "'start the vacuum', 'send the robot back to its dock', 'is the desk lamp on?' and " +
      "'what smart devices do I have?'. It talks to each device directly on the local " +
      "network and reads its state back, so answer only from its result. Do not use it for " +
      "the phone's own screen or switches (device_control / phone_task) or for the TV " +
      "(tv_control). If the device the user means is not saved, say so and point them to " +
      "Settings ▸ Smart home rather than guessing an address.",
    params: {
      action: str("What to do.", [
        "list",
        "status",
        "on",
        "off",
        "toggle",
        "clean",
        "pause",
        "dock",
        "locate",
      ]),
      device: str(
        "Which device, as the user named it: a saved name ('desk lamp'), a room ('kitchen'), " +
          "a kind ('the lights', 'aspirapolvere') or 'all'. Omit only for list.",
      ),
    },
    required: ["action"],
    group: "home",
    lower: (a) => ({ type: "smart_home", do: a.action ?? "list", device: a.device ?? "" }),
  },
];
