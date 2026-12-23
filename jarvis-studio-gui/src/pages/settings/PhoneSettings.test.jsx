/* The phone's Settings as a stack of pages: every name another place opens a page by still leads
   somewhere, and Back goes up one page or, from a page opened directly, out. */
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { button, field, words } from "../readForTests";

vi.mock("../../components/Sheet", () => import("../sheetForTests"));
vi.mock("../../components/AppControlGuide", () => ({ default: () => null }));
vi.mock("../../brain/platform", () => ({
  alarmClashConfig: vi.fn(async () => ({ enabled: true })),
  androidPlatform: { system: { control: vi.fn() } },
  artifactAction: vi.fn(),
  exportDiagnostics: vi.fn(),
  getGrantedFolder: () => null,
  homeNetwork: vi.fn(),
  listVoices: vi.fn(async () => []),
  pickGrantedFolder: vi.fn(),
  readEcosystemHealth: vi.fn(async () => null),
  requestCalendarPermission: vi.fn(),
  requestNotificationAccess: vi.fn(),
}));
vi.mock("../../brain/setupCheck", () => ({ checkSetup: vi.fn(async () => null) }));
vi.mock("../../brain/selfTest", () => ({ nightlySelfTest: vi.fn(async () => null) }));
vi.mock("../../brain/lessonsNight", () => ({ lessonsSwitch: vi.fn(async () => null) }));

vi.stubGlobal("window", new EventTarget());
vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));

const { default: PhoneSettings } = await import("./PhoneSettings");

const app = () => ({
  nav: { look: vi.fn(), ideas: vi.fn(), home: vi.fn() },
  screen: {},
  sysInfo: {},
  gestures: { status: {} },
  onSave: vi.fn(async () => true),
  onTry: vi.fn(),
  onClose: vi.fn(),
  onOpenHandsFree: vi.fn(),
});
async function open(initialPage, props = app()) {
  let view;
  await act(async () => (view = create(<PhoneSettings {...props} initialPage={initialPage} />)));
  return view;
}
const press = (view, name) => act(async () => button(view, name).props.onClick());
const titles = (view) => view.root.findAllByType("h1").map((h) => h.children.join(""));

it("opens the page every other place asks for by name", async () => {
  for (const [id, title] of [
    [null, "Settings"],
    ["voice", "Voice"],
    ["models", "Models and keys"],
    ["keys", "Models and keys"],
    ["routing", "Limits and ranking"],
    ["files", "What I can use"],
    ["calendar", "What I can use"],
    ["skills", "Guides I follow"],
    ["doctor", "Check my setup"],
    ["diagnostics", "Advanced"],
    ["help", "Help"],
    ["whatsapp", "WhatsApp"],
    ["telegram", "Telegram"],
    ["no such page", "Settings"],
  ]) {
    const view = await open(id);
    expect(titles(view)[0], String(id)).toBe(title);
    await act(async () => view.unmount());
  }
  const place = await open("location");
  expect(titles(place)).toEqual(["What I can use", "Where are you?"]);
  await act(async () => place.unmount());
});

it("goes back one page at a time, and out of a page that was opened directly", async () => {
  const props = app();
  const view = await open(null, props);
  await press(view, "Voice");
  expect(titles(view)).toEqual(["Settings", "Voice"]);
  await press(view, "Close");
  expect(titles(view)).toEqual(["Settings"]);
  expect(props.onClose).not.toHaveBeenCalled();
  await press(view, "Close");
  expect(props.onClose).toHaveBeenCalledOnce();
  await act(async () => view.unmount());

  const direct = await open("routing", props);
  await press(direct, "Close");
  expect(props.onClose).toHaveBeenCalledTimes(2);
  await act(async () => direct.unmount());
});

it("finds help by words, and tries an example on the home", async () => {
  const props = app();
  const view = await open("help", props);
  await act(async () =>
    field(view, "Search Help").props.onChange({ target: { value: "whatsapp contact" } }),
  );
  await press(view, "Messages and calls");
  expect(words(view)).toContain("I always check with you");
  await press(view, "Message Mom on WhatsApp: on my way");
  expect(props.nav.home).toHaveBeenCalledOnce();
  expect(props.onTry).toHaveBeenCalledWith("Message Mom on WhatsApp: on my way");
  await act(async () => view.unmount());
});

it("goes from Help to the setup check and back to Help", async () => {
  const view = await open("help");
  await press(view, "Check my setup");
  expect(titles(view)).toEqual(["Help", "Check my setup"]);
  await press(view, "Close");
  expect(titles(view)).toEqual(["Help"]);
  await act(async () => view.unmount());
});

it("says so when a change wasn't saved", async () => {
  const props = { ...app(), onSave: vi.fn(async () => false) };
  const view = await open("voice", props);
  await press(view, "Wake to “Hey Jarvis”");
  expect(props.onSave).toHaveBeenCalledWith({ wake_word: false });
  expect(words(view)).toContain("That didn’t save. Try it again.");
  await act(async () => view.unmount());
});
