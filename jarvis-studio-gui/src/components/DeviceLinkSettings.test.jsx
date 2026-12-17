import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import DeviceLinkSettings from "./DeviceLinkSettings";
import { DeviceLinkClient } from "../brain/remote/deviceLink";
import { ISSUED, fakeDeviceNative, fakeDevicePc } from "../brain/remote/deviceLink.fake";
import { memoryKV } from "../brain/remote/pcTools.fake";

const words = (node) =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(words).join("")
      : (node?.children || []).map(words).join("");

function client() {
  const pc = fakeDevicePc();
  const link = pc.attach(
    new DeviceLinkClient(pc.link, memoryKV(), {
      now: () => ISSUED + 1_000,
      native: fakeDeviceNative().native,
      replyTimeoutMs: 40,
      helloEveryMs: 0,
    }),
  );
  return { pc, link };
}

async function render(link, pcState = "online") {
  let view;
  await act(async () => {
    view = create(<DeviceLinkSettings deviceLink={link} pcState={pcState} />);
  });
  return view;
}

const toggle = (view) => view.root.findByProps({ role: "switch" });

it("shows nothing without a paired PC, or without the client", async () => {
  const { link } = client();
  expect((await render(link, "idle")).toJSON()).toBeNull();
  expect((await render(null)).toJSON()).toBeNull();
});

it("is off until turned on; turning it on tells the PC and shows its presence", async () => {
  const { link, pc } = client();
  const view = await render(link);
  expect(toggle(view).props.checked).toBe(false);
  expect(words(view.toJSON())).toContain("Let my phone and PC work together");
  expect(pc.sent).toEqual([]);

  await act(async () => {
    toggle(view).props.onChange({ target: { checked: true } });
    await vi.waitFor(() => expect(link.snapshot().pc).not.toBeNull());
  });
  expect(toggle(view).props.checked).toBe(true);
  expect(words(view.toJSON())).toContain("online, you're at it");
  expect(pc.types()).toEqual(["node.hello"]);
  expect(pc.invalid).toEqual([]);

  await act(async () => toggle(view).props.onChange({ target: { checked: false } }));
  expect(link.on).toBe(false);
  await act(async () => view.unmount());
});
