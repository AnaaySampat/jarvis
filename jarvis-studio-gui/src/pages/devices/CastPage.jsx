/* CastPage.jsx — Google Cast: which speakers and TVs on this Wi-Fi answer, and the one
   "put this on the TV" uses (hooks/brain/useCastLink.js). */
import { useEffect, useRef, useState } from "react";
import { Head, Note, Row, Voice } from "../../components/page";
import Sheet, { HeaderButton } from "../../components/Sheet";
import { SpeakerThing, TvThing } from "../../components/thread";
import Said from "../Said";
import { useDo } from "../useDo";
import { Sure, Why } from "../settings/parts";

/** A Chromecast is behind a TV; a Nest or Home is a speaker. */
export const CastThing = ({ device, on }) =>
  /tv|chromecast(?! audio)|bravia|shield|display/i.test(`${device.model} ${device.name}`) ? (
    <TvThing on={on} />
  ) : (
    <SpeakerThing on={on} />
  );

export default function CastPage({ cast, adbTv, onClose }) {
  const { castConfig, castFound, castScanning, findCast, pickCast, forgetCast, runAction } = cast;
  const [run, said, busy] = useDo(runAction);
  const [none, setNone] = useState(""); // what a search that found nothing says
  const [over, setOver] = useState(null); // "more" | "forget"
  const look = async () => {
    setNone("");
    const r = await findCast();
    setNone(r.ok ? "" : r.summary);
  };
  // Coming here without one is asking for the search.
  const first = useRef(!castConfig);
  useEffect(() => {
    if (!first.current) return;
    first.current = false;
    void findCast().then((r) => setNone(r.ok ? "" : r.summary));
  }, [findCast]);
  const control = (action) => () =>
    void run({ type: "tv_control", do: action, device: castConfig.name });
  const others = castFound.filter((d) => d.id !== castConfig?.id);
  return (
    <>
      <Sheet
        open
        title={castConfig ? castConfig.name : "Cast"}
        onClose={onClose}
        action={{
          label: castScanning ? "Looking" : castConfig ? "Look for others" : "Look again",
          disabled: castScanning,
          onClick: () => void look(),
        }}
        actions={
          <>
            <Why title="How casting works">
              <p>
                It works with a Chromecast, a Google TV or anything with Google Cast built in, on
                the same Wi-Fi as this phone.
              </p>
              <p>
                Say “put this on the TV” to send the video, song or picture on your screen, a link
                you just shared or a QR code I made. I ask before anything goes on it.
              </p>
              {adbTv && (
                <p>
                  Your Android TV comes first. Say this one’s name when you mean this one instead.
                </p>
              )}
            </Why>
            {castConfig && (
              <HeaderButton icon="more" label="More" onClick={() => setOver("more")} />
            )}
          </>
        }
      >
        <Voice>
          {castConfig
            ? `Say “put this on ${adbTv ? castConfig.name : "the TV"}” and I send it here.`
            : castScanning
              ? "Looking on your Wi-Fi."
              : castFound.length
                ? "Pick the one I should send things to."
                : none || "Nothing found yet."}
        </Voice>
        {castConfig && (
          <>
            <div className="pg-keys">
              {[
                ["pause", "Pause"],
                ["resume", "Resume"],
                ["stop", "Stop"],
              ].map(([action, label]) => (
                <button key={action} type="button" disabled={busy} onClick={control(action)}>
                  {label}
                </button>
              ))}
            </div>
            <Row title="What’s playing" disabled={busy} onClick={control("status")} />
            <Said said={said} />
          </>
        )}
        {castConfig && others.length > 0 && <Head>Use another one</Head>}
        <div className="pg-g2">
          {others.map((d) => (
            <Row
              key={d.id}
              thing={<CastThing device={d} on />}
              title={d.name}
              sub={d.model && d.model !== d.name ? d.model : "It answered just now"}
              onClick={() => pickCast(d)}
            />
          ))}
        </div>
        {castConfig && none && <Note>{none}</Note>}
      </Sheet>
      <Sheet open={over === "more"} low title={castConfig?.name} onClose={() => setOver(null)}>
        <Row title="Forget it" stop onClick={() => setOver("forget")} />
      </Sheet>
      <Sure
        open={over === "forget"}
        title={`Forget ${castConfig?.name}?`}
        keep="Keep it"
        go="Forget it"
        onGo={() => {
          forgetCast();
          onClose();
        }}
        onClose={() => setOver(null)}
      >
        I stop sending things to it. Look for it again whenever you like.
      </Sure>
    </>
  );
}
