import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

vi.mock("../components/Sheet", () => import("./sheetForTests"));
vi.mock("./settings/Messengers", () => ({ WhatsAppPage: () => null, TelegramPage: () => null }));
const scan = vi.hoisted(() => ({ read: null }));
vi.mock("../components/QrScanner", () => ({
  default: ({ onResult }) => {
    scan.read = onResult;
    return null;
  },
}));
import Devices from "./Devices";
import { button, field, words } from "./readForTests";
import ThisPhone from "./ThisPhone";

const PC = { host: "100.1.2.3", hostId: "h1", hostFingerprint: "SHA256:aa", hostPublicKey: "key" };
const ok = (summary = "Done.") => vi.fn(async () => ({ ok: true, summary }));
const props = ({ remote, cast, ...over } = {}) => ({
  open: true,
  onClose: vi.fn(),
  nav: { phone: vi.fn(), say: vi.fn() },
  hud: { phone: { d: { batteryPct: 74 } } },
  sysInfo: {},
  onSaveConfig: vi.fn(),
  runAction: ok(),
  remote: {
    pcConfig: null,
    pcState: "idle",
    tvConfig: null,
    onPair: vi.fn(() => true),
    onUnpair: vi.fn(),
    onSendTask: vi.fn(),
    onViewScreen: vi.fn(),
    onTvPair: ok(),
    onTvUnpair: vi.fn(),
    cast: {
      castConfig: null,
      castFound: [],
      castScanning: false,
      findCast: vi.fn(async () => ({ ok: false, summary: "No Cast devices answered." })),
      pickCast: vi.fn(),
      forgetCast: vi.fn(),
      runAction: ok(),
      ...cast,
    },
    ...remote,
  },
  ...over,
});
const show = async (p, Page = Devices) => {
  let view;
  await act(async () => {
    view = create(<Page {...p} />);
  });
  return view;
};
const press = (view, name) => act(async () => button(view, name).props.onClick());
const paired = (pcState, more) => props({ remote: { pcConfig: PC, pcState }, ...more });

it("lists only what there is", async () => {
  const text = words(await show(props()));
  expect(text).toContain("Battery at 74%");
  expect(text).toContain("Just this phone so far.");
  expect(text).not.toContain("Your PCOnline");
});

it("offers the screen only while the PC is there, and pairing when it turned the phone away", async () => {
  const p = paired("online");
  let view = await show(p);
  await press(view, "Your PC");
  await press(view, "See its screen");
  expect(p.remote.onViewScreen).toHaveBeenCalled();

  view = await show(paired("offline"));
  await press(view, "Your PC");
  expect(button(view, "See its screen")).toBeUndefined();
  expect(words(view)).toContain("I can’t reach your PC");

  view = await show(paired("unauthorized"));
  await press(view, "Your PC");
  expect(button(view, "Give it a task")).toBeUndefined();
  expect(button(view, "Pair it again")).toBeTruthy();
});

it("sends a task to the PC itself, not to the chat's model", async () => {
  const p = paired("online");
  const view = await show(p);
  await press(view, "Your PC");
  await press(view, "Give it a task");
  await act(async () =>
    field(view, "The task").props.onChange({ target: { value: "Open Notepad" } }),
  );
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(p.remote.onSendTask).toHaveBeenCalledWith("Open Notepad");
  expect(p.nav.say).not.toHaveBeenCalled();
});

it("unpairs only after asking", async () => {
  const p = paired("online");
  const view = await show(p);
  await press(view, "Your PC");
  await press(view, "More");
  await press(view, "Unpair it");
  expect(p.remote.onUnpair).not.toHaveBeenCalled();
  await press(view, "Unpair it");
  expect(p.remote.onUnpair).toHaveBeenCalled();
});

it("pairs with the code and the PIN from the PC's screen, never with the code alone", async () => {
  const p = props();
  const view = await show(p);
  await press(view, "Add a device");
  await press(view, "A Windows PC");
  await vi.waitFor(() => expect(scan.read).toBeTruthy());
  await act(async () => scan.read("https://example.com"));
  expect(words(view)).toContain("That isn’t JARVIS’s code.");
  const code = {
    kind: "aura.pairing",
    host: "100.1.2.3",
    host_id: "h1",
    host_fingerprint: "SHA256:aa",
    host_public_key: "key",
    challenge_id: "c1",
    expires_at: Math.floor(Date.now() / 1000) + 60,
    scopes: ["tasks"],
  };
  await act(async () => scan.read(JSON.stringify(code)));
  expect(button(view, "Pair").props.disabled).toBe(true);
  const pin = "The PIN on your PC";
  await act(async () => field(view, pin).props.onChange({ target: { value: "12a34567" } }));
  await press(view, "Pair");
  expect(p.remote.onPair).toHaveBeenCalledWith(
    expect.objectContaining({ hostId: "h1", pin: "123456" }),
  );
});

it("shows the TV's volume only once the TV has said it, and says when it doesn't answer", async () => {
  const runAction = ok("TV volume is 26.");
  const view = await show(
    props({ runAction, remote: { tvConfig: { host: "192.168.0.50", model: "BRAVIA" } } }),
  );
  await press(view, "BRAVIA");
  expect(view.root.findAllByType("output")).toHaveLength(0);
  await press(view, "Louder");
  expect(runAction).toHaveBeenCalledWith(
    { type: "tv_control", do: "volume_up", target: "2" },
    { quiet: true },
  );
  expect(view.root.findByType("output").children).toEqual(["26"]);
  runAction.mockResolvedValueOnce({ ok: false, summary: "The TV didn’t answer." });
  await press(view, "OK");
  expect(words(view)).toContain("The TV didn’t answer.");
});

it("keeps a TV only when it answered", async () => {
  const onTvPair = vi.fn(async () => ({ ok: false, summary: "It refused." }));
  const view = await show(props({ remote: { onTvPair } }));
  await press(view, "Add a device");
  await press(view, "An Android TV");
  const input = view.root.find((n) => n.type === "input" && n.props.id === "dv-tv");
  await act(async () => input.props.onChange({ target: { value: "192.168.0.50 " } }));
  await press(view, "Connect");
  expect(onTvPair).toHaveBeenCalledWith("192.168.0.50");
  expect(words(view)).toContain("It refused.");
  expect(button(view, "Louder")).toBeUndefined();
});

it("looks for something to cast to when there is none yet, and says when nothing answers", async () => {
  const p = props();
  const view = await show(p);
  await press(view, "Add a device");
  await press(view, "A speaker or TV");
  expect(p.remote.cast.findCast).toHaveBeenCalledTimes(1);
  expect(words(view)).toContain("No Cast devices answered.");
});

it("claims nothing about the phone's own switches until one took", async () => {
  const runAction = ok();
  const view = await show({ open: true, onClose: vi.fn(), runAction, d: {} }, ThisPhone);
  const on = () => button(view, "Flashlight on").props["aria-pressed"];
  expect(on()).toBe(false);
  expect(words(view)).toContain("Slide to set");
  runAction.mockResolvedValueOnce({ ok: false, summary: "The camera is using it." });
  await press(view, "Flashlight on");
  expect(on()).toBe(false);
  expect(words(view)).toContain("The camera is using it.");
  await press(view, "Flashlight on");
  expect(on()).toBe(true);
  expect(runAction).toHaveBeenLastCalledWith(
    { type: "device", do: "flashlight_on" },
    { quiet: true },
  );
});
