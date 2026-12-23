// UpdateDialog.jsx — a new version of the phone app: what's in it, the download, the install.
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { featureSummary, formatUpdateBytes } from "../brain/platform/appUpdate";
import Sheet from "./Sheet";
import { Acts, Head, Note } from "./page";
import "./update-dialog.css";

const Changes = ({ items }) => (
  <ul className="up-list">
    {items.map((item) => (
      <li key={item.id}>
        <strong>{item.title}</strong>
        {item.description && <p>{item.description}</p>}
      </li>
    ))}
  </ul>
);
const Button = ({ quiet, ...rest }) => (
  <button type="button" className={quiet ? "pg-second" : "pg-main"} {...rest} />
);

export default function UpdateDialog({ updater }) {
  const { state, busy, act, close, skip } = updater;
  const { release, phase } = state;
  const [expanded, setExpanded] = useState(false);
  const features = release?.features || [];
  const fixes = release?.fixes || [];
  const downloading = phase === "downloading";
  const installing = phase === "installing";
  const ready = ["ready", "awaiting_permission", "awaiting_confirmation"].includes(phase);
  const done =
    state.total > 0
      ? Math.min(100, Math.max(0, Math.round(((state.downloaded || 0) / state.total) * 100)))
      : null;
  const title = release
    ? "A new version is here"
    : busy
      ? "Looking for a new version…"
      : state.error
        ? "I couldn’t look for a new version"
        : "You have the newest version";
  const about = release
    ? [
        `JARVIS ${release.versionName}${release.channel === "beta" ? " (beta)" : ""}`,
        release.asset && formatUpdateBytes(release.asset.size),
        state.currentVersion && `you have ${state.currentVersion}`,
      ]
    : [`JARVIS ${state.currentVersion || "…"}`];

  return (
    <Sheet open low title={title} onClose={close}>
      <Note>{about.filter(Boolean).join(", ")}</Note>
      {release && (
        <>
          <Head>{featureSummary(features)}</Head>
          <Changes items={expanded ? features : features.slice(0, 4)} />
          {expanded && fixes.length > 0 && (
            <>
              <Head>Fixes</Head>
              <Changes items={fixes} />
            </>
          )}
          {(features.length > 4 || fixes.length > 0) && (
            <button
              type="button"
              className="pg-link"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show less" : "See all changes"}
            </button>
          )}
          {release.legacy && <Note>This one is downloaded from its page on the web.</Note>}
          {release.incompatible && <Note>It doesn’t run on this phone’s version of Android.</Note>}
        </>
      )}
      {downloading && (
        <div className="up-load">
          <div
            className="up-bar"
            role="progressbar"
            aria-label="Download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={done ?? undefined}
          >
            <span style={{ width: `${done ?? 0}%` }} />
          </div>
          <Note>
            {done === null
              ? "Waiting for the network…"
              : `${formatUpdateBytes(state.downloaded)} of ${formatUpdateBytes(state.total)}`}
          </Note>
        </div>
      )}
      {ready && (
        <Note>
          {phase === "awaiting_permission"
            ? "Allow JARVIS to install updates in Android’s settings, then tap Install update again."
            : "Downloaded and checked. Android asks you once more before it installs."}
        </Note>
      )}
      {installing && (
        <Note>Go on in Android’s installer. If you don’t see it, tap its notification.</Note>
      )}
      <div aria-live="polite">
        {state.error && (
          <p className="up-error" role="alert">
            {state.error}
          </p>
        )}
      </div>
      {!release && Boolean(state.retryAt) && (
        <Note>
          I can look again after{" "}
          {new Date(state.retryAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
        </Note>
      )}
      <Acts>
        {release && !release.incompatible && !release.legacy && !downloading && !installing && (
          <Button disabled={busy} onClick={() => void act(ready ? "install" : "download")}>
            {busy ? "One moment…" : ready ? "Install update" : "Download update"}
          </Button>
        )}
        {release?.legacy && (
          <Button
            onClick={() =>
              void invoke("plugin:phone|open_url", { url: release.url }).catch(() => {})
            }
          >
            Open its page
          </Button>
        )}
        {downloading && (
          <Button quiet disabled={busy} onClick={() => void act("cancel")}>
            Cancel the download
          </Button>
        )}
        {release ? (
          <>
            <Button quiet onClick={close}>
              {downloading ? "Keep downloading, close this" : "Remind me tomorrow"}
            </Button>
            {!downloading && !installing && (
              <Button quiet onClick={skip}>
                Skip this version
              </Button>
            )}
          </>
        ) : (
          <Button onClick={close}>Done</Button>
        )}
      </Acts>
    </Sheet>
  );
}
