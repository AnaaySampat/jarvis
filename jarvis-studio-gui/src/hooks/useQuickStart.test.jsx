import { act, create } from "react-test-renderer";
import { expect, it } from "vitest";
import { useQuickStart } from "./useQuickStart";

it("stays closed on first launch and opens only when replayed", async () => {
  let state;
  function Harness() { state = useQuickStart(); return null; }
  let view;
  await act(async () => { view = create(<Harness />); });
  expect(state.open).toBe(false);
  await act(async () => state.replay());
  expect(state.open).toBe(true);
  await act(async () => state.finish());
  expect(state.open).toBe(false);
  await act(async () => view.unmount());
});
