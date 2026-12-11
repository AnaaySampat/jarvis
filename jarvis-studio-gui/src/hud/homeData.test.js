import { expect, it, vi } from "vitest";
import { runRoutine } from "./homeData";

it("a routine run from home is sent as that routine's turn, not the user's words", async () => {
  const runAction = vi.fn(async () => ({ ok: true, summary: "Turn on the lamp. Play jazz." }));
  const onSend = vi.fn();
  await runRoutine(runAction, onSend, "movie night");
  expect(runAction).toHaveBeenCalledWith({ type: "routine", do: "run", name: "movie night" });
  expect(onSend).toHaveBeenCalledWith(
    "Turn on the lamp. Play jazz.",
    "Run movie night",
    undefined,
    false,
    { routine: "movie night" },
  );
});

it("a routine that didn't load sends nothing", async () => {
  const onSend = vi.fn();
  await runRoutine(async () => ({ ok: false, summary: "No such routine." }), onSend, "x");
  expect(onSend).not.toHaveBeenCalled();
});
