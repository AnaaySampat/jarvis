// THROWAWAY: cost of the per-route reads on a realistic and a large book.
import { it } from "vitest";
import * as oldQ from "./old_quota";
import * as newQ from "../quota";

function fill(q: typeof newQ | typeof oldQ, n: number) {
  q.setStorage(null);
  q.reset();
  const routes = Array.from({ length: n }, (_, i) => ({
    provider: i % 3 ? "groq" : "openrouter",
    model: `vendor/some-model-name-${i}:free`,
    keyIndex: i % 2,
  }));
  routes.forEach((r, i) => {
    if (i % 2) q.bench(r);
    else
      q.noteResponse(r, 200, {
        get: (k) => (k.includes("remaining") ? "100" : k.includes("reset") ? "30s" : null),
      });
  });
  return routes;
}

for (const n of [10, 40, 120]) {
  it(`usable() on a book with ${n} routes`, () => {
    for (const q of [oldQ, newQ]) {
      const routes = fill(q, n);
      const calls = 3000;
      const t0 = performance.now();
      for (let i = 0; i < calls; i++) q.usable(routes[i % routes.length]!);
      const t1 = performance.now();
      const name = q === newQ ? "rust" : "ts  ";
      console.log(`${name} n=${n}: ${(((t1 - t0) / calls) * 1000).toFixed(1)} µs/call`);
    }
  });
}
