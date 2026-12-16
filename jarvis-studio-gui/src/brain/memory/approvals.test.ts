import { beforeEach, describe, expect, it } from "vitest";
import { APPROVALS_KEY, listApprovals, noteApproval, usualApprovals } from "./approvals";

describe("the approval ledger", () => {
  beforeEach(() => {
    if (typeof localStorage !== "undefined") localStorage.removeItem(APPROVALS_KEY);
  });

  it("records answers and groups them into what you usually approve", () => {
    noteApproval({ kind: "message", contact: "Mum", app: "whatsapp", yes: true }, 1);
    noteApproval({ kind: "message", contact: "mum", app: "whatsapp", yes: true }, 2);
    noteApproval(
      { kind: "call", contact: "Dad", app: "phone", yes: false, via: "notification" },
      3,
    );
    noteApproval({ kind: "pc", app: "pc", yes: true }, 4);

    expect(listApprovals()).toHaveLength(4);
    expect(listApprovals()[2]).toEqual({
      kind: "call",
      contact: "Dad",
      app: "phone",
      yes: false,
      via: "notification",
      at: 3,
    });
    const rows = usualApprovals();
    expect(rows.map((r) => r.label)).toEqual([
      "Messages to mum on WhatsApp",
      "Actions on your PC",
      "Calls to Dad",
    ]);
    expect(rows[0]).toMatchObject({ yes: 2, no: 0, streak: 2, last: 2 });
    expect(rows[2]).toMatchObject({ yes: 0, no: 1, streak: 0 });
  });

  it("ignores a corrupt store instead of throwing", () => {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(APPROVALS_KEY, "{not json");
    expect(usualApprovals()).toEqual([]);
    noteApproval({ kind: "task", yes: true }, 5);
    expect(usualApprovals()).toHaveLength(1);
  });
});
