import { StrictMode } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HomeOrb from "./HomeOrb";

// A page small enough to count what the orb does to it: frames asked for, contexts, draws.
let frames, contexts, listeners, now, reduce, webgl, observers;

const target = () => ({
  on: {},
  addEventListener(n, f) {
    (this.on[n] ??= new Set()).add(f);
  },
  removeEventListener(n, f) {
    this.on[n]?.delete(f);
  },
  fire(n, e = {}) {
    [...(this.on[n] ?? [])].forEach((f) => f({ target: this, preventDefault() {}, ...e }));
  },
});

function fakeGL(canvas, attrs) {
  const gl = { draws: 0, lost: false, attrs };
  const answers = {
    getExtension: (n) =>
      n === "WEBGL_lose_context" ? { loseContext: () => (gl.lost = true) } : null,
    getProgramParameter: () => true,
    isContextLost: () => gl.lost,
    getContextAttributes: () => attrs,
    drawArrays: () => gl.draws++,
  };
  contexts.push(gl);
  gl.canvas = canvas;
  return new Proxy(gl, {
    get: (o, k) => (k in o ? o[k] : (answers[k] ?? (/^[A-Z_]+$/.test(k) ? k : () => ({})))),
  });
}

const element = () => ({
  ...target(),
  style: {},
  dataset: {},
  children: [],
  appendChild(c) {
    this.children.push(c);
    c.remove = () => this.children.splice(this.children.indexOf(c), 1);
  },
  setAttribute() {},
});

/** Lets the page run: each asked-for frame gets its turn, 34 ms apart. */
function run(n = 1, naps = true) {
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    now += 34;
    if (naps) vi.advanceTimersByTime(34);
    const due = [...frames.values()];
    frames.clear();
    due.forEach((f) => f(now));
    drawn += due.length;
  }
  return drawn;
}
const live = () => contexts.filter((c) => !c.lost);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  frames = new Map();
  contexts = [];
  listeners = { document: target(), window: target() };
  now = 1000;
  reduce = false;
  webgl = true;
  observers = 0;
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (f) => (frames.set(++id, f), id));
  vi.stubGlobal("cancelAnimationFrame", (i) => frames.delete(i));
  vi.stubGlobal("window", {
    ...listeners.window,
    devicePixelRatio: 2,
    matchMedia: () => ({ matches: reduce, addEventListener() {}, removeEventListener() {} }),
  });
  vi.stubGlobal("document", {
    ...listeners.document,
    hidden: false,
    createElement: () => {
      const c = element();
      c.getContext = (kind, attrs) => (kind === "webgl" && webgl ? fakeGL(c, attrs) : null);
      return c;
    },
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        observers++;
      }
      disconnect() {
        observers--;
      }
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const big = { x: 180, y: 300, r: 108, listen: 0, spin: 1, gain: 1 };
const docked = { x: 316, y: 732, r: 19, listen: 0, spin: 1, gain: 1 };

function mount(props = {}, strict = false) {
  const nodes = {};
  const ui = (p) => {
    const orb = <HomeOrb place={big} accent="#00e5ff" {...props} {...p} />;
    return strict ? <StrictMode>{orb}</StrictMode> : orb;
  };
  let page;
  act(() => {
    page = create(ui({}), {
      createNodeMock: (el) => (nodes[el.props.className] ??= element()),
    });
  });
  return {
    root: nodes.ho,
    ball: nodes["ho-ball"],
    holder: nodes["ho-gl"],
    set: (p) => act(() => page.update(ui(p))),
    leave: () => act(() => page.unmount()),
    page,
  };
}

describe("HomeOrb", () => {
  it("lets the page paint first, then draws", () => {
    const { root, holder, ball } = mount();
    run(1);
    expect(contexts).toHaveLength(0);
    expect(ball.style.transform).toContain("translate(180.00px, 300.00px)");
    run(6);
    expect("live" in root.dataset).toBe(true);
    expect(contexts[0].draws).toBeGreaterThan(0);
    // Only as large as the orb: 3 radii across, not the screen.
    expect(holder.children[0].width).toBeLessThan(700);
  });

  it("holds still once it's docked, and starts again when it leaves", () => {
    const orb = mount();
    run(10);
    orb.set({ place: docked });
    run(60);
    expect(run(20)).toBe(0);
    expect(orb.ball.style.transform).toContain("translate(316.00px, 732.00px)");
    orb.set({ place: big });
    expect(run(20)).toBe(20);
  });

  it("sleeps between frames instead of asking for every refresh", () => {
    const orb = mount();
    run(10);
    // The screen refreshes, but the nap isn't over.
    expect(run(5, false)).toBe(0);
    // A pause ends the nap too, and coming back asks only once.
    orb.set({ paused: true });
    expect(run(5)).toBe(0);
    orb.set({ paused: false });
    orb.set({ accent: "#ff0000" });
    expect(frames.size).toBe(1);
  });

  it("asks for no frames while paused or hidden", () => {
    const orb = mount();
    run(10);
    orb.set({ paused: true });
    expect(run(10)).toBe(0);
    orb.set({ paused: true, place: docked, accent: "#ff0000" });
    expect(run(10)).toBe(0);
    orb.set({ paused: false });
    expect(run(10)).toBe(10);
    document.hidden = true;
    listeners.document.fire.call(document, "visibilitychange");
    expect(run(10)).toBe(0);
    document.hidden = false;
    listeners.document.fire.call(document, "visibilitychange");
    expect(run(10)).toBe(10);
  });

  it("draws once per change under reduced motion, without easing", () => {
    reduce = true;
    const orb = mount();
    run(20);
    expect(run(10)).toBe(0);
    const before = contexts[0].draws;
    orb.set({ place: docked });
    expect(run(10)).toBe(1);
    expect(contexts[0].draws).toBe(before + 1);
    expect(orb.ball.style.transform).toContain("translate(316.00px, 732.00px)");
  });

  it("shows the plain orb while Android has the context, and comes back", () => {
    const { root, holder } = mount();
    run(10);
    const canvas = holder.children[0];
    contexts[0].lost = true;
    canvas.fire("webglcontextlost");
    expect("live" in root.dataset).toBe(false);
    run(3);
    expect(run(10)).toBe(0);
    contexts[0].lost = false;
    canvas.fire("webglcontextrestored");
    run(5);
    expect("live" in root.dataset).toBe(true);
    expect(contexts).toHaveLength(1);
  });

  it("still moves a visible orb without WebGL, and rests when it's there", () => {
    webgl = false;
    const orb = mount();
    run(5);
    expect(run(10)).toBe(0);
    orb.set({ place: docked });
    run(60);
    expect("live" in orb.root.dataset).toBe(false);
    expect(orb.ball.style.transform).toContain("translate(316.00px, 732.00px)");
    expect(run(10)).toBe(0);
  });

  it("leaves nothing behind, StrictMode's double mount included", () => {
    const orb = mount({}, true);
    run(10);
    expect(live()).toHaveLength(1);
    expect(orb.holder.children).toHaveLength(1);
    orb.leave();
    expect(live()).toHaveLength(0);
    expect(orb.holder.children).toHaveLength(0);
    expect(frames.size).toBe(0);
    expect(observers).toBe(0);
    expect(document.on.visibilitychange.size).toBe(0);
    expect(window.on.resize.size).toBe(0);
  });

  it("tells the page its second colour, on mount and when the accent changes", () => {
    const onLight = vi.fn();
    const orb = mount({ onLight });
    orb.set({ onLight });
    expect(onLight).toHaveBeenCalledTimes(1);
    orb.set({ onLight, accent: "#ffc16d" });
    expect(onLight).toHaveBeenCalledTimes(2);
    expect(onLight.mock.calls[1][0]).toMatch(/^rgb\(255 \d+ \d+\)$/);
  });

  it("keeps the ring's picture while it fades, and hides it in the bar", () => {
    const dial = { kind: "steps", done: 2, total: 4, running: true };
    const orb = mount({ dial });
    const svg = () => orb.page.root.findByType("svg");
    const arcs = () => svg().findAllByType("path").length;
    expect(svg().props["data-on"]).toBe("");
    expect(arcs()).toBe(3);
    orb.set({ dial: null });
    expect(svg().props["data-on"]).toBeUndefined();
    expect(arcs()).toBe(3);
    orb.set({ dial, place: docked });
    expect(svg().props["data-on"]).toBeUndefined();
  });
});
