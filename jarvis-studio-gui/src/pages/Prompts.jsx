/* Prompts.jsx — what JARVIS stops to ask on the phone: a yes before something leaves it or
   can't be undone, which of two people was meant, an answer a task needs, the PC's passkey.
   Each is a low sheet over whatever is on screen. It shows the exact words, number or file that
   will go; "no" is always there, and what can't be undone is never the filled button. */
import { useState } from "react";
import Icon from "../components/Icon";
import { Acts, Note, Row } from "../components/page";
import PhoneMessageWords from "../components/PhoneMessageWords";
import Sheet from "../components/Sheet";
import { cap, LONG, mayI, whoIs } from "./asking";
import "./prompts.css";

function Leaving({ request, editing, onEditing, onEdit, onAnswer }) {
  const call = request.action === "call";
  const { who, number } = whoIs(request.target);
  const no = () => onAnswer("deny");
  const start = call ? (request.reason.startsWith("video") ? "Video call" : "Call") : "Send to";
  return (
    <Sheet open ask title={`${start} ${who}?`} onClose={no}>
      {call ? (
        number && <p className="pg-number">{number}</p>
      ) : (
        <>
          {number && <Note>To {number}</Note>}
          {request.file && (
            <p className="pq-file">
              <Icon name="paperclip" size={22} strokeWidth={1.7} />
              <span>{request.file}</span>
            </p>
          )}
          <PhoneMessageWords
            key={request.decisionId ?? request.target}
            text={request.text}
            editable={request.editable}
            onEdit={onEdit}
            onEditingChange={onEditing}
          />
        </>
      )}
      {request.usual && (
        <div className="pg-g3">
          <Note>
            You picked this one before for “{request.usual}”. Say no if you meant someone else.
          </Note>
        </div>
      )}
      {!editing && (
        <Acts>
          <button type="button" className="pg-main" onClick={() => onAnswer("allow")}>
            {call ? "Call" : "Send"}
          </button>
          <button type="button" className="pg-second" onClick={no}>
            {call ? "Don’t call" : "Don’t send"}
          </button>
        </Acts>
      )}
    </Sheet>
  );
}

function Doing({ request, onAnswer }) {
  const { ask, what } = mayI(request.reason);
  const no = () => onAnswer("deny");
  const elsewhere = String(request.action || "").startsWith("device:");
  const careful = request.risk === "R3";
  return (
    <Sheet open ask title={ask} onClose={no}>
      {what && <p className="pq-what">{cap(what)}</p>}
      {elsewhere && request.text && <p className="pq-what">{request.text}</p>}
      {!elsewhere && (
        <div className="pg-g3">
          <Note>
            {careful
              ? "This can move money, change a password or delete something. Say yes only if you asked for it."
              : "This sends or changes something outside this phone."}
          </Note>
        </div>
      )}
      <Acts>
        {careful && (
          <button type="button" className="pg-main pg-main--plain" onClick={no}>
            Don’t do it
          </button>
        )}
        <button
          type="button"
          className={`pg-main ${careful ? "pg-main--careful" : ""}`}
          onClick={() => onAnswer("allow")}
        >
          {elsewhere ? "Allow" : "Allow once"}
        </button>
        {/* Never for R3: a payment, a password or a deletion asks every time. */}
        {!elsewhere && request.risk === "R2" && (
          <button type="button" className="pg-second" onClick={() => onAnswer("allow_task")}>
            Allow for this whole task
          </button>
        )}
        {!careful && (
          <button type="button" className="pg-second" onClick={no}>
            Don’t allow
          </button>
        )}
      </Acts>
    </Sheet>
  );
}

/** The paired PC wants a yes for one step. The phone signs it with a fingerprint next. */
function PcStep({ request, onAnswer }) {
  const no = () => onAnswer(request.id, false);
  return (
    <Sheet open ask title="Let your PC do this?" onClose={no}>
      <p className="pq-what">{cap(request.description || "")}</p>
      <Acts>
        <button type="button" className="pg-main" onClick={() => onAnswer(request.id, true)}>
          Allow
        </button>
        <button type="button" className="pg-second" onClick={no}>
          Don’t allow
        </button>
      </Acts>
    </Sheet>
  );
}

function PcPasskey({ request, onAnswer }) {
  const [passkey, setPasskey] = useState("");
  const no = () => onAnswer(null);
  return (
    <Sheet open ask title="Let your PC do this?" onClose={no}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (onAnswer(passkey)) setPasskey("");
        }}
      >
        <p className="pq-what">{request.goal}</p>
        <label className="pg-label" htmlFor="pq-passkey">
          The passkey you set on your PC
        </label>
        <div className="pg-field">
          <input
            id="pq-passkey"
            type="password"
            value={passkey}
            placeholder="Needed each time"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={128}
            autoFocus
            onChange={(e) => setPasskey(e.target.value)}
          />
        </div>
        <Acts>
          <button type="submit" className="pg-main" disabled={passkey.length < 8}>
            Let it
          </button>
          <button type="button" className="pg-second" onClick={no}>
            Don’t
          </button>
        </Acts>
      </form>
    </Sheet>
  );
}

function Which({ request, onPick }) {
  const no = () => onPick("cancel");
  return (
    <Sheet open ask title={request.question} onClose={no}>
      {request.detail && <Note>{request.detail}</Note>}
      <div className="pg-opts">
        {request.options.map((name, i) => (
          <Row key={`${i}-${name}`} title={name} onClick={() => onPick(i)} />
        ))}
      </div>
      <Acts>
        <button type="button" className="pg-second" onClick={no}>
          {request.options.length > 2 ? "None of them" : "Neither"}
        </button>
      </Acts>
    </Sheet>
  );
}

function Answer({ request, onAnswer }) {
  const [words, setWords] = useState(""); // fresh per question: the caller keys on its id
  const long = request.question.length > LONG;
  const skip = () => onAnswer(request.id, "", request.taskId);
  return (
    <Sheet open ask title={long ? "I need an answer" : request.question} onClose={skip}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (words.trim()) onAnswer(request.id, words.trim(), request.taskId);
        }}
      >
        {long && <p className="pq-what">{request.question}</p>}
        <div className="pg-field pg-g3">
          <input
            autoFocus
            value={words}
            placeholder="Your answer"
            aria-label="Your answer"
            onChange={(e) => setWords(e.target.value)}
          />
        </div>
        <Acts>
          <button type="submit" className="pg-main" disabled={!words.trim()}>
            Answer
          </button>
          <button type="button" className="pg-second" onClick={skip}>
            Skip this
          </button>
        </Acts>
      </form>
    </Sheet>
  );
}

/** One at a time, the most pressing first. `on`: { permission, approval, edit, editing, choice,
 *  passkey, clarify }, as useBrain gives them. */
export default function Prompts({ permission, approval, choice, passkey, clarify, editing, on }) {
  if (approval) {
    const own = approval.risk === "R2" && ["message", "call"].includes(approval.action);
    return own ? (
      <Leaving
        request={approval}
        editing={editing}
        onEditing={on.editing}
        onEdit={on.edit}
        onAnswer={on.approval}
      />
    ) : (
      <Doing request={approval} onAnswer={on.approval} />
    );
  }
  if (permission) return <PcStep request={permission} onAnswer={on.permission} />;
  if (passkey) return <PcPasskey request={passkey} onAnswer={on.passkey} />;
  if (choice) return <Which request={choice} onPick={on.choice} />;
  if (clarify) return <Answer key={clarify.id} request={clarify} onAnswer={on.clarify} />;
  return null;
}
