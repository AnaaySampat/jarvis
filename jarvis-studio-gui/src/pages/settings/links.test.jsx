/* What reaches out of the phone: tool servers, and what the paired PC and this phone may do for
   each other. Off until turned on, nothing sent before, and what was refused is shown with why. */
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { McpClient } from "../../brain/remote/mcp";
import { fakeMcp, memoryStore, memoryTokens } from "../../brain/remote/mcp.fake";
import { DeviceLinkClient } from "../../brain/remote/deviceLink";
import { fakeDeviceNative, fakeDevicePc } from "../../brain/remote/deviceLink.fake";
import { PcToolsClient } from "../../brain/remote/pcTools";
import { ISSUED, LISTINGS, fakePc, memoryKV } from "../../brain/remote/pcTools.fake";
import { button, words } from "../readForTests";
import { PcMay } from "./Pc";
import ServersPage from "./Servers";

vi.mock("../../components/Sheet", () => import("../sheetForTests"));

async function show(el) {
  let view;
  await act(async () => (view = create(el)));
  return view;
}
const press = (view, name) => act(async () => button(view, name).props.onClick());
const on = (view, name) => button(view, name)?.props["aria-checked"];

function servers(opts = {}) {
  const fake = fakeMcp(opts);
  const tokens = memoryTokens();
  return { fake, tokens, mcp: new McpClient(memoryStore(), tokens, { fetch: fake.fetch }) };
}
const type = (view, id, value) =>
  act(async () => view.root.findByProps({ id }).props.onChange({ target: { value } }));
const add = (view) =>
  act(async () => {
    await view.root.findByType("form").props.onSubmit({ preventDefault() {} });
  });

it("adds a server switched off, shows what it can do, and removes it with its token", async () => {
  const { mcp, tokens } = servers({ token: "tok-123" });
  const view = await show(<ServersPage open mcp={mcp} />);
  await press(view, "Add a server");
  await type(view, "st-mcp-name", "Notes");
  await type(view, "st-mcp-url", "https://notes.example.com/mcp");
  await type(view, "st-mcp-token", "tok-123");
  await add(view);
  await act(async () => {
    await vi.waitFor(() => expect(mcp.snapshot().servers[0].status).toBe("ready"));
  });
  const text = words(view);
  expect(on(view, "Use its tools")).toBe(false);
  expect(text).toMatch(/Only reads, so I don’t ask first.*search_notes/);
  expect(text).toMatch(/May change something, so I ask you first.*add_note/);
  expect(text).toMatch(/I won’t use.*query_db.*nested objects/);
  expect(text).not.toContain("tok-123");
  expect(tokens.map.size).toBe(1);

  await press(view, "Remove");
  expect(words(view)).toContain("Its address and token go from this phone.");
  await press(view, "Remove it");
  await act(async () => {
    await vi.waitFor(() => expect(mcp.servers()).toEqual([]));
  });
  expect(words(view)).toContain("None yet.");
  await act(async () => view.unmount());
});

it("says why an address was refused, and keeps what was typed", async () => {
  const { mcp, fake } = servers();
  const view = await show(<ServersPage open mcp={mcp} />);
  await press(view, "Add a server");
  await type(view, "st-mcp-name", "Notes");
  await type(view, "st-mcp-url", "http://example.com/");
  await add(view);
  expect(words(view)).toContain("https://");
  expect(view.root.findAllByProps({ role: "alert" }).length).toBeGreaterThan(0);
  expect(view.root.findByProps({ id: "st-mcp-url" }).props.value).toBe("http://example.com/");
  expect(mcp.servers()).toEqual([]);
  expect(fake.requests).toEqual([]);
  await act(async () => view.unmount());
});

function pcTools(listing) {
  const pc = fakePc(listing ? { listing } : {});
  return {
    pc,
    tools: pc.attach(new PcToolsClient(pc.link, memoryKV(), { now: () => ISSUED + 1_000 })),
  };
}
const may = (props) => show(<PcMay sysInfo={{}} onSave={vi.fn(async () => true)} {...props} />);
const LOOK = "Let me look things up on it";

it("without a paired PC only the phone's own switch is there", async () => {
  const { tools } = pcTools();
  const view = await may({ pcTools: tools, pcState: "idle" });
  expect(on(view, "Ask this phone to do things")).toBe(true);
  expect(button(view, LOOK)).toBeUndefined();
  await act(async () => view.unmount());
});

it("asks the PC for its tools only once that is on, and lists what it offered", async () => {
  const { tools, pc } = pcTools();
  const view = await may({ pcTools: tools, pcState: "online" });
  expect(on(view, LOOK)).toBe(false);
  expect(pc.sent).toEqual([]);
  await act(async () => {
    button(view, LOOK).props.onClick();
    await vi.waitFor(() => expect(tools.snapshot().status).toBe("ready"));
  });
  await press(view, "What I may use there");
  expect(words(view)).toContain("gmail.search");
  expect(pc.sent.map((m) => m.type)).toEqual(["tools.list"]);
  await act(async () => {
    button(view, "Ask it again").props.onClick();
    await vi.waitFor(() => expect(pc.sent).toHaveLength(2));
  });
  await act(async () => view.unmount());
});

it("shows what it refused and why, and nothing at all from a list that doesn't verify", async () => {
  const mixed = pcTools(LISTINGS[2]);
  await mixed.tools.setOn(true);
  const view = await may({ pcTools: mixed.tools, pcState: "offline" });
  await press(view, "What I may use there");
  expect(words(view)).toMatch(/I won’t use.*gmail\.send/);
  expect(button(view, "Ask it again").props.disabled).toBe(true);
  await act(async () => view.unmount());

  const forged = pcTools(LISTINGS[1]);
  await forged.tools.setOn(true);
  const bad = await may({ pcTools: forged.tools, pcState: "online" });
  expect(words(bad)).toContain("Didn’t work");
  expect(forged.tools.available()).toEqual([]);
  await act(async () => bad.unmount());
});

it("turning on working together tells the PC and shows where it is", async () => {
  const pc = fakeDevicePc();
  const link = pc.attach(
    new DeviceLinkClient(pc.link, memoryKV(), {
      now: () => ISSUED + 1_000,
      native: fakeDeviceNative().native,
      replyTimeoutMs: 40,
      helloEveryMs: 0,
    }),
  );
  const view = await may({ deviceLink: link, pcState: "online" });
  const name = "Work together with this phone";
  expect(on(view, name)).toBe(false);
  expect(pc.sent).toEqual([]);
  await act(async () => {
    button(view, name).props.onClick();
    await vi.waitFor(() => expect(link.snapshot().pc).not.toBeNull());
  });
  expect(on(view, name)).toBe(true);
  expect(words(view)).toContain("online, you're at it");
  expect(pc.types()).toEqual(["node.hello"]);
  await press(view, name);
  expect(link.on).toBe(false);
  await act(async () => view.unmount());
});
