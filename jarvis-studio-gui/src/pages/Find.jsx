/* Find.jsx — "Find anything": one field over every page, setting, chat, automation and thing
   remembered. What isn't there can be asked instead. */
import { useMemo, useState } from "react";
import Icon from "../components/Icon";
import { Row, Voice } from "../components/page";
import Sheet from "../components/Sheet";
import { find, findIndex } from "./findIndex";

export default function Find(props) {
  return props.open ? <OpenFind {...props} /> : null;
}

function OpenFind({ onClose, nav, settingsPages, chat, memory, routines }) {
  const [query, setQuery] = useState("");
  const term = query.trim();
  const index = useMemo(
    () => findIndex({ nav, settings: settingsPages, chat, memory, routines }),
    [nav, settingsPages, chat, memory, routines],
  );
  const hits = find(index, term);
  const go = (open) => {
    onClose();
    open();
  };
  return (
    <Sheet
      open
      top
      title="Find anything"
      className="pg--find"
      onClose={onClose}
      bar={
        <form
          className="pg-find"
          onSubmit={(e) => {
            e.preventDefault();
            if (hits.length) go(hits[0][3]);
            else if (term) nav.say(term);
          }}
        >
          <Icon name="search" size={21} strokeWidth={1.7} />
          <input
            type="search"
            autoFocus
            value={query}
            placeholder="Find anything"
            aria-label="Find anything"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            onChange={(e) => setQuery(e.target.value)}
          />
        </form>
      }
    >
      {!term && <Voice>Settings, chats, automations, devices and what I remember.</Voice>}
      <div aria-live="polite">
        {hits.map(([name, where, , open], i) => (
          <Row key={`${i}-${name}`} title={name} sub={where} onClick={() => go(open)} />
        ))}
        {term && !hits.length && (
          <>
            <h2 className="pg-title">Nothing here is called {term}.</h2>
            <button type="button" className="pg-link" onClick={() => nav.say(term)}>
              Ask me about it instead
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
