// TEMPORARY (not committed): the split useBrain vs the original, side by side.
import { readFileSync, writeFileSync } from "node:fs";
import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { CORE_WASM } from "../../core/build.mjs";

const invokeMock = vi.hoisted(() => vi.fn(async () => null));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  addPluginListener: vi.fn(async () => ({ unregister: vi.fn() })),
  Channel: class {},
}));
vi.mock("@tauri-apps/plugin-biometric", () => ({
  checkStatus: vi.fn(async () => ({ isAvailable: false })),
  authenticate: vi.fn(async () => undefined),
}));

const listeners = () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() });
function setup({ visible, tauri }) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal("document", { visibilityState: visible ? "visible" : "hidden", ...listeners() });
  vi.stubGlobal("window", { ...listeners(), ...(tauri ? { __TAURI_INTERNALS__: {} } : {}) });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("offline in test");
    }),
  );
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const INLINE = new Set([
  "browserState",
  "controlState",
  "overlay",
  "pauseControl",
  "recordings",
  "sendCorrection",
  "setBrowserOpen",
  "taskCenterTasks",
  "wsSend",
]);

const STEPS = [
  ["rerender", null],
  ["mute", (b) => b.setMute(true)],
  ["searchNext", (b) => b.setSearchNext(true)],
  ["config-model", (b) => b.sendConfig({ model_override: "m1", wa_mode: "always" })],
  ["config-groq", (b) => b.sendConfig({ groq_api_key: "gk", gemini_api_key: "ge" })],
  ["convMode", (b) => b.setConversationModeOn(true)],
  ["send", (b) => b.sendMessage("hello there")],
  ["send-pc", (b) => b.sendMessage("open notepad", undefined, undefined, true)],
  ["command", (b) => b.sendCommand("what time is it")],
  ["runAction", (b) => b.runAction({ type: "screen", do: "reset" })],
  ["listMemory", (b) => b.listMemory()],
  ["remember", (b) => b.rememberFact("I like tea")],
  ["forget", (b) => b.forgetMemory("fact", "I like tea")],
  ["newConv", (b) => b.newConversation()],
  ["listConv", (b) => b.listConversations()],
  ["openConv", (b) => b.openConversation("nope")],
  ["deleteConv", (b) => b.deleteConversation("nope")],
  ["clearConvs", (b) => b.clearConversations()],
  ["resetConv", (b) => b.resetConversation()],
  ["alwaysOn", (b) => b.setAlwaysOnMode(false)],
  ["pin", (b) => b.sendManualLocation({ place: "Paris" })],
  ["unpin", (b) => b.sendManualLocation({ clear: true })],
  ["dismiss", (b) => b.dismissWarning(b.warnings[0]?.id)],
  ["screen", (b) => b.sendScreen({ accent: "#fff" })],
  ["clearCommands", (b) => b.clearCommands()],
  ["pickAgent", (b) => b.pickAgent("research")],
  ["pairTV-bad", (b) => b.pairTV("not a tv")],
  ["pairPC-bad", (b) => b.pairPC({ host: "x" })],
  ["pairTV-ip", (b) => b.pairTV("192.168.1.50")],
  [
    "pairPC",
    (b) =>
      b.pairPC({
        host: "127.0.0.1",
        port: 9,
        hostId: "h1",
        hostFingerprint: "sha256:f",
        hostPublicKey: "k",
        pairingChallengeId: "c1",
        deviceName: "Phone",
        pin: "1234",
      }),
  ],
  ["send-pc-paired", (b) => b.sendMessage("open notepad", undefined, undefined, true)],
  ["startScreen-paired", (b) => b.startScreen()],
  ["stopAll-paired", (b) => b.stopAllTasks()],
  ["startScreen", (b) => b.startScreen()],
  ["armControl", (b) => b.armControl(5)],
  ["disarm", (b) => b.disarmControl()],
  ["gesture", (b) => b.gesturePcAction("swipe")],
  ["remoteInput", (b) => b.sendRemoteInput({ action: "click", x: 1, y: 1 })],
  ["respondPermission", (b) => b.respondPermission("p1", true)],
  ["respondClarify", (b) => b.respondClarify("c1", "yes", "t1")],
  ["stopControl", (b) => b.stopControl()],
  ["stopTask-wf", (b) => b.stopTask("workflow:none")],
  ["stopTask", (b) => b.stopTask("none")],
  ["stopPhone", (b) => b.stopPhoneTask()],
  ["approval", (b) => b.resolvePhoneApproval("allow")],
  ["unpairPC", (b) => b.unpairPC()],
  ["unpairTV", (b) => b.unpairTV()],
  ["stopAll", (b) => b.stopAllTasks()],
  ["clearTasks", (b) => b.clearAgentTasks()],
  ["refreshModels", (b) => b.refreshModels()],
  ["repair", (b) => b.repairSetup()],
  ["rerank", (b) => b.rerankModels()],
  ["pcMode", (b) => b.setPcCommandMode(true)],
  ["cancelListen", (b) => b.cancelListen()],
  ["finishListen", (b) => b.finishListen()],
  ["leaveAssist", (b) => b.leaveAssist(false)],
  ["passkey", (b) => b.respondPcPasskey(null)],
  ["location", (b) => b.sendLocation(1, 2)],
  ["stopSpeech", (b) => b.stopSpeech()],
  ["unmute", (b) => b.setMute(false)],
];

async function trace(path, scenario) {
  vi.resetModules();
  setup(scenario);
  invokeMock.mockClear();
  const core = await import("../brain/core");
  core.initCoreSync(readFileSync(CORE_WASM));
  const mod = await import(path);
  const seen = [];
  const errors = [];
  function Harness() {
    seen.push(mod.useBrain());
    return null;
  }
  let view;
  const log = [];
  let mark = 0;
  const snap = async (label) => {
    for (let i = 0; i < 8; i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
    const cur = seen[seen.length - 1];
    const seq = [];
    for (let i = Math.max(1, mark); i < seen.length; i++) {
      const changed = Object.keys(seen[i]).filter(
        (k) => !Object.is(seen[i][k], seen[i - 1][k]) && !INLINE.has(k),
      );
      seq.push(`[${changed.sort().join(",")}]`);
    }
    mark = seen.length;
    log.push(`${label}: keys=${Object.keys(cur).length} renders: ${seq.join(" ")}`);
    log.push(
      `  status=${cur.status} msgs=${JSON.stringify(
        cur.messages.map((m) => [m.role, m.text, m.finalized]),
      )} warnings=${JSON.stringify(cur.warnings.map((w) => w.text))} muted=${cur.muted} alwaysOn=${
        cur.alwaysOn
      } conv=${cur.conversationMode} search=${cur.searchNext} agent=${cur.activeAgent} convs=${
        cur.conversations.length
      } memory=${JSON.stringify(cur.memory && { ...cur.memory, now: 0 })} tasks=${JSON.stringify(
        cur.taskCenterTasks.map((t) => [t.id, t.status]),
      )} screen=${cur.screenState}/${cur.controlArmed} uiCommand=${JSON.stringify(
        cur.uiCommand?.cmd,
      )} commands=${JSON.stringify(cur.commands.map((c) => [c.type, c.ok, c.message]))}`,
    );
    log.push(`  sysInfo=${JSON.stringify({ ...cur.sysInfo, routing: undefined })}`);
  };
  await act(async () => {
    view = create(<Harness />);
  }, 120_000);
  await snap("mount");
  for (const [label, step] of STEPS) {
    if (!step) await act(async () => view.update(<Harness />));
    else
      await act(async () => {
        try {
          await step(seen[seen.length - 1]);
        } catch (e) {
          errors.push(`${label}: ${e?.message}`);
        }
      });
    await snap(label);
  }
  const types = Object.keys(seen[0]).map((k) => `${k}:${typeof seen[0][k]}`);
  await act(async () => view.unmount());
  log.push("ERRORS " + errors.join(" | "));
  log.push("INVOKES " + invokeMock.mock.calls.map((c) => c[0]).join(" "));
  return { log, types };
}

for (const scenario of [
  { visible: false, tauri: false },
  { visible: true, tauri: false },
  { visible: true, tauri: true },
]) {
  it(`matches the original useBrain render by render ${JSON.stringify(scenario)}`, async () => {
    const before = await trace("./zzOrigUseBrain.tmp.js", scenario);
    const after = await trace("./useBrain.js", scenario);
    const tag = `${scenario.visible ? "v" : "h"}${scenario.tauri ? "t" : "w"}`;
    writeFileSync(`${process.env.EQ_OUT}/before-${tag}.log`, before.log.join("\n"));
    writeFileSync(`${process.env.EQ_OUT}/after-${tag}.log`, after.log.join("\n"));
    expect(after.types).toEqual(before.types);
    expect(after.log).toEqual(before.log);
  }, 120_000);
}
