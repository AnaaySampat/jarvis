import assert from "node:assert/strict";
import test from "node:test";
import { notificationTap } from "./run.mjs";

test("Home can close the shade before Allow appears", async () => {
  const commands = [];
  let taps = 0;
  await notificationTap({
    shell: async (...args) => commands.push(args.at(-1)),
    async press(label, where) {
      assert.equal(label, "Allow");
      assert.ok(where({pkg:"com.android.systemui"}));
      if (commands.length === 1) throw Error("not on screen");
      taps++;
      return true;
    },
  },"Allow");
  assert.deepEqual(commands,["expand-notifications","expand-notifications","collapse"]);
  assert.equal(taps,1);
});

test("a lost tap response never repeats the approval", async () => {
  let attempts = 0;
  await assert.rejects(notificationTap({
    shell: async () => {},
    async press() {
      if (++attempts === 1) throw Error("lost response");
      return true;
    },
  },"Allow"), /lost response/);
  assert.equal(attempts,1);
});
