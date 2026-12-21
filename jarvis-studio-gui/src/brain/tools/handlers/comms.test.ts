import { expect, it, vi } from "vitest";
import { comm } from "./comms";
import type { DispatchDeps } from "./shared";

const noted = vi.hoisted(() => vi.fn());
vi.mock("../../memory/contactChoices", async (load) => ({
  ...(await load<typeof import("../../memory/contactChoices")>()),
  noteContactSent: noted,
}));

function phone(decision: string) {
  const direct = {
    resolveContact: async () => ({ ok: true, target: { name: "Papa", app: "whatsapp" } }),
    pickMedia: async () => ({ ok: true, names: ["photo.jpg"], label: "1 photo", path: "/photo", bytes: 12 }),
    decisions: {
      open: async () => "d1",
      answer: async () => ({ ok: true, summary: "Attached." }),
      status: async () => ({ state: "done", ok: true, summary: "Attached." }),
    },
  };
  return { platform: { direct }, authorizePhoneAction: async () => decision } as unknown as DispatchDeps;
}

const photo = { type: "message", to: "Papa", pickPhotos: true };

it.each(["allow", "elsewhere"])("doesn't learn a send from an attachment (%s)", async (decision) => {
  noted.mockClear();
  expect(await comm(photo, phone(decision))).toMatchObject({ data: { sent: false } });
  expect(noted).not.toHaveBeenCalled();
});

it("distinguishes accepting a file from sending it", async () => {
  const result = await comm(photo, phone("unanswered"));
  expect(result.error).toBe("approval_parked");
  expect(result.summary).toContain("tap Send in WhatsApp");
});

it("says nobody was called when a contact question is parked", async () => {
  const deps = phone("unanswered");
  Object.assign(deps.platform.direct, {
    resolveContact: async () => ({ ok: false, error: "ambiguous", names: ["Rahul Shah", "Rahul Das"] }),
  });
  deps.askPhoneChoice = async () => "unanswered";
  const result = await comm({ type: "call", to: "Rahul" }, deps);
  expect(result.summary).toContain("I haven't called anyone");
});
