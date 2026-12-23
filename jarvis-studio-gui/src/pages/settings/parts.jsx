/* parts.jsx — what several of the settings pages are made of, on top of page.jsx: a word of why
   behind "?", a question before something goes, a value chosen or typed in a low sheet, and a
   list of people. */
import { useState } from "react";
import { Acts, Choice, Note, Row, Value } from "../../components/page";
import Sheet, { HeaderButton } from "../../components/Sheet";
import "./settings.css";

/** What needs the user, or went wrong, said in the page itself. */
export const Needs = ({ children }) =>
  children ? (
    <p className="pg-note st-needs" role="alert">
      {children}
    </p>
  ) : null;

/** The "?" of a page: how it works, for who wants to know. Never what they need to know. */
export function Why({ title, children }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <HeaderButton icon="help" label="How this works" onClick={() => setOpen(true)} />
      <Sheet open={open} low title={title} onClose={() => setOpen(false)}>
        <div className="st-why">{children}</div>
      </Sheet>
    </>
  );
}

/** Asked before something goes for good: keeping it is the filled button. */
export function Sure({ open, title, children, keep = "Keep it", go, onGo, onClose }) {
  return (
    <Sheet open={open} low title={title} onClose={onClose}>
      {children && <Note>{children}</Note>}
      <Acts>
        <button type="button" className="pg-main pg-main--plain" onClick={onClose}>
          {keep}
        </button>
        <button
          type="button"
          className="pg-main pg-main--careful"
          onClick={() => {
            onClose();
            onGo();
          }}
        >
          {go}
        </button>
      </Acts>
    </Sheet>
  );
}

/** A name and its value; pressing it asks `ask` and offers `options` in a low sheet. `again`:
 *  the option that can be picked anew while it is the one (it asks for more). */
export function Pick({ name, ask, options, value, shown, onPick, note, needs, again }) {
  const [open, setOpen] = useState(false);
  const now = options.find((o) => o.value === value);
  return (
    <>
      <Value
        name={name}
        value={shown ?? now?.short ?? now?.title ?? ""}
        needs={needs}
        onClick={() => setOpen(true)}
      />
      <Sheet open={open} low title={ask} onClose={() => setOpen(false)}>
        {note && <Note>{note}</Note>}
        <Choice
          label={ask}
          options={options}
          value={value}
          onPick={(v) => {
            setOpen(false);
            if (v !== value || v === again) onPick(v);
          }}
        />
      </Sheet>
    </>
  );
}

/** Words asked for in a low sheet: one line, or with `rows` a few. `onDone` gets them trimmed;
 *  empty only with `empty`, the words for the button that leaves them out. */
export function AskLine({ open, title, note, onClose, ...rest }) {
  return (
    <Sheet open={open} low title={title} onClose={onClose}>
      {note && <Note>{note}</Note>}
      <Line {...rest} onClose={onClose} />
    </Sheet>
  );
}
function Line({
  label,
  placeholder,
  done,
  inputMode,
  rows,
  max,
  start = "",
  empty,
  onDone,
  onClose,
}) {
  const [text, setText] = useState(start);
  const words = text.trim();
  const over = Boolean(max) && text.length > max;
  const send = (given) => {
    onClose();
    onDone(given);
  };
  const Input = rows ? "textarea" : "input";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (words && !over) send(words);
      }}
    >
      <div className="pg-field st-ask">
        <Input
          autoFocus
          rows={rows}
          aria-label={label}
          placeholder={placeholder}
          inputMode={inputMode}
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {over && <Needs>{`That’s ${text.length - max} letters too many.`}</Needs>}
      <Acts>
        <button type="submit" className="pg-main" disabled={!words || over}>
          {done}
        </button>
        {empty ? (
          <button type="button" className="pg-second" onClick={() => send("")}>
            {empty}
          </button>
        ) : (
          <button type="button" className="pg-second" onClick={onClose}>
            Cancel
          </button>
        )}
      </Acts>
    </form>
  );
}

/** Who may command JARVIS somewhere: one row each, pressed to take them off. `names`: what is
 *  stored for each; `sub` says what that is. */
export function People({
  names,
  sub,
  add,
  addTitle,
  addNote,
  label,
  placeholder,
  inputMode,
  onChange,
  off,
}) {
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState("");
  return (
    <>
      {names.map((name) => (
        <Row key={name} title={name} sub={sub} onClick={() => setLeaving(name)} />
      ))}
      <button type="button" className="pg-link" onClick={() => setAdding(true)}>
        {add}
      </button>
      <AskLine
        open={adding}
        title={addTitle}
        note={addNote}
        label={label}
        placeholder={placeholder}
        inputMode={inputMode}
        done="Allow"
        onDone={(name) => onChange([...new Set([...names, name])])}
        onClose={() => setAdding(false)}
      />
      <Sure
        open={Boolean(leaving)}
        title={`Stop listening to ${leaving}?`}
        keep="Keep listening"
        go="Stop"
        onGo={() => onChange(names.filter((n) => n !== leaving))}
        onClose={() => setLeaving("")}
      >
        {off}
      </Sure>
    </>
  );
}
