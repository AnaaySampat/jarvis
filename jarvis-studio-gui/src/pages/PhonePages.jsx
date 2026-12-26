/* PhonePages.jsx — every page of the phone's menu (App.jsx owns which are open; `nav` opens
   them). The menu stays open under a page, so Back leads to it; sheets stand in the order they
   were opened. `hud` is what only the home knows: its feed (useHomeFeed.js), the phone's
   numbers, and the way to app control's guide. Settings, Help and the live screen are App's. */
import Automations from "./Automations";
import Chats from "./Chats";
import Conversation from "./Conversation";
import Devices from "./Devices";
import Find from "./Find";
import Memory from "./Memory";
import Menu from "./Menu";
import { menuPlaces } from "./menuPlaces";
import Skills from "./Skills";
import ThingsToSay from "./ThingsToSay";
import ThisPhone from "./ThisPhone";
import Today from "./Today";
import Notices from "./today/Notices";
import ReadTimetable from "./today/ReadTimetable";
import Timetable from "./today/Timetable";

export default function PhonePages({ shown, close, nav, hud, app }) {
  const page = (name) => ({ open: shown[name], onClose: close[name], nav, hud, ...app });
  return (
    <>
      <Menu
        open={shown.menu}
        onClose={close.menu}
        onFind={nav.find}
        needs={hud.feed.needs}
        places={menuPlaces({
          nav,
          events: hud.feed.events,
          task: hud.feed.task,
          conversations: app.chat.conversations,
          memory: app.memory,
          muted: app.muted,
          pcConfig: app.pcConfig,
          pcState: app.pcState,
          tvConfig: app.tvConfig,
        })}
      />
      <Today {...page("today")} />
      <Chats {...page("chats")} />
      <Memory {...page("memory")} />
      <Automations {...page("automations")} />
      <Skills {...page("skills")} />
      <ThingsToSay {...page("ideas")} />
      <Devices {...page("devices")} />
      <ThisPhone {...page("phone")} {...hud.phone} />
      <Conversation {...page("conversation")} />
      <Timetable {...page("timetable")} />
      <Notices {...page("notices")} onToday={nav.today} />
      <Find {...page("find")} />
      {app.sharedPdf && (
        <ReadTimetable
          file={app.sharedPdf}
          onAsk={app.onUpload}
          onClose={app.onSharedPdfDone}
          onSaved={() => {
            app.onSharedPdfDone();
            nav.timetable();
          }}
        />
      )}
    </>
  );
}
