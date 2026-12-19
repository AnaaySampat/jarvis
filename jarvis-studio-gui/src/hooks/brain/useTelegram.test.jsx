import { act, create } from "react-test-renderer";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// TelegramBot.kt: what it was told, what it has queued, and what it sent back.
const native = vi.hoisted(() => ({
  config: [],
  replies: [],
  poll: { boot: 1, seq: 0, state: "ok", bot: "jarvis_bot", commands: [], strangers: [] },
}));
vi.mock("../../brain/tools/httpClient", () => ({ inTauri: () => true }));
vi.mock("../../brain/platform", () => ({
  telegramConfig: vi.fn(async (enabled, allowed) => {
    native.config.push({ enabled, allowed });
    return { ok: true, state: enabled ? "ok" : "", bot: "jarvis_bot" };
  }),
  pollTelegram: vi.fn(async () => {
    const res = native.poll;
    native.poll = { ...res, commands: [] };
    return res;
  }),
  telegramReply: vi.fn(async (seq, text) => {
    native.replies.push({ seq, text });
    return { ok: true, summary: "sent" };
  }),
}));

import { useTelegram } from "./useTelegram";

let hook;
let view;
const asked = [];
const brainRef = {
  current: {
    askFromTelegram: vi.fn(async (text, sender) => {
      asked.push({ text, sender });
      return { reply: "Timer set for 5 minutes.", ok: true };
    }),
  },
};
const chats = [];
const beginChat = vi.fn(async (text, display) => {
  chats.push(display);
  return { request: {}, finish: vi.fn(async () => {}) };
});

/** What useStoredConfig holds once Keystore's secrets are read. */
const READY = { telegramOn: true, telegramAllowed: "123456", telegramToken: "111:AAtest" };

function Harness({ stored }) {
  const current = useTelegram({
    stored,
    busyRef: { current: false },
    brainRef,
    phoneTaskStopRef: { current: false },
    setStatus: () => {},
    beginChat,
    pushWarning: () => {},
  });
  useEffect(() => {
    hook = current;
  }, [current]);
  return null;
}

beforeEach(() => {
  native.config = [];
  native.replies = [];
  asked.length = 0;
  chats.length = 0;
});
afterEach(async () => {
  await act(async () => view?.unmount());
});

it("tells native the switch and the allow list, and runs a message as a scoped turn", async () => {
  native.poll = {
    boot: 1,
    seq: 1,
    state: "ok",
    bot: "jarvis_bot",
    commands: [{ seq: 1, sender: "Asha R", userId: 123456, text: "timer 5 min", at: Date.now() }],
    strangers: [{ id: 555555, name: "@stranger", at: Date.now() }],
  };
  await act(async () => {
    view = create(<Harness stored={READY} />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(native.config[0]).toEqual({ enabled: true, allowed: "123456" });
  expect(asked).toEqual([{ text: "timer 5 min", sender: "Asha R" }]);
  expect(chats).toEqual(["✈️ Telegram from Asha R: timer 5 min"]);
  expect(native.replies).toEqual([{ seq: 1, text: "Timer set for 5 minutes." }]);
  expect(hook.telegram).toMatchObject({ state: "ok", bot: "jarvis_bot" });
  expect(hook.telegram.strangers.map((s) => s.id)).toEqual([555555]);
});

it("leaves what a restart kept waiting until the keys are read", async () => {
  native.poll = {
    boot: 3,
    seq: 1,
    state: "ok",
    bot: "jarvis_bot",
    commands: [{ seq: 1, sender: "Asha R", userId: 123456, text: "weather", at: Date.now() }],
    strangers: [],
  };
  const settle = () => act(() => new Promise((r) => setTimeout(r, 20)));
  await act(async () => {
    view = create(<Harness stored={{ ...READY, telegramToken: undefined }} />);
  });
  await settle();
  // Not even polled: a polled command counts as handed over, and wouldn't survive a restart.
  expect(native.poll.commands).toHaveLength(1);
  expect(asked).toEqual([]);
  await act(async () => view.update(<Harness stored={READY} />));
  await settle();
  expect(asked).toEqual([{ text: "weather", sender: "Asha R" }]);
});

it("tells the sender a message that waited too long, without running it", async () => {
  native.poll = {
    boot: 2,
    seq: 1,
    state: "ok",
    bot: "jarvis_bot",
    commands: [
      {
        seq: 1,
        sender: "Asha R",
        userId: 123456,
        text: "lights off",
        at: Date.now() - 60 * 60_000,
      },
    ],
    strangers: [],
  };
  await act(async () => {
    view = create(<Harness stored={READY} />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(asked).toEqual([]);
  expect(native.replies[0].text).toMatch(/asleep/);
});

it("stays quiet when switched off", async () => {
  await act(async () => {
    view = create(<Harness stored={{}} />);
  });
  expect(native.config[0]).toEqual({ enabled: false, allowed: "" });
  expect(hook.telegram).toEqual({ state: "", bot: "", strangers: [] });
});
