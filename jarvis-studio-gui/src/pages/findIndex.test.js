import { expect, it, vi } from "vitest";
import { find, findIndex } from "./findIndex";

const nav = Object.fromEntries(
  "today chats conversation artifacts memory automations ideas devices phone settings help notices"
    .split(" ")
    .map((n) => [n, vi.fn()]),
);
const chat = {
  conversations: [{ id: "c1", title: "Morning trains to Bath" }],
  onOpenConversation: vi.fn(),
};
const index = findIndex({
  nav,
  chat,
  settings: [["voice", "Voice", "volume", "wake word hey jarvis"]],
  routines: [{ name: "movie night" }],
  memory: { facts: [{ text: "Nina’s birthday is 4 May" }], playbooks: [] },
});
const names = (q) => find(index, q).map(([name]) => name);

it("finds pages, settings, chats, automations and facts, by name or by another word", () => {
  expect(names("voi")).toEqual(["Voice"]);
  expect(names("wake word")).toEqual(["Voice"]);
  expect(names("trains")).toEqual(["Morning trains to Bath"]);
  expect(names("movie")).toEqual(["Movie night"]);
  expect(names("nina's")).toEqual(["Nina’s birthday is 4 May"]);
  expect(names("wifi")).toEqual(["This phone"]);
  expect(names("")).toEqual([]);
  expect(names("fax machine")).toEqual([]);
});

it("puts the page called that first, and opens what it names", () => {
  expect(names("chat")[0]).toBe("Chats");
  find(index, "trains")[0][3]();
  expect(chat.onOpenConversation).toHaveBeenCalledWith("c1");
  expect(nav.conversation).toHaveBeenCalled();
  find(index, "voice")[0][3]();
  expect(nav.settings).toHaveBeenCalledWith("voice");
});
