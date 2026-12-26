/* PhoneSettings.jsx — the phone's Settings: its first page, and the pages it leads to. They lie
   on each other, so Back goes one page up (each keeps its place) and at the last one closes
   Settings: to the menu, or to whatever asked for a page directly (App.jsx openSettings). */
import { useState, useSyncExternalStore } from "react";
import { Row, Value } from "../../components/page";
import Sheet from "../../components/Sheet";
import { noticeStatus, onNotices } from "../../brain/notice/store";
import { getGrantedFolder } from "../../brain/platform";
import { noticeLine } from "../today/noticeWords";
import AccessPage from "./Access";
import AdvancedPage from "./Advanced";
import CheckPage from "./Check";
import GuidesPage from "./Guides";
import HealthPage from "./Health";
import HelpPage from "./Help";
import { KeyPage, LimitsPage, ModelsPage } from "./Models";
import { keysLine, useResting } from "./services";
import { lookLine } from "./lookNames";
import { TelegramPage, WhatsAppPage } from "./Messengers";
import SelfTestPage from "./SelfTest";
import ServersPage from "./Servers";
import VoicePage from "./Voice";
import VoicesPage from "./Voices";

const PAGES = {
  root: Root,
  voice: VoicePage,
  voices: VoicesPage,
  models: ModelsPage,
  key: KeyPage,
  limits: LimitsPage,
  access: AccessPage,
  check: CheckPage,
  guides: GuidesPage,
  advanced: AdvancedPage,
  servers: ServersPage,
  selftest: SelfTestPage,
  health: HealthPage,
  help: HelpPage,
  whatsapp: WhatsAppPage,
  telegram: TelegramPage,
};
/** The names other places know a page by (the palette, a chat's fix, the home's rows). */
const ALSO = {
  keys: "models",
  routing: "limits",
  files: "access",
  calendar: "access",
  location: "access:place",
  skills: "guides",
  doctor: "check",
  diagnostics: "advanced",
};
/** "key:groq" is the page `key` about `groq`. */
const entry = (page) => {
  const [id, about] = String(ALSO[page] ?? page ?? "root").split(":");
  return PAGES[id] ? { id, about } : { id: "root" };
};

export default function PhoneSettings({ initialPage, onClose, ...app }) {
  const [stack, setStack] = useState(() => [entry(initialPage)]);
  const back = () => (stack.length > 1 ? setStack(stack.slice(0, -1)) : onClose());
  const go = (page) => setStack([...stack, entry(page)]);
  return stack.map(({ id, about }, i) => {
    const Page = PAGES[id];
    return <Page key={`${i} ${id}`} {...app} open about={about} go={go} onClose={back} />;
  });
}

/** What I can use now, in a few words. */
function accessLine({ appControlOn, sysInfo }) {
  const all = [
    appControlOn && "other apps",
    sysInfo.calendar_sync !== false && "your calendar",
    getGrantedFolder() && "one folder",
  ].filter(Boolean);
  const line = all.join(", ");
  return line ? line[0].toUpperCase() + line.slice(1) : "Only what’s in this app";
}

function Root({ onClose, go, nav, sysInfo, screen, gestures, onOpenHandsFree, ...rest }) {
  const resting = useResting();
  const notices = useSyncExternalStore(onNotices, noticeStatus);
  return (
    <Sheet open title="Settings" onClose={onClose}>
      <Row
        title="Voice"
        sub={sysInfo.wake_word !== false ? "I wake to “Hey Jarvis”" : "I wake when you tap me"}
        onClick={() => go("voice")}
      />
      <Row title="Look" sub={lookLine(screen)} onClick={nav.look} />
      <Row title="Models and keys" sub={keysLine(sysInfo, resting)} onClick={() => go("models")} />
      <Row
        title="What I can use"
        sub={accessLine({ sysInfo, ...rest })}
        onClick={() => go("access")}
      />
      <Row title="What I notice" sub={noticeLine(notices)} onClick={nav.notices} />
      <Row
        title="Hands-free"
        sub={gestures.status.running ? "The camera is on" : "Reading aloud, steps, gestures"}
        onClick={onOpenHandsFree}
      />
      <Row
        title="Check my setup"
        sub="I look for what’s broken and offer the fix"
        onClick={() => go("check")}
      />
      <Value name="Help" value="" onClick={() => go("help")} />
      <Value name="Advanced" value="" onClick={() => go("advanced")} />
    </Sheet>
  );
}
