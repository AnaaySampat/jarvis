/* Dial.jsx — draws the ring round the orb (ring.js has the numbers). The engine carries it
   along with the orb. For the eye only: the home says the same in words. */

import { forwardRef, memo, useMemo, useState } from "react";
import { DOCKED_R } from "./engine";
import { ringFor } from "./ring";

function Shapes({ ring }) {
  if (!ring) return null;
  if (ring.kind === "day") {
    return (
      <>
        <path className="ho-tick" d={ring.minutes} />
        <path className="ho-tick ho-tick--hour" d={ring.hours} />
        <path className="ho-tick ho-tick--lit" d={ring.until} />
        <path className="ho-tick ho-tick--now" d={ring.now} />
        {/* the soonest is drawn last, on top of a neighbour it touches */}
        {[...ring.dots].reverse().map(([x, y]) => (
          <circle key={`${x} ${y}`} cx={x} cy={y} r="4.2" />
        ))}
        {ring.labels.map((l) => (
          <text key={`${l.x} ${l.y}`} x={l.x} y={l.y} fontSize={l.size} textAnchor="middle">
            {l.text}
          </text>
        ))}
      </>
    );
  }
  const thin = ring.thin ? " ho-step--thin" : "";
  return (
    <g className="ho-steps" style={{ transform: `rotate(${ring.spin ?? 0}deg)` }}>
      {ring.todo ? <path className="ho-step" d={ring.todo} /> : null}
      {ring.done ? <path className={`ho-step ho-step--done${thin}`} d={ring.done} /> : null}
      {ring.now ? <path className={`ho-step ho-step--now${thin}`} d={ring.now} /> : null}
    </g>
  );
}

const Dial = forwardRef(function Dial({ model, x, r, width }, ref) {
  const on = Boolean(model) && r >= DOCKED_R;
  // While it fades out it keeps showing what it showed; r is the size it was drawn for.
  const wanted = on ? JSON.stringify([model, Math.round(x), Math.round(r * 10) / 10, width]) : null;
  const [shown, setShown] = useState(wanted);
  if (wanted && wanted !== shown) setShown(wanted);
  const ring = useMemo(() => {
    if (!shown) return null;
    const [m, at, size, w] = JSON.parse(shown);
    return ringFor(m, { r: size, left: at, right: w ? w - at : at });
  }, [shown]);
  return (
    <svg
      ref={ref}
      className="ho-dial"
      data-on={on ? "" : undefined}
      viewBox="-160 -160 320 320"
      aria-hidden="true"
    >
      <Shapes ring={ring} />
    </svg>
  );
});

export default memo(Dial);
