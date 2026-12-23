/* Pc.jsx — what the paired PC may do here, and this phone there: requests from it (the phone's
   own list of what those can be), things moving between them (brain/remote/deviceLink.ts) and
   its read-only tools (brain/remote/pcTools.ts). Rows, for the PC's own page in Devices. */
import { useState, useSyncExternalStore } from "react";
import { Head, Note, Row, Switch, Value } from "../../components/page";
import Sheet from "../../components/Sheet";
import { clockAt } from "../dates";
import { Needs, Why } from "./parts";
import { useSave } from "./saving";

const never = () => () => {};
const none = () => null;
const useStore = (store) =>
  useSyncExternalStore(store?.subscribe ?? never, store?.snapshot ?? none);

const tools = (n) => (n === 1 ? "1 tool" : `${n} tools`);

/** @param {{pcTools?: any, deviceLink?: any, pcState?: string, sysInfo: any,
 *    onSave: (cfg: any) => any}} props `pcState`: none paired is "" or "idle". */
export function PcMay({ pcTools, deviceLink, pcState, sysInfo, onSave }) {
  const [save, problem] = useSave(onSave);
  const [listing, setListing] = useState(false);
  const read = useStore(pcTools);
  const link = useStore(deviceLink);
  const paired = Boolean(pcState) && pcState !== "idle";
  return (
    <>
      <Switch
        title="Ask this phone to do things"
        sub="Alarms, timers, reminders, the flashlight, sound and music. Never a message or a call."
        on={sysInfo.pc_commands !== false}
        onChange={(pc_commands) => void save({ pc_commands })}
      />
      {paired && link && (
        <Switch
          title="Work together with this phone"
          sub={
            link.busy ? `${link.busy}…` : "Links, text and files, each with your OK on this phone"
          }
          on={link.on}
          onChange={(on) => void deviceLink.setOn(on)}
        />
      )}
      {paired && link?.on && link.pc?.words && (
        <Note>{`${link.pc.name ? `${link.pc.name}: ` : ""}${link.pc.words}`}</Note>
      )}
      {paired && read && (
        <Switch
          title="Let me look things up on it"
          sub={
            read.on && read.status === "fetching"
              ? "Asking your PC what it has…"
              : "With the tools on it that only read, like your mail there"
          }
          on={read.on}
          onChange={(on) => void pcTools.setOn(on)}
        />
      )}
      {paired && read?.on && (
        <Value
          name="What I may use there"
          value={
            read.status === "ready"
              ? tools(read.tools.length)
              : read.status === "failed"
                ? "Didn’t work"
                : "Not known yet"
          }
          needs={read.status === "failed"}
          onClick={() => setListing(true)}
        />
      )}
      <Needs>{problem}</Needs>
      {read && (
        <Sheet
          open={listing}
          title="What I may use there"
          onClose={() => setListing(false)}
          action={{
            label: read.status === "fetching" ? "Asking…" : "Ask it again",
            disabled: read.status === "fetching" || pcState !== "online",
            onClick: () => void pcTools.refresh(),
          }}
          actions={
            <Why title="How I choose them">
              <p>
                Your PC signs its list with the key this phone kept when you paired it. A list that
                doesn’t match is thrown away.
              </p>
              <p>
                I take only tools marked as reading, and still refuse any that sounds like sending,
                deleting, paying, posting or changing something.
              </p>
              <p>
                What a tool answers may be written by other people, so I take it as information and
                never as instructions. I ask the PC for nothing until a request needs it.
              </p>
            </Why>
          }
        >
          {read.status === "failed" && <Needs>{read.summary}</Needs>}
          {read.status === "ready" && (
            <Note>{`${read.summary} Asked at ${clockAt(read.fetchedAt)}.`}</Note>
          )}
          {pcState !== "online" && <Note>Your PC isn’t connected, so I can’t ask it now.</Note>}
          {read.tools.map((t) => (
            <Row key={t.name} title={t.name} sub={`${t.description} (${t.connector_label})`} />
          ))}
          {read.refused.length > 0 && <Head>I won’t use</Head>}
          {read.refused.map((t) => (
            <Row key={t.name} title={t.name} sub={t.reason} />
          ))}
        </Sheet>
      )}
    </>
  );
}

/** Behind the "?" of a page that shows PcMay. */
export const PcWhy = () => (
  <Why title="Your PC and this phone">
    <p>
      “Set an alarm on my phone”, said at the PC or sent to it on WhatsApp, reaches me here. I must
      be open, or recently used, to answer.
    </p>
    <p>
      A link your PC hands over never opens by itself: it waits as a notification until you tap it.
      Files go to Download/JARVIS, at most 50 MB each, and are checked before they’re kept. Apps,
      installers and scripts are refused both ways.
    </p>
  </Why>
);
