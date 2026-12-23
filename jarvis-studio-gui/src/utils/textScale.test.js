import { expect, it } from "vitest";
import { followTextScale } from "./textScale";

/** A page whose words are enlarged by `zoom`, as Android's text size does. */
function page(zoom) {
  const vars = {};
  const on = {};
  return {
    vars,
    zoom,
    visibilityState: "visible",
    createElement: () => ({ style: {}, remove() {} }),
    body: {
      append(el) {
        el.offsetHeight = Math.round(100 * this.of.zoom);
      },
    },
    documentElement: { style: { setProperty: (k, v) => (vars[k] = v) } },
    addEventListener: (name, f) => (on[name] = f),
    back() {
      on.visibilitychange();
    },
  };
}

it("follows the phone's text size, also when it changed while JARVIS was away", () => {
  const doc = page(1.3);
  doc.body.of = doc;
  followTextScale(doc);
  expect(doc.vars["--j-scale"]).toBe("1.3");
  doc.zoom = 1;
  doc.visibilityState = "hidden";
  doc.back();
  expect(doc.vars["--j-scale"]).toBe("1.3");
  doc.visibilityState = "visible";
  doc.back();
  expect(doc.vars["--j-scale"]).toBe("1");
});
