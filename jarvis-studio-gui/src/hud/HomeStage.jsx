/* HomeStage.jsx — where the phone home's one orb is. The home marks the places the orb can
   go with data-orb (the middle of the greeting, under a request, the end of the bar); this
   finds the one that shows now, measures it and sends the orb there. So the layout stays
   ordinary CSS, and the orb follows it through large text, a keyboard or a short phone. */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import HomeOrb from "./homeOrb/HomeOrb";
import { DOCKED_R, placeIn } from "./homeView";

const AWAY = { r: 0, listen: 0, spin: 1, gain: 0 };

function findPlace(root, ringOf) {
  const home = root.getBoundingClientRect();
  if (!home.width || !home.height) return null;
  const at = (el) => {
    const b = el.getBoundingClientRect();
    return { x: b.x - home.x, y: b.y - home.y, width: b.width, height: b.height };
  };
  const slot = root.querySelector("[data-orb]:not([data-orb='dock'])");
  if (slot) {
    const mood = slot.dataset.orb;
    const place = placeIn(at(slot), mood, Boolean(ringOf(mood)));
    // Scrolled up behind the top bar it is out of sight, like what it stands in.
    if (place && place.y > place.r * 0.6) return { mood, place, fits: true };
  }
  const dock = root.querySelector("[data-orb='dock']");
  if (dock) {
    const b = at(dock);
    return {
      mood: "dock",
      fits: !slot,
      place: {
        x: b.x + b.width / 2,
        y: b.y + b.height / 2,
        r: DOCKED_R,
        listen: 0,
        spin: 1,
        gain: 1,
      },
    };
  }
  return { mood: "", place: AWAY, fits: !slot };
}

const same = (a, b) =>
  a === b ||
  (a && b && a.mood === b.mood && Object.keys(a.place).every((k) => a.place[k] === b.place[k]));

/** `rings`: the ring's model for each mood that has one ({hello, working}). `onFits` hears
 *  whether the page's place has room for the orb; without, the bar makes one for it. */
function HomeStage({ rootRef, rings = {}, accent, paused, onLight, onFits }) {
  const [at, setAt] = useState(null); // {mood, place}
  const [instant, setInstant] = useState(true);
  const live = useRef(rings);
  const drawn = useRef(null);
  useLayoutEffect(() => {
    live.current = rings;
  });

  const measure = useCallback(
    (jump) => {
      const root = rootRef.current;
      const found = root && findPlace(root, (mood) => live.current[mood]);
      if (!found) return;
      onFits?.(found.fits);
      // "Away" keeps the spot it was last in, so it fades there instead of flying off.
      const next =
        found.place === AWAY
          ? { ...found, place: { ...(drawn.current?.place || { x: 0, y: 0 }), ...AWAY } }
          : found;
      if (same(drawn.current, next)) return;
      // The same orb in the same role that only shifted (scrolled, resized) goes with its
      // place at once; a new role is a move you should see.
      setInstant(!drawn.current || (jump && drawn.current.mood === next.mood));
      drawn.current = next;
      setAt(next);
    },
    [rootRef, onFits],
  );

  // It is drawn again only when what it is given changes (memo); the page tells the rest.
  useLayoutEffect(() => measure(false));

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    let raf = 0,
      moved = false;
    // `jump`: the whole page moved (a scroll, the keyboard), so the orb goes along at once.
    const soon = (jump) => {
      moved = moved || jump;
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          measure(moved);
          moved = false;
        });
    };
    const scrolled = () => soon(true);
    // Every box that can move the orb's place, and the places themselves as they come and go.
    const sizes = new ResizeObserver((all) => soon(all.some((e) => e.target === root)));
    const watch = () => {
      sizes.disconnect();
      sizes.observe(root);
      root
        .querySelectorAll("[data-orb], .home-main, .ph, .ph-bar")
        .forEach((el) => sizes.observe(el));
    };
    const parts = new MutationObserver(() => {
      watch();
      soon(false);
    });
    parts.observe(root, { childList: true, subtree: true, attributeFilter: ["data-orb"] });
    root.addEventListener("scroll", scrolled, { capture: true, passive: true });
    watch();
    return () => {
      cancelAnimationFrame(raf);
      sizes.disconnect();
      parts.disconnect();
      root.removeEventListener("scroll", scrolled, { capture: true });
    };
  }, [rootRef, measure]);

  if (!at) return null;
  return (
    <HomeOrb
      place={at.place}
      instant={instant}
      accent={accent}
      paused={paused}
      dial={rings[at.mood] || null}
      onLight={onLight}
    />
  );
}

export default memo(HomeStage);
