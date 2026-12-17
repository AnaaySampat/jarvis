// CastDevicesGroup.jsx — Remote PC & TV ▸ Google Cast: find the Cast devices on the home
// Wi-Fi (hooks/brain/useCastLink.js) and pick the one "put this on the TV" uses. With an
// Android TV set up over ADB too, that TV stays first; say the Cast device's name to use it.
import { useState } from "react";
import { Group, More } from "./Sheet";

export default function CastDevicesGroup({ cast, adbTv = false }) {
  const [result, setResult] = useState(null);
  if (!cast) return null;
  const { castConfig, castFound = [], castScanning, findCast, pickCast, forgetCast } = cast;
  const find = async () => {
    setResult(null);
    setResult(await findCast());
  };
  return (
    <>
      <Group title="Google Cast">
        <div className="sp-field sp-row">
          <span className="sp-label">{castConfig ? castConfig.name : "No Cast device chosen"}</span>
          {castConfig && (
            <span className="sp-readout sp-readout--on">{castConfig.model || castConfig.host}</span>
          )}
        </div>
        <div className="sp-field">
          <button type="button" className="sp-btn" disabled={castScanning} onClick={find}>
            {castScanning ? "Looking…" : "Find Cast devices"}
          </button>
        </div>
        {result && (
          <div className="sp-field">
            <span className={`sp-desc ${result.ok ? "skill-out" : "skill-err"}`}>
              {result.summary}
            </span>
          </div>
        )}
        {castFound.map((d) => {
          const chosen = castConfig?.id === d.id;
          return (
            <div className="sp-field sp-row" key={d.id}>
              <span className="sp-label">
                {d.name}
                {d.model && d.model !== d.name ? (
                  <span className="sp-desc"> · {d.model}</span>
                ) : null}
              </span>
              <button
                type="button"
                className="sp-btn"
                disabled={chosen}
                aria-label={`Use ${d.name}`}
                onClick={() => setResult(pickCast(d))}
              >
                {chosen ? "Chosen" : "Use"}
              </button>
            </div>
          );
        })}
        <div className="sp-field">
          <More label="How casting works">
            A Chromecast, Google TV or a TV with Chromecast built in, on the same Wi-Fi as this
            phone. Say “put this on the TV” to send the video, song or picture on your screen, a
            link you just shared, or a QR code JARVIS made; JARVIS asks before anything goes on the
            TV.
            {adbTv
              ? " Your Android TV above is used first; say the Cast device's name to use it instead."
              : ""}
          </More>
        </div>
      </Group>
      {castConfig && (
        <button
          type="button"
          className="sp-btn sp-btn--danger rpc-wide"
          onClick={() => {
            forgetCast();
            setResult(null);
          }}
        >
          Forget this Cast device
        </button>
      )}
    </>
  );
}
