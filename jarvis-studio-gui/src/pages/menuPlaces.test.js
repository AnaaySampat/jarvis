import { describe, expect, it } from "vitest";
import { menuPlaces } from "./menuPlaces";

const nav = {};
const lines = (facts) =>
  Object.fromEntries(menuPlaces({ nav, ...facts }).map((p) => [p.name, p.line]));

describe("menuPlaces", () => {
  it("says only what is known", () => {
    expect(lines({})).toEqual({
      Today: "Nothing planned",
      Chats: "",
      Memory: "",
      Automations: "",
      Devices: "Just this phone",
      Settings: "",
    });
  });

  it("says what is going on in each place now", () => {
    const events = [
      { label: "Dentist", time: "10:00", source: "agenda" },
      { label: "bedtime", time: "23:00", source: "routine" },
    ];
    expect(
      lines({
        events,
        conversations: [{ title: "Trains to Bath" }, { title: "Older" }],
        memory: { facts: [{ text: "a" }] },
        pcConfig: { host: "x" },
        pcState: "offline",
        muted: true,
      }),
    ).toEqual({
      Today: "Dentist at 10:00",
      Chats: "Trains to Bath",
      Memory: "1 thing you told me",
      Automations: "bedtime at 23:00",
      Devices: "Your PC isn’t reachable",
      Settings: "I answer in words only",
    });
  });

  it("puts a running task before what is planned", () => {
    expect(lines({ task: { goal: "Book the 8:22" }, events: [] }).Today).toBe("Book the 8:22");
  });
});
