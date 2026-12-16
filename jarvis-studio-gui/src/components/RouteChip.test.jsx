import { act, create } from "react-test-renderer";
import { afterEach, expect, it } from "vitest";
import RouteChip from "./RouteChip";
import { handsFreeFallback, handsFreePolicy, setHandsFreeNow } from "../brain/handsFree";

const on = { handsFree: true, conversationMode: false };
const route = (type, name = "", carMode = false) =>
  handsFreePolicy(
    { seq: 1, output: { type, name }, input: { type: "builtin_mic", name: "" }, carMode },
    on,
  );

let view;
const text = () => JSON.stringify(view.toJSON());
afterEach(async () => {
  await act(async () => view?.unmount());
  setHandsFreeNow(null);
});

it("shows where replies go only while hands-free is on, and follows the route", async () => {
  await act(async () => {
    view = create(<RouteChip />);
  });
  expect(view.toJSON()).toBeNull(); // the switch is off
  await act(async () => setHandsFreeNow(handsFreeFallback(false)));
  expect(view.toJSON()).toBeNull(); // no route read yet

  await act(async () => setHandsFreeNow(route("bluetooth_a2dp", "Galaxy Buds2")));
  expect(text()).toContain("Galaxy Buds2");
  expect(view.root.findByProps({ role: "status" }).props.className).toBe(
    "route-chip route-chip--earbuds is-live",
  );
  expect(view.root.findByProps({ role: "status" }).props.title).toBe(
    "Replies in Galaxy Buds2. Talk over JARVIS to cut it off.",
  );

  await act(async () => setHandsFreeNow(route("builtin_speaker")));
  expect(text()).toContain("Phone speaker");
  expect(view.root.findByProps({ role: "status" }).props.className).toBe(
    "route-chip route-chip--phone",
  );
});

it("says when it's driving, and why cutting in is off on the loudspeaker", async () => {
  await act(async () => {
    view = create(<RouteChip />);
  });
  const chip = () => view.root.findByProps({ role: "status" });
  await act(async () => setHandsFreeNow(route("bluetooth_a2dp", "", true)));
  expect(text()).toContain("Driving");
  expect(chip().props.title).toBe("Car. Driving: replies stay short and spoken.");
  await act(async () => setHandsFreeNow(route("builtin_speaker")));
  expect(chip().props.title).toBe(
    "Replies on Phone speaker. Cutting in needs earbuds or a headset.",
  );
});
