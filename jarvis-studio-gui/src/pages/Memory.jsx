/* Memory.jsx — what the user told JARVIS, and what it learned by itself. Everything here can be
   forgotten, each from its own low sheet that says what goes. Saved chats are on Chats, and
   what JARVIS can do by itself on Automations. */
import { useState } from "react";
import { HeaderButton } from "../components/Sheet";
import { Note, Tabs, Voice } from "../components/page";
import Sheet from "../components/Sheet";
import Learned from "./memory/Learned";
import Told, { TellMe } from "./memory/Told";
import { matching, total } from "./memory/find";
import "./memory/memory.css";

/** With fewer than this, looking is quicker than searching. */
const SEARCH_FROM = 9;

const TABS = [
  ["told", "What you told me"],
  ["learned", "What I’ve learned"],
];

export default function Memory(props) {
  // Mounted only while open, so every visit starts at the first tab with nothing half open.
  return props.open ? <OpenMemory {...props} /> : null;
}

function OpenMemory({ onClose, memory, pcPaired, onRemember, onForget, onMemoryChanged }) {
  const [tab, setTab] = useState("told");
  const [query, setQuery] = useState(null); // null: not searching
  const [telling, setTelling] = useState(false);
  const [why, setWhy] = useState(false);

  const searching = query !== null;
  const q = (query ?? "").trim();
  const shown = searching && q ? matching(memory, q) : memory;
  const told = (
    <Told memory={shown} pcPaired={pcPaired} onForget={onForget} only={searching ? "facts" : ""} />
  );
  const learned = (
    <Learned memory={shown} onForget={onForget} onChanged={onMemoryChanged} searching={searching} />
  );

  return (
    <>
      <Sheet
        open
        title={searching ? "Search Memory" : "Memory"}
        onClose={onClose}
        onBack={searching ? () => setQuery(null) : undefined}
        actions={
          !searching && (
            <>
              {total(memory) >= SEARCH_FROM && (
                <HeaderButton icon="search" label="Search Memory" onClick={() => setQuery("")} />
              )}
              <HeaderButton icon="help" label="How memory works" onClick={() => setWhy(true)} />
            </>
          )
        }
        action={
          !searching && tab === "told"
            ? { label: "Tell me something", onClick: () => setTelling(true) }
            : undefined
        }
      >
        {searching ? (
          <>
            <label className="pg-field">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="A name, a place, a word"
                aria-label="Search Memory"
                autoComplete="off"
                autoFocus
              />
            </label>
            {q && total(shown) === 0 && (
              <div className="pg-g5">
                <Voice>I have nothing with “{q}” in it.</Voice>
              </div>
            )}
            {q && told}
            {q && learned}
          </>
        ) : (
          <>
            <Tabs label="Memory" tabs={TABS} value={tab} onPick={setTab} />
            {!memory ? <Voice>Reading my memory…</Voice> : tab === "told" ? told : learned}
          </>
        )}
      </Sheet>
      {telling && <TellMe onRemember={onRemember} onClose={() => setTelling(false)} />}
      {why && (
        <Sheet open low title="How memory works" onClose={() => setWhy(false)}>
          <Voice>
            When you ask me something, I look through what you told me for what fits and use it in
            the answer.
          </Voice>
          <div className="pg-g3">
            <Note>
              {pcPaired
                ? "It’s kept on this phone and on your paired PC. Forgetting something you told me is permanent on both."
                : "It’s kept on this phone. Forgetting something is permanent."}{" "}
              You can also just say “forget that…”.
            </Note>
          </div>
        </Sheet>
      )}
    </>
  );
}
