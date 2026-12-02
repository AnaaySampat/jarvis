import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ handler: null, registered: 0, unregister: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async (handler) => {
    native.handler = handler;
    native.registered++;
    return { unregister: native.unregister };
  }),
}));
import { useAndroidBack } from "./useAndroidBack";

function Panel({ open, onBack }) {
  useAndroidBack(open, onBack);
  return null;
}

it("sends Back only to the panel opened last, with one native listener", async () => {
  globalThis.window = { __TAURI_INTERNALS__: {} };
  const chat = vi.fn();
  const artifact = vi.fn();
  const panels = (artifactOpen) => (
    <>
      <Panel open onBack={chat} />
      <Panel open={artifactOpen} onBack={artifact} />
    </>
  );
  let view;
  await act(async () => {
    view = create(panels(false));
  });
  await act(async () => view.update(panels(true)));
  native.handler();
  expect(artifact).toHaveBeenCalledTimes(1);
  expect(chat).not.toHaveBeenCalled();
  expect(native.registered).toBe(1);

  await act(async () => view.update(panels(false)));
  native.handler();
  expect(chat).toHaveBeenCalledTimes(1);

  await act(async () => view.unmount());
  expect(native.unregister).toHaveBeenCalledTimes(1);
  delete globalThis.window;
});
