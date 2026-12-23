/* page.jsx — the pieces the phone's pages are made of (page.css .pg-*), inside a Sheet. A row
   has no icon and no arrow: it says what is going on now instead. Drawings are thread.jsx's. */
import { useId } from "react";
import Icon from "./Icon";
import { Strand } from "./thread";

/** The small grey name over a group of rows. */
export const Head = ({ children }) => <h2 className="pg-head">{children}</h2>;

/** A quiet sentence under something. Safety lines go here, never behind a "?". */
export const Note = ({ children }) => <p className="pg-note">{children}</p>;

/** What JARVIS says in a paragraph. */
export const Voice = ({ children }) => <p className="pg-voice">{children}</p>;

/** Words the user can say, or said: in quotes, and only those. */
export const Q = ({ children }) => <span className="pg-q">{children}</span>;

function Words({ title, sub, bad }) {
  return (
    <span className="pg-row__text">
      <span>{title}</span>
      {sub && <small className={bad ? "is-bad" : undefined}>{sub}</small>}
    </span>
  );
}

/** One row. `sub` is what is going on with it now; `end` is drawn at its right; `time` at its
 *  left (`big`: as large as in Automations); `say`: the title is words you can say. Without
 *  `onClick` it is only read. `label` when its words alone don't name what pressing does. */
export function Row({
  title,
  sub,
  bad,
  end,
  time,
  big,
  say,
  stop,
  thing,
  label,
  onClick,
  ...rest
}) {
  const cls = [
    "pg-row",
    say && "pg-row--say",
    stop && "pg-row--stop",
    thing && "pg-row--thing",
    big && "pg-big",
  ]
    .filter(Boolean)
    .join(" ");
  const body = (
    <>
      {time && <time>{time}</time>}
      {thing}
      <Words title={say ? <Q>{title}</Q> : title} sub={sub} bad={bad} />
      {end}
    </>
  );
  return onClick ? (
    <button type="button" className={cls} aria-label={label} onClick={onClick} {...rest}>
      {body}
    </button>
  ) : (
    <div className={cls} {...rest}>
      {body}
    </div>
  );
}

/** A name and its value; the value drops under the name when both don't fit. */
export function Value({ name, value, needs, onClick, ...rest }) {
  const body = (
    <>
      <span>{name}</span>
      <span className={needs ? "is-needs" : undefined}>{value}</span>
    </>
  );
  return onClick ? (
    <button type="button" className="pg-row pg-kv" onClick={onClick} {...rest}>
      {body}
    </button>
  ) : (
    <div className="pg-row pg-kv">{body}</div>
  );
}

/** Something that is on or off. Its `sub` says what that does, not "on" or "off". */
export function Switch({ title, sub, on, onChange, disabled }) {
  return (
    <button
      type="button"
      className="pg-row"
      role="switch"
      aria-checked={Boolean(on)}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <Words title={title} sub={sub} />
      <span className="pg-switch" aria-hidden="true" />
    </button>
  );
}

/** One of a few, in a low sheet or on the page. `options`: [{value, title, sub}]. */
export function Choice({ label, options, value, onPick }) {
  return (
    <div className="pg-opts" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="pg-row"
          role="radio"
          aria-checked={o.value === value}
          disabled={o.disabled}
          onClick={() => onPick(o.value)}
        >
          <Words title={o.title} sub={o.sub} />
          {o.value === value && <Icon name="check" size={22} strokeWidth={2} />}
        </button>
      ))}
    </div>
  );
}

/** `tabs`: [[key, name]]. The panel under it is the page's own. */
export function Tabs({ label, tabs, value, onPick }) {
  return (
    <div className="pg-tabs" role="tablist" aria-label={label}>
      {tabs.map(([key, name]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={key === value}
          onClick={() => onPick(key)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

/** Waiting for the user, or live: the only box on a page. `left` 0 to 100 draws the time it
 *  still waits as a ring; without, a dot. */
export function Card({ title, sub, left, onClick, children }) {
  const mark =
    left == null ? (
      <span className="pg-dot" />
    ) : (
      <span className="pg-left" style={{ "--p": `${left}%` }} />
    );
  return children ? (
    <div className="pg-card">
      {mark}
      <Words title={title} sub={sub} />
      {children}
    </div>
  ) : (
    <button type="button" className="pg-card" onClick={onClick}>
      {mark}
      <Words title={title} sub={sub} />
    </button>
  );
}

/** A level the finger pulls. `art` draws it (thread.jsx), the level's own thread by default;
 *  `note` says what the value means. onChange gets every step, onDone the last one. */
export function Slider({
  name,
  value,
  min = 0,
  max = 100,
  step = 1,
  shown = `${value}%`,
  Art = Strand,
  wake = false,
  note,
  onChange,
  onDone,
}) {
  const id = useId();
  return (
    <div className={`pg-range${wake ? " pg-range--wake" : ""}`}>
      <span>
        <label htmlFor={id}>{name}</label>
        {!wake && <output className="pg-num">{shown}</output>}
      </span>
      <span className="pg-range__art">
        <Art value={((value - min) / (max - min)) * 100} />
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-valuetext={note ? undefined : String(shown)}
          onChange={(e) => onChange(Number(e.target.value))}
          onPointerUp={(e) => onDone?.(Number(e.currentTarget.value))}
          onKeyUp={(e) => onDone?.(Number(e.currentTarget.value))}
        />
      </span>
      {note && <small>{note}</small>}
    </div>
  );
}

const MARK = { done: "check", failed: "close", skipped: "minus" };
const SAYS = { done: "done", now: "now", failed: "failed", todo: "", skipped: "" };

/** Steps on a thread. `steps`: [{text, sub, state}], state "done" | "now" | "failed" | "todo"
 *  | "skipped", or none (a list to read). `text` may be elements: <Key> is a button on another
 *  screen. */
export function Steps({ steps }) {
  return (
    <ol className="pg-steps">
      {steps.map((s, i) => (
        <li
          key={i}
          className={s.state ? `is-${s.state === "failed" ? "bad" : s.state}` : undefined}
        >
          <i aria-hidden="true">
            {MARK[s.state] ? (
              <Icon name={MARK[s.state]} size={20} strokeWidth={2.2} />
            ) : s.state === "now" ? null : (
              i + 1
            )}
          </i>
          <span>
            {s.text}
            {SAYS[s.state] && <span className="ph-sr">, {SAYS[s.state]}</span>}
            {s.sub && <small>{s.sub}</small>}
          </span>
        </li>
      ))}
    </ol>
  );
}
/** The name of a button in another app, drawn as the button; and words typed there. */
export const Key = ({ children }) => <span className="pg-key">{children}</span>;
export const Typed = ({ children }) => <span className="pg-typed">{children}</span>;

/** The buttons of a low sheet: `children` are .pg-main (only what goes ahead) and .pg-second. */
export const Acts = ({ children }) => <div className="pg-acts">{children}</div>;
