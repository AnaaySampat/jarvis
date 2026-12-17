import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import PcToolsSettings from "./PcToolsSettings";
import { PcToolsClient } from "../brain/remote/pcTools";
import { ISSUED, LISTINGS, fakePc, memoryKV } from "../brain/remote/pcTools.fake";

const words = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(words).join("")
      : (node?.children || []).map(words).join("");

function client(listing) {
  const pc = fakePc(listing ? { listing } : {});
  const tools = pc.attach(new PcToolsClient(pc.link, memoryKV(), { now: () => ISSUED + 1_000 }));
  return { pc, tools };
}

async function render(tools, pcState = "online") {
  let view;
  await act(async () => {
    view = create(<PcToolsSettings pcTools={tools} pcState={pcState} />);
  });
  return view;
}

const toggle = (view) => view.root.findByProps({ role: "switch" });

it("shows nothing without a paired PC, or on a build without the client", async () => {
  const { tools } = client();
  expect((await render(tools, "idle")).toJSON()).toBeNull();
  expect((await render(null)).toJSON()).toBeNull();
});

it("is off until turned on, then lists the tools the PC's signed listing offered", async () => {
  const { tools, pc } = client();
  const view = await render(tools);
  expect(toggle(view).props.checked).toBe(false);
  expect(words(view.toJSON())).toContain("Let JARVIS use my PC's read-only tools");
  expect(pc.sent).toEqual([]);

  await act(async () => {
    toggle(view).props.onChange({ target: { checked: true } });
    await vi.waitFor(() => expect(tools.snapshot().status).toBe("ready"));
  });
  const text = words(view.toJSON());
  expect(toggle(view).props.checked).toBe(true);
  expect(text).toContain("2 read-only tools from your PC.");
  expect(text).toContain("gmail.search (Gmail)");
  expect(text).toContain("calendar.list_events");
  expect(pc.sent.map((m) => m.type)).toEqual(["tools.list"]);

  await act(async () => toggle(view).props.onChange({ target: { checked: false } }));
  expect(words(view.toJSON())).not.toContain("gmail.search");
  expect(tools.available()).toEqual([]);
  await act(async () => view.unmount());
});

it("shows what it refused, and why", async () => {
  const { tools } = client(LISTINGS[2]);
  await tools.setOn(true);
  const view = await render(tools);
  const text = words(view.toJSON());
  expect(text).toContain("Refused");
  expect(text).toMatch(/gmail\.send: .+/);
  expect(tools.available().map((t) => t.name)).not.toContain("gmail.send");
  await act(async () => view.unmount());
});

it("says so when the listing doesn't verify, and offers no tools", async () => {
  const { tools } = client(LISTINGS[1]);
  await tools.setOn(true);
  const view = await render(tools);
  expect(view.root.findAllByProps({ className: "sp-warn" }).length).toBeGreaterThan(0);
  expect(words(view.toJSON())).not.toContain("Tools JARVIS may use");
  expect(tools.available()).toEqual([]);
  await act(async () => view.unmount());
});

it("checks again on request, only while the PC is connected", async () => {
  const { tools, pc } = client();
  await tools.setOn(true);
  const button = async (pcState) => {
    const view = await render(tools, pcState);
    const b = view.root.findAll((n) => n.type === "button" && words(n) === "Check again")[0];
    return { view, b };
  };
  const offline = await button("offline");
  expect(offline.b.props.disabled).toBe(true);
  const online = await button("online");
  expect(online.b.props.disabled).toBe(false);
  await act(async () => {
    online.b.props.onClick();
    await vi.waitFor(() => expect(tools.snapshot().status).toBe("ready"));
  });
  expect(pc.sent.map((m) => m.type)).toEqual(["tools.list", "tools.list"]);
  await act(async () => {
    offline.view.unmount();
    online.view.unmount();
  });
});
