/* Models.jsx — which model JARVIS thinks with, the keys for it, and the order it tries them in.
   Everything but a key is saved as it is changed; a key when it is sent, checked first where
   its service can be asked (keyCheck.js). */
import { useEffect, useRef, useState } from "react";
import { Choice, Head, Note, Row, Steps, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { checkKeys, fieldNote, keysIn, openExternal } from "../../components/keyCheck";
import { modelClassFor } from "../../brain/modelPolicy";
import * as quota from "../../brain/quota";
import { both, nameOf, service, SERVICES, useLeft, useResting } from "./services";
import { Needs, Pick, Sure, Why } from "./parts";
import { useSave } from "./saving";

const BUSY = "Free and shared by many, so it can be slow or fail.";

export function ModelsPage({ open, onClose, go, sysInfo, onSave, onRefreshModels }) {
  const [save, problem] = useSave(onSave);
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const resting = useResting();
  // What the keys reach now: the lists are read again once each time this opens.
  const refresh = useRef(onRefreshModels);
  useEffect(() => void refresh.current?.(), []);

  const have = SERVICES.filter((s) => sysInfo[s.has]);
  const provider = sysInfo.provider_mode || "auto";
  const model = sysInfo.model_override || "auto";
  const reach = sysInfo.reachable_models || [];
  const lists = reach.filter((g) => provider === "auto" || g.provider === provider);
  const lost = provider !== "auto" && !have.some((s) => s.id === provider);
  const gone =
    model !== "auto" && !lists.some((g) => g.provider === provider && g.models.includes(model));
  const name = nameOf(provider);

  const think = (next) => {
    // A model the new service can't serve would silently stop answering.
    const stays =
      next === "auto" || reach.some((g) => g.provider === next && g.models.includes(model));
    void save({ provider_mode: next, ...(stays ? {} : { model_override: "auto" }) });
  };
  const pickModel = (v) => {
    setPicking(false);
    if (v === "auto") return void save({ model_override: "auto" });
    const [p, ...rest] = v.split("::");
    const id = rest.join("::");
    // One that only makes pictures can't hold a conversation.
    if (modelClassFor(id) === "image") return;
    void save({ provider_mode: p, model_override: id });
  };

  return (
    <Sheet
      open={open}
      title="Models and keys"
      onClose={onClose}
      action={{ label: "Add a key", onClick: () => setAdding(true) }}
      actions={
        <Why title="How I choose a model">
          <p>
            Each request goes to the lightest model that can do it, across every key you have: a
            quick one for small talk, a stronger one for real work. The order is under Limits and
            ranking.
          </p>
          <p>Pictures always go to a Gemini model that makes them.</p>
          <p>
            Keys are encrypted on this phone. The more you add, the less often I have to wait for a
            free one.
          </p>
        </Why>
      }
    >
      <Pick
        name="I think with"
        ask="What should I think with?"
        value={provider}
        shown={provider === "auto" ? "All my keys" : name}
        needs={lost}
        options={[
          { value: "auto", title: "All my keys", sub: "The best model for each request" },
          ...have
            .filter((s) => s.thinks)
            .map((s) => ({
              value: s.id,
              title: s.name,
              sub: s.warn ? BUSY : s.id === "vertex" ? "On your Google Cloud credits" : undefined,
            })),
          ...(lost ? [{ value: provider, title: name, sub: "There’s no key for it" }] : []),
        ]}
        note="I hear you the same way whichever you pick."
        onPick={think}
      />
      <Value
        name="Model"
        value={model === "auto" ? "The best for each request" : model}
        needs={gone}
        onClick={() => setPicking(true)}
      />
      <Needs>
        {problem ||
          (lost
            ? `I have no key for ${name}. Add one, or let me think with all your keys.`
            : gone
              ? `None of your keys lists ${model} any more. Pick another, or leave it to me.`
              : "")}
      </Needs>
      {!(provider === "auto" && model === "auto") && (
        <Pick
          name="If it’s busy"
          ask={`If ${model === "auto" ? name : model} is busy`}
          value={sysInfo.auto_switch_models === false ? "stop" : "next"}
          options={[
            {
              value: "next",
              title: "Try the next one",
              sub: `${model === "auto" ? "Another service answers" : `Another ${name} model first, then the others`}. The reply says so.`,
            },
            {
              value: "stop",
              title: "Tell you and stop",
              sub: "Several keys for it still take turns.",
            },
          ]}
          onPick={(v) => void save({ auto_switch_models: v === "next" })}
        />
      )}

      <Head>Your keys</Head>
      {!have.length && (
        <Needs>None yet. Without one I can’t think. Groq and Gemini both give them for free.</Needs>
      )}
      {have.map((s) => (
        <Row
          key={s.id}
          title={s.name}
          sub={keyLine(s, reach, resting)}
          onClick={() => go(`key:${s.id}`)}
        />
      ))}

      <Head>If you want to look closer</Head>
      <Value
        name="Limits and ranking"
        value={
          resting.length
            ? `${resting.length} resting`
            : sysInfo.routing?.models?.length
              ? `${sysInfo.routing.models.length} model${sysInfo.routing.models.length === 1 ? "" : "s"}`
              : "Not ranked yet"
        }
        onClick={() => go("limits")}
      />

      <Sheet open={adding} low title="A key for what?" onClose={() => setAdding(false)}>
        {SERVICES.filter((s) => !sysInfo[s.has]).map((s) => (
          <Row
            key={s.id}
            title={s.name}
            sub={s.use}
            onClick={() => {
              setAdding(false);
              go(`key:${s.id}`);
            }}
          />
        ))}
        {have.length === SERVICES.length && (
          <Note>You have one for every service I know. Open one to add more keys to it.</Note>
        )}
      </Sheet>

      <Sheet open={picking} title="Model" onClose={() => setPicking(false)}>
        <Choice
          label="Model"
          value={model}
          options={[
            {
              value: "auto",
              title: "The best for each request",
              sub:
                provider === "auto"
                  ? "Quick for small talk, stronger for real work"
                  : `From ${name}`,
            },
          ]}
          onPick={pickModel}
        />
        {!lists.length && (
          <Note>The models show up here once your services have told me what they have.</Note>
        )}
        {lists.map((g) => (
          <section key={g.provider}>
            <Head>{nameOf(g.provider)}</Head>
            <Choice
              label={nameOf(g.provider)}
              value={model === "auto" ? "" : both(provider, model)}
              options={g.models.map((m) => ({ value: both(g.provider, m), title: m }))}
              onPick={pickModel}
            />
          </section>
        ))}
      </Sheet>
    </Sheet>
  );
}

/** What is known of a saved key without asking its service: what it reaches, what rests. */
function keyNow(s, reach, resting) {
  const models = reach.find((g) => g.provider === s.id)?.models.length ?? 0;
  const rest = resting.filter((r) => r.provider === s.id);
  return rest.length
    ? `${rest.length === 1 ? "1 model rests" : `${rest.length} models rest`} ${rest[0].until}.`
    : models
      ? `${models === 1 ? "1 model" : `${models} models`}.`
      : "";
}
const keyLine = (s, reach, resting) => `${keyNow(s, reach, resting)} ${s.also}`.trim();

const SAID = {
  ok: "It works. I’ll use it from now on.",
  partial: "Saved. One of them was refused, so I’ll use the others.",
  unverified: "Saved. I couldn’t reach the service to test it, so I’ll find out when I use it.",
};

export function KeyPage({ open, onClose, about, sysInfo, onSave, onRefreshModels }) {
  const s = service(about) ?? SERVICES[0];
  const [save, problem] = useSave(onSave);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState(""); // "remove" | "leave"
  const resting = useResting();
  const has = Boolean(sysInfo[s.has]);
  const keys = keysIn(s.id, text);
  const now = keyNow(s, sysInfo.reachable_models || [], resting);

  const send = async (e) => {
    e.preventDefault();
    if (!keys.length || busy) return;
    setBusy(true);
    setRefused("");
    setSaid("");
    try {
      const found = s.check ? await checkKeys(s.id, keys) : { state: "saved" };
      if (found.state === "rejected")
        return setRefused(fieldNote(s.id, { ...found, total: keys.length }));
      if (!(await save({ [s.field]: keys.join("\n") }))) return;
      setText("");
      setSaid(SAID[found.state] ?? "Saved. I’ll use it from now on.");
      onRefreshModels?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      title={s.name}
      onClose={() => (keys.length ? setAsking("leave") : onClose())}
      action={{
        label: busy ? (s.check ? "Testing…" : "Saving…") : s.check ? "Save and test" : "Save",
        go: true,
        form: "st-key",
        disabled: busy || !keys.length,
      }}
      actions={
        has && (
          <button type="button" className="pg-tool" onClick={() => setAsking("remove")}>
            Remove
          </button>
        )
      }
    >
      <Voice>{s.use}</Voice>
      {has && now && (
        <div className="st-notes">
          <Note>{now}</Note>
        </div>
      )}
      {s.id === "vertex" && sysInfo.vertex_project && (
        <Value name="Project" value={sysInfo.vertex_project} />
      )}
      <form id="st-key" className="pg-g5" onSubmit={(e) => void send(e)}>
        <label className="pg-label" htmlFor="st-key-field">
          {s.id === "vertex" ? "Service account" : has ? "A new key" : "Key"}
        </label>
        <div className="pg-field st-key">
          <textarea
            id="st-key-field"
            rows={s.id === "vertex" ? 4 : 2}
            value={text}
            placeholder={s.paste}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value);
              setRefused("");
              setSaid("");
            }}
          />
        </div>
      </form>
      <Needs>{refused || problem}</Needs>
      {said && (
        <p className="pg-note st-said" role="status">
          {said}
        </p>
      )}
      <div className="st-notes">
        {has && <Note>One is saved, and I never show it again. A new one takes its place.</Note>}
        {s.many && (
          <Note>Several keys? Put one on each line. I move to the next when one runs out.</Note>
        )}
      </div>
      <p className="st-links">
        {s.url && (
          <a
            className="pg-link"
            href={s.url}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => openExternal(e, s.url)}
          >
            {s.id === "vertex" ? "Open Google Cloud" : s.free ? "Get a free key" : "Get a key"}
          </a>
        )}
        {s.id === "vertex" && (
          <label className="pg-link">
            Choose the file
            <input
              type="file"
              className="ph-sr"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) setText(await file.text());
              }}
            />
          </label>
        )}
      </p>
      {s.warn && <Note>{s.warn}</Note>}
      <Sure
        open={asking === "remove"}
        title={`Remove the ${s.name} key?`}
        go="Remove it"
        onGo={() => void save({ [s.field]: "" }).then((ok) => ok && setSaid("Removed."))}
        onClose={() => setAsking("")}
      >
        It goes from this phone. To use {s.name} again you’d have to paste a key.
      </Sure>
      <Sure
        open={asking === "leave"}
        title="Leave without saving?"
        keep="Stay here"
        go="Leave"
        onGo={onClose}
        onClose={() => setAsking("")}
      >
        The key you pasted isn’t saved yet.
      </Sure>
    </Sheet>
  );
}

const TIERS = [
  ["fast", "For small talk and quick answers"],
  ["mid", "For everyday requests"],
  ["flagship", "For hard questions and long jobs"],
];
const FROM = { benchmark: "", llm: "estimated", guess: "not measured yet" };

export function LimitsPage({ open, onClose, sysInfo, onRerankModels }) {
  const r = sysInfo.routing || {};
  const models = r.models || [];
  const resting = useResting();
  const left = useLeft();
  const [sure, setSure] = useState(false);
  const rest = new Map(resting.map((m) => [both(m.provider, m.model), m]));
  // One whose list never came can rest too: it is not in the ranking.
  const others = resting.filter(
    (m) => !models.some((x) => x.provider === m.provider && x.model === m.model),
  );
  const top = Math.max(1, ...models.map((m) => m.score || 0));
  const row = (m) => {
    const resting = rest.get(both(m.provider, m.model));
    return {
      text: m.model,
      state: resting ? "todo" : undefined,
      sub: (
        <>
          {resting
            ? `${nameOf(m.provider)}. ${resting.keys > 1 ? `${resting.keys} keys rest` : "Resting"} ${resting.until}`
            : [
                nameOf(m.provider),
                both(m.provider, m.model) in left && `${left[both(m.provider, m.model)]} left`,
                FROM[m.source],
                !m.tools && "can only talk",
              ]
                .filter(Boolean)
                .join(", ")}
          <span className="pg-meter" style={{ "--p": `${((m.score || 0) / top) * 100}%` }} />
        </>
      ),
    };
  };
  return (
    <Sheet
      open={open}
      title="Limits and ranking"
      onClose={onClose}
      action={
        onRerankModels && {
          label: r.in_progress ? "Ranking them…" : "Rank them again",
          disabled: Boolean(r.in_progress),
          onClick: () => void onRerankModels(),
        }
      }
      actions={
        <Why title="How I rank them">
          <p>
            Each request goes to the lightest kind of model that can do it. If that one fails or has
            run out, the next in line takes over, then the stronger kinds, then the lighter.
          </p>
          <p>
            The scores are the Artificial Analysis Intelligence Index
            {r.catalog ? ` (${r.catalog})` : ""}. Models it doesn’t know are estimated
            {r.estimated_by ? ` by ${r.estimated_by}` : ""} with Google Search, only when you rank
            them again. The ranking follows by itself when you add or remove a key.
          </p>
          <p>
            A model that hit its limit rests, one key at a time, so I don’t keep failing on it. “412
            left” is what the service last said of its tightest limit. Only Groq says so.
          </p>
        </Why>
      }
    >
      <Voice>
        {models.length
          ? "I try them in this order. The line shows how capable each one is."
          : "I haven’t seen your models yet. Until then I use my own list for Gemini and Groq."}
      </Voice>
      <div className="st-notes">
        {r.last_result && !r.in_progress && <Note>{r.last_result}</Note>}
        <Note>
          Ranking again looks new models up on the web, so it spends some of today’s Gemini
          requests.
        </Note>
      </div>
      {resting.length > 0 && (
        <>
          <Head>{resting.length === 1 ? "1 is resting" : `${resting.length} are resting`}</Head>
          {others.map((m) => (
            <Row
              key={both(m.provider, m.model)}
              title={m.model}
              sub={`${nameOf(m.provider)}. Resting ${m.until}`}
            />
          ))}
          <button type="button" className="pg-link" onClick={() => setSure(true)}>
            Try them all again now
          </button>
        </>
      )}
      {TIERS.map(([tier, words]) => {
        const list = models.filter((m) => m.tier === tier);
        return (
          list.length > 0 && (
            <section key={tier} className="st-rank">
              <Head>{words}</Head>
              <Steps steps={list.map(row)} />
            </section>
          )
        );
      })}
      <Sheet open={sure} low title="Try them again now?" onClose={() => setSure(false)}>
        <Note>
          They rest because their limit ran out. This only helps if that has changed, say with a new
          key or a paid plan.
        </Note>
        <div className="pg-acts">
          <button
            type="button"
            className="pg-main"
            onClick={() => {
              quota.clear();
              setSure(false);
            }}
          >
            Try them again
          </button>
          <button type="button" className="pg-second" onClick={() => setSure(false)}>
            Let them rest
          </button>
        </div>
      </Sheet>
    </Sheet>
  );
}
