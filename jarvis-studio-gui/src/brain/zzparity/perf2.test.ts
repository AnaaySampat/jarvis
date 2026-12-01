// THROWAWAY: where a quota call's time goes.
import { it } from "vitest";
import { coreCall } from "../core";

const time = (label: string, f: () => unknown, calls = 3000) => {
  const t0 = performance.now();
  for (let i = 0; i < calls; i++) f();
  console.log(`${label}: ${(((performance.now() - t0) / calls) * 1000).toFixed(1)} µs/call`);
};

it("breakdown", () => {
  const routes = Array.from({ length: 40 }, (_, i) => ({
    provider: "groq",
    model: `vendor/some-model-name-${i}:free`,
    keyIndex: i % 2,
  }));
  let full = "";
  for (const r of routes)
    full = coreCall<{ book: string }>("routing.quota_bench", full, r, {}, 1).book;
  console.log("book text bytes", full.length, JSON.stringify(full).length);
  time("echo 1", () => coreCall("core.echo", 1));
  time("echo text", () => coreCall("core.echo", full));
  time("route_key", () => coreCall("routing.route_key", routes[0]));
  time("soonest_reset", () => coreCall("routing.quota_soonest_reset", full, 2));
  time("usable", () => coreCall("routing.quota_usable", full, routes[3], 2));
  time("ready_in", () => coreCall("routing.quota_ready_in", full, routes[3], 2));
  time("ready_in no book", () => coreCall("routing.quota_ready_in", "", routes[3], 2));
});
