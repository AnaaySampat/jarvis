/* Devices.jsx — this phone and what else JARVIS runs from it, drawn as they are now, and where
   else it answers. Each has its own page (pages/devices/). */
import { useState } from "react";
import { Head, Row, Value, Voice } from "../components/page";
import Sheet from "../components/Sheet";
import { PcThing, PhoneThing, TvThing } from "../components/thread";
import CastPage, { CastThing } from "./devices/CastPage";
import PairPc from "./devices/PairPc";
import PcPage from "./devices/PcPage";
import TvPage, { TvSetUp } from "./devices/TvPage";
import { TelegramPage, WhatsAppPage } from "./settings/Messengers";
import "./devices/devices.css";

const PC_NOW = {
  online: "Online",
  connecting: "Looking for it",
  offline: "I can’t reach it. I keep trying.",
  unauthorized: "It doesn’t know this phone any more",
};
/** Which messengers it says are on (Messengers.jsx has the rest). */
const WA = { always: "On", pc_off: "When your PC is off" };

const phoneNow = (d) =>
  d?.batteryPct == null
    ? "Volume, brightness and more"
    : `Battery at ${d.batteryPct}%${d.charging ? ", charging" : ""}`;

function List({ onClose, nav, hud, remote, runAction, sysInfo, onSaveConfig, ...app }) {
  const { pcConfig, pcState, tvConfig, cast } = remote;
  const [at, setAt] = useState(null); // the page over this one
  const [adding, setAdding] = useState(false);
  const paired = Boolean(
    pcConfig?.host && pcConfig?.hostId && pcConfig?.hostFingerprint && pcConfig?.hostPublicKey,
  );
  const d = hud?.phone?.d;
  const go = (page) => () => {
    setAdding(false);
    setAt(page);
  };
  const back = () => setAt(null);
  const alone = !paired && !tvConfig && !cast.castConfig;
  return (
    <>
      <Sheet
        open
        title="Devices"
        onClose={onClose}
        action={{ label: "Add a device", onClick: () => setAdding(true) }}
      >
        {alone && (
          <Voice>
            Just this phone so far. I can also run your Windows PC and your TV, and answer you on
            WhatsApp or Telegram.
          </Voice>
        )}
        <div className={alone ? "pg-g2" : undefined}>
          <Row
            thing={<PhoneThing battery={d?.batteryPct ?? null} />}
            title="This phone"
            sub={phoneNow(d)}
            onClick={nav.phone}
          />
          {paired && (
            <Row
              thing={<PcThing on={pcState === "online"} />}
              title="Your PC"
              sub={PC_NOW[pcState] ?? PC_NOW.connecting}
              bad={pcState === "unauthorized"}
              onClick={go("pc")}
            />
          )}
          {tvConfig && (
            <Row
              thing={<TvThing on={false} />}
              title={tvConfig.model || "Android TV"}
              sub="The remote, and what’s on it"
              onClick={go("tv")}
            />
          )}
          {cast.castConfig && (
            <Row
              thing={<CastThing device={cast.castConfig} on={false} />}
              title={cast.castConfig.name}
              sub={
                tvConfig ? "I cast here when you say its name" : "“Put this on the TV” goes here"
              }
              onClick={go("cast")}
            />
          )}
        </div>
        <Head>Where else I answer</Head>
        <Value name="WhatsApp" value={WA[sysInfo.wa_mode] ?? "Off"} onClick={go("whatsapp")} />
        <Value
          name="Telegram"
          value={
            !sysInfo.has_telegram_token ? "Not set up" : sysInfo.telegram_on === true ? "On" : "Off"
          }
          onClick={go("telegram")}
        />
      </Sheet>
      <Sheet open={adding} low title="What are you adding?" onClose={() => setAdding(false)}>
        {!paired && (
          <Row title="A Windows PC" sub="Scan the code JARVIS shows on it" onClick={go("pair")} />
        )}
        {!tvConfig && (
          <Row title="An Android TV" sub="Needs its IP address" onClick={go("addTv")} />
        )}
        <Row title="A speaker or TV to cast to" sub="I look on your Wi-Fi" onClick={go("cast")} />
        {!sysInfo.has_telegram_token && (
          <Row title="Telegram" sub="Needs a bot token" onClick={go("telegram")} />
        )}
      </Sheet>

      {at === "pc" && paired && (
        <PcPage
          {...app}
          nav={nav}
          runAction={runAction}
          remote={remote}
          sysInfo={sysInfo}
          onSaveConfig={onSaveConfig}
          onClose={back}
          onPairAgain={go("pair")}
        />
      )}
      {at === "pair" && (
        <PairPc onPair={remote.onPair} onClose={paired ? go("pc") : back} onDone={go("pc")} />
      )}
      {at === "tv" && tvConfig && (
        <TvPage
          tvConfig={tvConfig}
          runAction={runAction}
          nav={nav}
          onClose={back}
          onSetUp={go("addTv")}
          onForget={remote.onTvUnpair}
        />
      )}
      {at === "addTv" && (
        <TvSetUp
          tvConfig={tvConfig}
          onConnect={remote.onTvPair}
          onClose={tvConfig ? go("tv") : back}
          onDone={go("tv")}
        />
      )}
      {at === "cast" && <CastPage cast={cast} adbTv={Boolean(tvConfig)} onClose={back} />}
      <WhatsAppPage
        open={at === "whatsapp"}
        onClose={back}
        sysInfo={sysInfo}
        onSave={onSaveConfig}
      />
      <TelegramPage
        open={at === "telegram"}
        onClose={back}
        sysInfo={sysInfo}
        onSave={onSaveConfig}
      />
    </>
  );
}

export default function Devices(props) {
  return props.open ? <List {...props} /> : null;
}
