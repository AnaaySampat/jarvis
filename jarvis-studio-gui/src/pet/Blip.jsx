/* Blip.jsx — JARVIS's companion, drawn. A small hover-drone: a rounded shell, a dark
   visor with two LED eyes in the HUD's accent colour, fins, an antenna and a thruster
   glow. It only draws; what it looks like, its mood and what it does are decided by the
   core's `pet` domain (pet.ts, core/src/pet.rs) and timed by usePet.js. All motion is in
   pet.css, and none of it plays under prefers-reduced-motion. */
import { useId, useRef } from "react";
import "./pet.css";

const HOLD_MS = 550;
// Eye centres on the visor.
const EYES = [42, 58];
const EYE_Y = 50;

/** Which eyes a mood or an act shows. */
function eyeShape(mood, act) {
  if (act === "dizzy") return "spiral";
  if (act === "pet" || act === "wave") return "happy";
  if (act === "startle" || act === "wake") return "wide";
  if (act === "doze" || act === "yawn") return "closed";
  switch (mood) {
    case "booting":
      return "boot";
    case "proud":
    case "content":
      return "happy";
    case "sleepy":
      return "closed";
    case "concerned":
      return "sad";
    case "worried":
      return "small";
    case "listening":
      return "wide";
    case "working":
      return "focus";
    case "unsure":
      return "odd";
    default:
      return "open";
  }
}

function Eye({ shape, cx, side }) {
  const y = EYE_Y;
  switch (shape) {
    case "wide":
      return <circle className="blip-eye" cx={cx} cy={y} r="5.4" />;
    case "small":
      return <circle className="blip-eye" cx={cx} cy={y + 1} r="3" />;
    case "happy":
      return (
        <path
          className="blip-eye blip-eye--line"
          d={`M${cx - 4.5} ${y + 2} Q${cx} ${y - 5} ${cx + 4.5} ${y + 2}`}
        />
      );
    case "closed":
      return (
        <path
          className="blip-eye blip-eye--line"
          d={`M${cx - 4.5} ${y + 1} Q${cx} ${y + 4} ${cx + 4.5} ${y + 1}`}
        />
      );
    case "sad": {
      // A flat lid slanting down to the outside.
      const out = side < 0 ? -1 : 1;
      return (
        <path
          className="blip-eye"
          d={`M${cx - 3.8} ${y - (out < 0 ? 0.5 : 3.5)} L${cx + 3.8} ${y - (out < 0 ? 3.5 : 0.5)} L${cx + 3.8} ${y + 3} Q${cx} ${y + 6.5} ${cx - 3.8} ${y + 3} Z`}
        />
      );
    }
    case "focus":
      return <rect className="blip-eye" x={cx - 4.5} y={y - 1.8} width="9" height="3.6" rx="1.8" />;
    case "odd":
      return side < 0 ? (
        <rect className="blip-eye" x={cx - 3.5} y={y - 5.5} width="7" height="11" rx="3.5" />
      ) : (
        <circle className="blip-eye" cx={cx} cy={y + 1} r="3" />
      );
    case "spiral":
      return (
        <path
          className="blip-eye blip-eye--line blip-eye--spiral"
          d={`M${cx} ${y} m0 -0.8 a0.8 0.8 0 1 1 -0.8 0.8 a1.8 1.8 0 1 1 1.8 1.8 a2.9 2.9 0 1 1 -2.9 -2.9 a4 4 0 1 1 4 4`}
        />
      );
    case "boot":
      return (
        <rect
          className="blip-eye blip-eye--boot"
          x={cx - 3.5}
          y={y - 5.5}
          width="7"
          height="11"
          rx="3.5"
        />
      );
    default:
      return <rect className="blip-eye" x={cx - 3.5} y={y - 5.5} width="7" height="11" rx="3.5" />;
  }
}

function Antenna({ kind }) {
  switch (kind) {
    case "twin":
      return (
        <g className="blip-antenna">
          <path className="blip-stalk" d="M43 27 L38 13 M57 27 L62 13" />
          <circle className="blip-tip" cx="38" cy="12" r="3" />
          <circle className="blip-tip" cx="62" cy="12" r="3" />
        </g>
      );
    case "dish":
      return (
        <g className="blip-antenna">
          <path className="blip-stalk" d="M50 26 L50 17" />
          <path className="blip-dish" d="M41 13 Q50 23 59 13" />
          <circle className="blip-tip" cx="50" cy="13.5" r="2.4" />
        </g>
      );
    case "bulb":
      return (
        <g className="blip-antenna">
          <path className="blip-stalk" d="M50 26 L50 18" />
          <circle className="blip-tip blip-tip--bulb" cx="50" cy="13" r="5" />
        </g>
      );
    default:
      return (
        <g className="blip-antenna">
          <path className="blip-stalk" d="M50 26 Q49 18 52 11" />
          <circle className="blip-tip" cx="52" cy="10" r="3.4" />
        </g>
      );
  }
}

function Accessory({ kind }) {
  switch (kind) {
    case "scarf":
      return (
        <g className="blip-acc blip-acc--scarf">
          <path d="M27 66 Q50 76 73 66 L73 72 Q50 82 27 72 Z" />
          <path d="M62 72 L66 86 L58 85 L56 74 Z" />
        </g>
      );
    case "headset":
      return (
        <g className="blip-acc blip-acc--headset">
          <path className="blip-acc-line" d="M25 46 Q25 22 50 22 Q75 22 75 46" />
          <rect x="20" y="42" width="8" height="12" rx="3" />
          <path className="blip-acc-line" d="M24 54 Q26 64 36 64" />
          <circle cx="37" cy="64" r="2" />
        </g>
      );
    case "bowtie":
      return (
        <g className="blip-acc blip-acc--bowtie">
          <path d="M50 74 L40 69 L40 79 Z M50 74 L60 69 L60 79 Z" />
          <circle cx="50" cy="74" r="2.4" />
        </g>
      );
    case "cap":
      return (
        <g className="blip-acc blip-acc--cap">
          <path d="M31 33 Q33 19 50 19 Q67 19 69 33 Z" />
          <path d="M60 31 Q74 30 80 35 L66 35 Z" />
        </g>
      );
    case "monocle":
      return (
        <g className="blip-acc blip-acc--monocle">
          <circle className="blip-acc-line" cx="58" cy="50" r="7.5" />
          <path className="blip-acc-line blip-acc-chain" d="M64 55 Q70 66 66 76" />
        </g>
      );
    case "santa":
      return (
        <g className="blip-acc blip-acc--santa">
          <path className="blip-acc-red" d="M32 30 Q40 8 62 10 Q70 12 72 20 L68 30 Z" />
          <rect className="blip-acc-white" x="29" y="27" width="44" height="7" rx="3.5" />
          <circle className="blip-acc-white" cx="73" cy="20" r="4" />
        </g>
      );
    case "party":
      return (
        <g className="blip-acc blip-acc--party">
          <path d="M38 29 L50 5 L62 29 Z" />
          <path className="blip-acc-stripe" d="M41 23 L59 23 M44 16 L56 16" />
          <circle className="blip-acc-pom" cx="50" cy="5" r="3" />
        </g>
      );
    case "witch":
      return (
        <g className="blip-acc blip-acc--witch">
          <path d="M26 30 Q50 34 74 30 L70 27 Q50 30 30 27 Z" />
          <path d="M36 28 Q44 6 62 4 Q54 12 64 28 Z" />
        </g>
      );
    case "heart":
      return (
        <path
          className="blip-acc blip-acc--heart"
          d="M71 60 c-2 -3 -6 -1.5 -5 1.5 c0.8 2.2 5 4.5 5 4.5 s4.2 -2.3 5 -4.5 c1 -3 -3 -4.5 -5 -1.5 Z"
        />
      );
    default:
      return null;
  }
}

/** The little extras around it: hearts, z's, sparkles, a sweat drop… */
function Effects({ mood, act }) {
  const fx = [];
  if (act === "pet")
    fx.push(
      <path
        key="heart"
        className="blip-fx blip-fx--heart"
        d="M78 24 c-3 -4.5 -9 -2 -7.5 2.2 c1.2 3.3 7.5 6.8 7.5 6.8 s6.3 -3.5 7.5 -6.8 c1.5 -4.2 -4.5 -6.7 -7.5 -2.2 Z"
      />,
    );
  if (mood === "sleepy" || act === "doze")
    fx.push(
      <g key="z" className="blip-fx blip-fx--z">
        <text x="72" y="26">
          z
        </text>
        <text x="79" y="17">
          z
        </text>
        <text x="86" y="9">
          Z
        </text>
      </g>,
    );
  if (mood === "proud")
    fx.push(
      <g key="spark" className="blip-fx blip-fx--sparkles">
        <path d="M18 22 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2 Z" />
        <path d="M80 30 l1.4 3.6 3.6 1.4 -3.6 1.4 -1.4 3.6 -1.4 -3.6 -3.6 -1.4 3.6 -1.4 Z" />
        <path d="M72 8 l1 2.6 2.6 1 -2.6 1 -1 2.6 -1 -2.6 -2.6 -1 2.6 -1 Z" />
      </g>,
    );
  if (mood === "concerned" || mood === "worried")
    fx.push(
      <path key="sweat" className="blip-fx blip-fx--sweat" d="M76 32 q-4 6 0 8 q4 -2 0 -8 Z" />,
    );
  if (mood === "unsure")
    fx.push(
      <text key="q" className="blip-fx blip-fx--mark" x="74" y="24">
        ?
      </text>,
    );
  if (act === "startle")
    fx.push(
      <text key="bang" className="blip-fx blip-fx--mark" x="76" y="24">
        !
      </text>,
    );
  if (act === "beep")
    fx.push(
      <text key="note" className="blip-fx blip-fx--note" x="70" y="16">
        ♪
      </text>,
    );
  if (mood === "listening")
    fx.push(
      <g key="waves" className="blip-fx blip-fx--waves">
        <path d="M60 6 Q66 11 60 16" />
        <path d="M64 2 Q73 11 64 20" />
      </g>,
    );
  if (mood === "thinking")
    fx.push(
      <g key="dots" className="blip-fx blip-fx--dots">
        <circle cx="70" cy="20" r="2.2" />
        <circle cx="77" cy="14" r="2.6" />
        <circle cx="85" cy="7" r="3" />
      </g>,
    );
  if (mood === "working")
    fx.push(<circle key="orbit" className="blip-fx blip-fx--orbit" cx="50" cy="52" r="38" />);
  return fx;
}

/** The status light and privacy indicator (pet.ts petSignals): a badge when something
 *  needs the user, a green dot while the camera is on, a light on the fin while the PC
 *  is linked. The antenna's colour for the microphone is a class on the root. */
function Lights({ signals }) {
  if (!signals) return null;
  return (
    <g className="blip-lights">
      {signals.camera && <circle className="blip-cam" cx="68" cy="27" r="3.2" />}
      {signals.pcLinked && <circle className="blip-pc" cx="78.5" cy="57" r="2" />}
      {signals.badge === "fix" && (
        <g className="blip-badge blip-badge--fix">
          <circle cx="17" cy="27" r="8" />
          <path className="blip-badge-mark" d="M17 22.5 L17 28.5" />
          <circle className="blip-badge-dot" cx="17" cy="31.6" r="1.3" />
        </g>
      )}
      {signals.badge === "resting" && (
        <g className="blip-badge blip-badge--resting">
          <circle cx="17" cy="27" r="8" />
          <path className="blip-badge-mark" d="M17 22.6 L17 27 L20.2 29" />
        </g>
      )}
    </g>
  );
}

/** What TalkBack hears: its name, then what needs the user, if anything. */
function label(identity, signals) {
  const warn = signals?.lines?.find((l) => l.tone === "warn");
  const said = warn ? ` ${warn.text}` : "";
  const more = signals ? "Tap for what's going on" : "Tap to say hi";
  return `${identity.name}, your JARVIS companion.${said} ${more}, hold to pet.`;
}

/**
 * Blip. `identity` from petIdentity(); `mood` and `act` from usePet (or fixed, as the
 * boot screen and onboarding do). `onTap` / `onHold` make it touchable.
 */
export default function Blip({
  identity,
  mood = "idle",
  act = null,
  signals = null,
  still = false,
  size,
  onTap,
  onHold,
  className = "",
}) {
  const id = useId().replace(/:/g, "");
  const holdTimer = useRef(null);
  const held = useRef(false);
  if (!identity) return null;
  const shape = eyeShape(mood, act);
  const touchable = Boolean(onTap || onHold);
  const classes = [
    "blip",
    `blip--shell-${identity.shell}`,
    `blip--mood-${mood}`,
    act ? `blip--act-${act}` : "",
    identity.shiny ? "blip--shiny" : "",
    still ? "blip--still" : "",
    signals && signals.mic !== "off" ? `blip--mic-${signals.mic}` : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  const style = { "--blip-scale": identity.scale, ...(size ? { "--blip-size": `${size}px` } : {}) };
  const art = (
    <svg className="blip-art" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-shell`} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" className="blip-shell-hi" />
          <stop offset="1" className="blip-shell-lo" />
        </linearGradient>
        <radialGradient id={`${id}-thrust`}>
          <stop offset="0" className="blip-thrust-core" />
          <stop offset="1" className="blip-thrust-edge" />
        </radialGradient>
        <filter id={`${id}-glow`} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <ellipse className="blip-shadow" cx="50" cy="95" rx="17" ry="3.2" />
      <g className="blip-float">
        <ellipse
          className="blip-thrust"
          cx="50"
          cy="83"
          rx="11"
          ry="6"
          fill={`url(#${id}-thrust)`}
        />
        <g className="blip-body">
          <Antenna kind={identity.antenna} />
          <rect className="blip-fin blip-fin--l" x="16" y="44" width="11" height="19" rx="5.5" />
          <rect className="blip-fin blip-fin--r" x="73" y="44" width="11" height="19" rx="5.5" />
          <rect
            className="blip-shell"
            x="24"
            y="25"
            width="52"
            height="54"
            rx="24"
            fill={`url(#${id}-shell)`}
          />
          <ellipse className="blip-gloss" cx="40" cy="33" rx="10" ry="4.5" />
          <rect className="blip-visor" x="30" y="38" width="40" height="25" rx="12.5" />
          <rect className="blip-scanbar" x="30" y="38" width="7" height="25" rx="3.5" />
          <g className="blip-eyes" filter={`url(#${id}-glow)`}>
            {EYES.map((cx, i) => (
              <Eye key={cx} shape={shape} cx={cx} side={i === 0 ? -1 : 1} />
            ))}
          </g>
          {mood === "speaking" && (
            <g className="blip-mouth">
              <rect x="44" y="57" width="2.4" height="3" rx="1.2" />
              <rect x="48.8" y="57" width="2.4" height="3" rx="1.2" />
              <rect x="53.6" y="57" width="2.4" height="3" rx="1.2" />
            </g>
          )}
          {act === "yawn" && <ellipse className="blip-yawn" cx="50" cy="58" rx="3" ry="2.4" />}
          <Accessory kind={identity.accessory} />
        </g>
      </g>
      <Effects mood={mood} act={act} />
      <Lights signals={signals} />
    </svg>
  );
  if (!touchable)
    return (
      <span className={classes} style={style} aria-hidden="true">
        {art}
      </span>
    );
  const stopHold = () => clearTimeout(holdTimer.current);
  return (
    <button
      type="button"
      className={classes}
      style={style}
      aria-label={label(identity, signals)}
      onPointerDown={() => {
        held.current = false;
        stopHold();
        if (onHold)
          holdTimer.current = setTimeout(() => {
            held.current = true;
            onHold();
          }, HOLD_MS);
      }}
      onPointerUp={stopHold}
      onPointerLeave={stopHold}
      onPointerCancel={stopHold}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (held.current) {
          held.current = false;
          return;
        }
        onTap?.();
      }}
    >
      {art}
    </button>
  );
}
