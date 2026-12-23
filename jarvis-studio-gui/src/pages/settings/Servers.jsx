/* Servers.jsx — the user's own MCP servers (brain/remote/mcp.ts): extra tools for JARVIS. A new
   one is off until its page, which lists what it can do, has been seen. */
import { useState, useSyncExternalStore } from "react";
import { Acts, Head, Note, Row, Switch, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { MAX_SERVERS } from "../../brain/remote/mcp";
import { clockAt } from "../dates";
import { Needs, Sure, Why } from "./parts";

const tools = (n) => (n === 1 ? "1 tool" : `${n} tools`);
const state = (s) =>
  s.status === "testing"
    ? "Asking it what it can do…"
    : s.status === "failed"
      ? "It didn’t answer"
      : `${s.enabled ? "On" : "Off"}${s.tools.length ? `, ${tools(s.tools.length)}` : ""}`;

function Tools({ title, list, words }) {
  if (!list.length) return null;
  return (
    <>
      <Head>{title}</Head>
      {list.map((t) => (
        <Row key={t.name} title={t.name} sub={words(t)} />
      ))}
    </>
  );
}

function ServerPage({ mcp, server, onClose }) {
  const [removing, setRemoving] = useState(false);
  const testing = server.status === "testing";
  const found = server.status === "ready";
  return (
    <Sheet
      open
      title={server.label}
      onClose={onClose}
      action={{
        label: testing ? "Asking…" : "Ask it again",
        disabled: testing,
        onClick: () => void mcp.test(server.id),
      }}
      actions={
        <button
          type="button"
          className="pg-tool"
          disabled={testing}
          onClick={() => setRemoving(true)}
        >
          Remove
        </button>
      }
    >
      <Switch
        title="Use its tools"
        sub={
          server.enabled
            ? "When a request needs one"
            : "Off. Look through what it can do below, then turn it on."
        }
        on={server.enabled}
        onChange={(on) => mcp.setEnabled(server.id, on)}
      />
      {server.status === "failed" && <Needs>{server.summary}</Needs>}
      {testing && <Note>Asking it what it can do…</Note>}
      {found && (
        <Note>
          {server.serverName ? `${server.serverName}. ` : ""}
          {server.summary} Asked at {clockAt(server.checkedAt)}.
        </Note>
      )}
      {server.status === "idle" && !testing && (
        <Note>I ask it what it can do the first time I need it, or when you press the button.</Note>
      )}
      <Tools
        title="Only reads, so I don’t ask first"
        list={server.tools.filter((t) => t.readOnly)}
        words={(t) => t.description}
      />
      <Tools
        title="May change something, so I ask you first"
        list={server.tools.filter((t) => !t.readOnly)}
        words={(t) => t.why}
      />
      <Tools title="I won’t use" list={server.refused} words={(t) => t.reason} />
      <Head>Where it is</Head>
      <p className="st-address">{server.url}</p>
      <Value name="Token" value={server.hasToken ? "Saved" : "None"} />
      <Sure
        open={removing}
        title={`Remove “${server.label}”?`}
        go="Remove it"
        onGo={() => {
          onClose();
          void mcp.remove(server.id);
        }}
        onClose={() => setRemoving(false)}
      >
        {server.hasToken
          ? "Its address and token go from this phone."
          : "Its address goes from this phone."}{" "}
        Nothing changes on the server.
      </Sure>
    </Sheet>
  );
}

function AddServer({ mcp, onClose, onAdded }) {
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      const had = new Set(mcp.snapshot().servers.map((s) => s.id));
      const res = await mcp.add({ label, url, token });
      if (!res.ok) return setProblem(res.summary);
      onAdded(mcp.snapshot().servers.find((s) => !had.has(s.id))?.id);
    } finally {
      setBusy(false);
    }
  };
  const field = (id, name, props) => (
    <>
      <label className="pg-label" htmlFor={id}>
        {name}
      </label>
      <div className="pg-field">
        <input id={id} autoComplete="off" spellCheck={false} {...props} />
      </div>
    </>
  );
  return (
    <form onSubmit={(e) => void add(e)}>
      {field("st-mcp-name", "Name", {
        value: label,
        placeholder: "Notes",
        onChange: (e) => setLabel(e.target.value),
      })}
      {field("st-mcp-url", "Address", {
        type: "url",
        value: url,
        placeholder: "https://example.com/mcp",
        autoCapitalize: "none",
        onChange: (e) => setUrl(e.target.value),
      })}
      <div className="st-notes">
        <Note>Starting with https://, or http:// on your own network or Tailscale.</Note>
      </div>
      {field("st-mcp-token", "Token, if it needs one", {
        type: "password",
        value: token,
        onChange: (e) => setToken(e.target.value),
      })}
      <Needs>{problem}</Needs>
      <Acts>
        <button type="submit" className="pg-main" disabled={busy || !label.trim() || !url.trim()}>
          {busy ? "Adding…" : "Add it"}
        </button>
        <button type="button" className="pg-second" onClick={onClose}>
          Cancel
        </button>
      </Acts>
    </form>
  );
}

export default function ServersPage({ open, onClose, mcp }) {
  const { servers } = useSyncExternalStore(mcp.subscribe, mcp.snapshot);
  const [adding, setAdding] = useState(false);
  const [about, setAbout] = useState("");
  const server = servers.find((s) => s.id === about);
  return (
    <Sheet
      open={open}
      title="Tool servers"
      onClose={onClose}
      action={
        servers.length < MAX_SERVERS
          ? { label: "Add a server", onClick: () => setAdding(true) }
          : undefined
      }
      actions={
        <Why title="What a server can do">
          <p>
            A server gives me extra tools (it speaks MCP). One that only reads runs at once. One
            that may change something waits for your OK on this phone. A tool whose settings I can’t
            check I don’t use at all.
          </p>
          <p>
            What a tool answers may be written by other people, so I take it as information and
            never as instructions.
          </p>
          <p>
            A token is kept in Android’s secure storage and only ever sent to its own server.
            Requests from your PC, WhatsApp or Telegram can’t use these.
          </p>
        </Why>
      }
    >
      {!servers.length && <Voice>None yet. If you run an MCP server, I can use its tools.</Voice>}
      {servers.map((s) => (
        <Row
          key={s.id}
          title={s.label}
          sub={state(s)}
          bad={s.status === "failed"}
          onClick={() => setAbout(s.id)}
        />
      ))}
      {servers.length >= MAX_SERVERS && <Note>That’s as many as I can keep.</Note>}
      <Sheet open={adding} low title="Add a server" onClose={() => setAdding(false)}>
        <AddServer
          mcp={mcp}
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            if (!id) return;
            setAbout(id);
            void mcp.test(id); // its page opens on what it can do
          }}
        />
      </Sheet>
      {server && <ServerPage mcp={mcp} server={server} onClose={() => setAbout("")} />}
    </Sheet>
  );
}
