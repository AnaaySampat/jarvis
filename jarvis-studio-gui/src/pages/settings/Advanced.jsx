/* Advanced.jsx — what nobody needs from day to day: servers, tests, logs, and this version. */
import { useState, useSyncExternalStore } from "react";
import { Card, Head, Note, Row, Switch, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { artifactAction } from "../../brain/platform";
import { clearIntentLog, intentEntries, intentSummary } from "../../brain/intentLog";
import { clockAt, dayWords } from "../dates";
import { Needs, Sure } from "./parts";
import { useSave } from "./saving";
import { serversLine } from "./wording";

const never = () => () => {};
const NO_SERVERS = { servers: [] };
const noServers = () => NO_SERVERS;

export default function AdvancedPage({ open, onClose, go, sysInfo, onSave, updater, mcp }) {
  const [save, problem] = useSave(onSave);
  const servers = useSyncExternalStore(mcp?.subscribe ?? never, mcp?.snapshot ?? noServers);
  const [logOpen, setLogOpen] = useState(false);
  return (
    <Sheet open={open} title="Advanced" onClose={onClose}>
      <Voice>You shouldn’t need these day to day.</Voice>
      <div className="pg-g2">
        {mcp && (
          <Row title="Tool servers" sub={serversLine(servers)} onClick={() => go("servers")} />
        )}
        <Row
          title="Guides I follow"
          sub="Files about how you like things done"
          onClick={() => go("guides")}
        />
        <Row title="Self-test" sub="Now, and while you sleep" onClick={() => go("selftest")} />
        <Row
          title="How I understood you"
          sub="A log of two weeks, only on this phone"
          onClick={() => setLogOpen(true)}
        />
        <Switch
          title="Foundation preview"
          sub="Cards for tasks in the conversation. Still being tested."
          on={sysInfo.ecosystem_beta === true}
          onChange={(ecosystem_beta) => void save({ ecosystem_beta })}
        />
      </div>
      <Needs>{problem}</Needs>
      {updater && <Version updater={updater} sysInfo={sysInfo} save={save} />}
      <Row
        title="Report a problem"
        sub="You see what’s in the file before it’s shared"
        onClick={() => go("health")}
      />
      <IntentLog open={logOpen} onClose={() => setLogOpen(false)} />
    </Sheet>
  );
}

/** This version and the newer one, if there is one. Looking stays on this page; reading about
 *  a new version and installing it is the update's own dialog (UpdateDialog.jsx). */
function Version({ updater, sysInfo, save }) {
  const { state, busy, act, open } = updater;
  const [now] = useState(() => Date.now());
  const [asked, setAsked] = useState(false);
  const { release, checkedAt } = state;
  const newest = Boolean(checkedAt) && !release && !state.error;
  const day = checkedAt ? dayWords(checkedAt, now) : "";
  return (
    <>
      <Head>{`Version ${state.currentVersion || "not known"}${newest ? ", the newest" : ""}`}</Head>
      {release && (
        <Card
          title={`JARVIS ${release.versionName} is here`}
          sub={
            state.phase === "ready" ? "Downloaded. See what’s new and install it" : "See what’s new"
          }
          onClick={open}
        />
      )}
      <Row
        title="Look for an update"
        sub={
          busy && asked
            ? "Looking…"
            : checkedAt
              ? `${newest && asked ? "You have the newest. " : ""}Last looked ${day === "Today" ? "today" : day === "Yesterday" ? "yesterday" : `on ${day}`} at ${clockAt(checkedAt)}`
              : "On GitHub, where I’m published"
        }
        onClick={() => {
          setAsked(true);
          void act("check", { force: true });
        }}
      />
      <Needs>{state.error}</Needs>
      <Switch
        title="Look for updates by myself"
        sub="When you open me, and now and then after"
        on={state.automatic !== false}
        onChange={(automatic) => void act("preferences", { automatic })}
      />
      <Switch
        title="Download them on Wi-Fi"
        sub="Installing always waits for you"
        on={state.autoDownload === true}
        onChange={(autoDownload) => void act("preferences", { autoDownload })}
      />
      <Switch
        title="Offer test versions"
        sub="Newer, and less tried"
        on={sysInfo.update_channel === "beta"}
        onChange={(on) => void save({ update_channel: on ? "beta" : "stable" })}
      />
      {state.currentCode ? <Value name="Build" value={String(state.currentCode)} /> : null}
    </>
  );
}

const groups = (counts) =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([g, n]) => `${g} ${n}`)
    .join(", ");

/** What the word lists decided beside what the model made of each request (intentLog.ts). */
function IntentLog({ open, onClose }) {
  const [clearing, setClearing] = useState(false);
  const [, cleared] = useState(0);
  if (!open) return null;
  const entries = intentEntries();
  const s = intentSummary(entries);
  return (
    <Sheet
      open
      title="How I understood you"
      onClose={onClose}
      action={
        entries.length
          ? {
              label: "Share the log",
              onClick: () =>
                void artifactAction(
                  "share",
                  "jarvis-intent-log.json",
                  JSON.stringify({ summary: s, entries }, null, 2),
                ),
            }
          : undefined
      }
      actions={
        entries.length > 0 && (
          <button type="button" className="pg-tool" onClick={() => setClearing(true)}>
            Clear
          </button>
        )
      }
    >
      <Voice>
        Before a model answers, I guess from your words how hard a request is and which tools it
        needs. This log keeps my guess beside what the model made of it.
      </Voice>
      <div className="st-notes">
        <Note>
          It stays on this phone for two weeks, with the first 80 letters of each request. It
          doesn’t change how I answer.
        </Note>
      </div>
      {s.turns === 0 ? (
        <Head>Nothing in it yet</Head>
      ) : (
        <div className="pg-g3">
          <Value name="Requests" value={String(s.turns)} />
          <Value name="Rated by the model too" value={String(s.labelled)} />
          <Row
            title={`Rated differently: ${s.class_differs}`}
            sub={`I guessed ${s.words_lighter} too light and ${s.words_heavier} too heavy`}
          />
          <Row
            title={`Needed a tool I hadn’t offered: ${s.missed_turns}`}
            sub={s.missed_turns ? groups(s.missed_by_group) : undefined}
          />
          <Row
            title={`Had tools it didn’t use: ${s.unused_turns}`}
            sub={s.unused_turns ? groups(s.unused_by_group) : undefined}
          />
        </div>
      )}
      <Sure
        open={clearing}
        title="Clear this log?"
        go="Clear it"
        onGo={() => {
          clearIntentLog();
          cleared((n) => n + 1);
        }}
        onClose={() => setClearing(false)}
      >
        {`All ${entries.length} requests in it go for good. The next ones are logged again.`}
      </Sure>
    </Sheet>
  );
}
