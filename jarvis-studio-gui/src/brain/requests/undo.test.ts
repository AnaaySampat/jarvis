import { describe, expect, it } from "vitest";
import { UNDO_WINDOW_MS, noteUndo, undoFor, type UndoSlot } from "./undo";
import { undoCall } from "../platform";

const back = { id: "undo", name: "device_control", args: { action: "dnd_off" } };

describe("the latest undoable change", () => {
  it("is kept from a change that worked, and only while it's recent", () => {
    const ctx: { undo: UndoSlot } = { undo: {} };
    noteUndo(ctx.undo, { ok: false, summary: "No.", data: { undo: back } }, 0);
    expect(undoFor(ctx, 0)).toBeUndefined();
    noteUndo(ctx.undo, { ok: true, summary: "Do Not Disturb is on.", data: { undo: back } }, 0);
    expect(undoFor(ctx, UNDO_WINDOW_MS)).toEqual(back);
    expect(undoFor(ctx, UNDO_WINDOW_MS + 1)).toBeUndefined();
    // A change with nothing to put back leaves the last one as it was.
    noteUndo(ctx.undo, { ok: true, summary: "Flashlight on." }, 10);
    expect(undoFor(ctx, 10)).toEqual(back);
  });
});

describe("undoCall (native's way back, as a call)", () => {
  it("reads a device action or a media volume, and nothing else", () => {
    expect(undoCall({ kind: "device", action: "brightness", value: -1 })).toEqual({
      id: "undo",
      name: "device_control",
      args: { action: "brightness", value: -1 },
    });
    expect(undoCall({ kind: "volume", level: 47 })).toEqual({
      id: "undo",
      name: "set_volume",
      args: { level: 47 },
    });
    for (const odd of [
      null,
      "dnd_off",
      { kind: "device" },
      { kind: "volume", level: 140 },
      { kind: "call", to: "Mum" },
    ])
      expect(undoCall(odd)).toBeUndefined();
  });
});
