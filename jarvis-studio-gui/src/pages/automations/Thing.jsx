/* Thing.jsx — what the pages of single automations share: a page named by its own thing, set
   large; its steps on a thread; the app they are in; and the sheet that asks before
   something goes. */
import { Acts, Key, Note, Steps } from "../../components/page";
import Sheet from "../../components/Sheet";
import { placeProblems, readStep } from "./steps";

/** A page whose name is the user's own words: large in the page, not cut short in its top bar
 *  (there it stays for a screen reader). `say`: they are words to say. */
export function ThingPage({ name, say, children, ...sheet }) {
  return (
    <Sheet open className="auto-thing" title={name} {...sheet}>
      <p className={`pg-title${say ? " pg-q" : ""}`} aria-hidden="true">
        {name}
      </p>
      {children}
    </Sheet>
  );
}

/** Another app, named over the steps taken in it. */
export const InApp = ({ children }) => <p className="pg-in">{children}</p>;

/** Recorded steps. `state(i)`: how step i went; `problems`: why a recording can't be learned. */
export function Lines({ lines, state, problems = [] }) {
  const { at } = placeProblems(problems);
  return (
    <Steps
      steps={lines.map((line, i) => {
        const { parts, sub } = readStep(line);
        return {
          text: parts.map((p, n) => (p.key ? <Key key={n}>{p.key}</Key> : p)),
          sub: at.get(i) ?? sub,
          state: at.has(i) ? "failed" : state?.(i),
        };
      })}
    />
  );
}

/** "Delete it?", with exactly what goes. The way out is the filled one. */
export function SureSheet({ title, children, keep = "Keep it", go, busy, onGo, onClose }) {
  return (
    <Sheet open low title={title} onClose={onClose}>
      <Note>{children}</Note>
      <Acts>
        <button type="button" className="pg-main pg-main--plain" onClick={onClose}>
          {keep}
        </button>
        <button
          type="button"
          className="pg-main pg-main--careful"
          disabled={busy}
          onClick={async () => {
            await onGo();
            onClose();
          }}
        >
          {go}
        </button>
      </Acts>
    </Sheet>
  );
}

/** Something went wrong, in its own words. */
export const Problem = ({ children }) =>
  children ? (
    <p className="auto-problem" role="alert">
      {children}
    </p>
  ) : null;

/** A labelled line to type in. */
export function TextField({ label, hint, value, onChange, ...input }) {
  return (
    <>
      <label className="pg-label" htmlFor={input.id}>
        {label}
      </label>
      <div className="pg-field">
        <input
          type="text"
          autoComplete="off"
          aria-label={input["aria-label"] ?? label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...input}
        />
      </div>
      {hint && (
        <div className="pg-g2">
          <Note>{hint}</Note>
        </div>
      )}
    </>
  );
}
