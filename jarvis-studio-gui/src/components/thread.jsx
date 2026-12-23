/* thread.jsx — everything the phone's pages draw by hand. The orb is made of thread, and the
   same thread is used wherever something is measured or happens in order: a level, a test.
   Nothing here is decoration. Colours and strokes are page.css's. */
import { useId } from "react";

const f = (n) => Math.round(n * 10) / 10;
const line = (fn, from, to, step) => {
  let d = "";
  for (let x = from; x < to; x += step) d += `${d ? "L" : "M"}${f(x)} ${f(fn(x))}`;
  return `${d}L${f(to)} ${f(fn(to))}`;
};

/** A level, 0 to 100: the thread is loose up to the value and pulled flat after it. */
export function Strand({ value }) {
  const X = Math.max(1, value * 3),
    amp = 3 + value * 0.1;
  const wave = (k) => (x) =>
    22 + (k / 4) * amp * Math.sin((Math.PI * x) / X) ** 0.7 * Math.cos((x / 300) * 13 + k * 0.32);
  return (
    <svg className="pg-thread" viewBox="0 0 300 44" preserveAspectRatio="none" aria-hidden="true">
      <path className="t-rest" d={`M${f(X)} 22H300`} />
      {[-4, -3, -2, -1, 0, 1, 2, 3, 4].map((k) => (
        <path
          key={k}
          className="t-live"
          style={{ opacity: f(1 - Math.abs(k) * 0.17) }}
          d={line(wave(k), 0, X, 3)}
        />
      ))}
    </svg>
  );
}

const hump = (x, at, w, h) => h * Math.exp(-(((x - at) / w) ** 2));
const loud = (x) =>
  1.2 +
  hump(x, 52, 17, 21) +
  hump(x, 78, 9, 9) +
  hump(x, 140, 20, 33) +
  hump(x, 172, 10, 15) +
  hump(x, 212, 14, 22) +
  hump(x, 246, 13, 8);
const HEARD = Array.from({ length: 11 }, (_, i) =>
  line((x) => 40 + ((i - 5) / 5) * loud(x) * Math.cos(x * 0.21 + i * 0.5), 0, 300, 2),
);

/** "Hey Jarvis" as JARVIS hears it, for a sensitivity of 0 to 100: what sticks out past the
 *  two lines is what wakes it. A drawing, not a recording. */
export function Heard({ value }) {
  const id = useId();
  const cut = 33 - value * 0.28;
  const all = HEARD.map((d, i) => <path key={i} d={d} />);
  return (
    <svg
      className="pg-thread pg-thread--tall"
      viewBox="0 0 300 80"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <clipPath id={id}>
        <path d={`M0 0H300V${f(40 - cut)}H0zM0 ${f(40 + cut)}H300V80H0z`} />
      </clipPath>
      <g className="t-quiet">{all}</g>
      <g className="t-live" clipPath={`url(#${id})`}>
        {all}
      </g>
      <path className="t-cut" d={`M0 ${f(40 - cut)}H300M0 ${f(40 + cut)}H300`} />
    </svg>
  );
}

/** Test runs that passed, of three: each adds a strand, and three make a braid that holds. */
export function Braid({ passed, small = false }) {
  const W = small ? 60 : 316,
    H = small ? 16 : 30,
    a = small ? 4.5 : 9,
    turns = small ? 0.19 : 0.074;
  return (
    <svg
      className={`pg-braid${small ? " pg-braid--small" : ""}`}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${passed} of 3 test runs passed`}
    >
      {[2, 1, 0].map((i) => (
        <path
          key={i}
          className={i < passed ? "is-in" : ""}
          d={line((x) => H / 2 + a * Math.sin(x * turns + (i * Math.PI * 2) / 3), 1, W - 1, 2)}
        />
      ))}
    </svg>
  );
}

const box = (body) => (
  <svg className="pg-thing" viewBox="0 0 72 52" aria-hidden="true">
    {body}
  </svg>
);

/** The phone, with its battery as full as it is (0 to 100; null = not known). */
export function PhoneThing({ battery = null }) {
  const h = battery == null ? 0 : (Math.max(0, Math.min(100, battery)) / 100) * 38;
  return box(
    <>
      <rect x="25" y="2" width="23" height="48" rx="5" />
      {h > 0 && <rect className="is-fill" x="28" y={f(47 - h)} width="17" height={f(h)} rx="2" />}
      <path d="M34 5.500h5" />
    </>,
  );
}
/** `on`: it is there now. */
export function PcThing({ on }) {
  return box(
    <>
      <rect x="9" y="4" width="54" height="34" rx="3" />
      <path d="M3 45h66l-3 3.500H6z" />
      {on && (
        <>
          <rect className="is-fill" x="14" y="9" width="25" height="18" rx="1.5" />
          <path className="is-lit" d="M43 11h14M43 15.500h10M43 20h12M14 32.500h44" />
        </>
      )}
    </>,
  );
}
export function TvThing({ on }) {
  return box(
    <>
      <rect x="2" y="5" width="68" height="38" rx="2.5" />
      <path d="m17 43-3 6m41-6 3 6" />
      {on && <rect className="is-fill" x="6" y="9" width="60" height="30" rx="1" />}
    </>,
  );
}
export function SpeakerThing({ on }) {
  return box(
    <>
      <rect x="22" y="3" width="28" height="46" rx="8" />
      <circle cx="36" cy="33" r="9" />
      {on && <circle className="is-fill" cx="36" cy="33" r="3.5" />}
      <circle cx="36" cy="14" r="3.5" />
    </>,
  );
}
