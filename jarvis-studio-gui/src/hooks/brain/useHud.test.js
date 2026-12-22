import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { useHud } from "./useHud";

it("updates the saved home location only after a successful pin or clear", () => {
  const sendManualLocation = vi.fn();
  let dispatch;
  function Probe() {
    dispatch = useHud({ sendManualLocation, syncMemoryRef: { current: null } }).onDispatched;
    return null;
  }
  renderToString(createElement(Probe));
  dispatch({ type: "set_location", place: "Atlantis" }, { ok: false });
  dispatch({ type: "set_location", do: "set", place: "London" }, { ok: true });
  dispatch({ type: "set_location", do: "clear" }, { ok: true });
  expect(sendManualLocation.mock.calls).toEqual([[{ place: "London" }], [{ clear: true }]]);
});
