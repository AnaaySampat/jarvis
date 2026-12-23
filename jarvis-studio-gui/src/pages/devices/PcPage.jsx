/* PcPage.jsx — the paired Windows PC: see its screen, give it something to do, what it may do
   here, and unpairing. What it is asked goes to it directly; each task needs the user's
   fingerprint here first (usePcLink.js). */
import { useState } from "react";
import { Head, Note, Row, Voice } from "../../components/page";
import Sheet, { HeaderButton } from "../../components/Sheet";
import { Strand } from "../../components/thread";
import Said from "../Said";
import { useDo } from "../useDo";
import { PcMay, PcWhy } from "../settings/Pc";
import { AskLine, Sure } from "../settings/parts";

const none = () => null;

export default function PcPage({
  onClose,
  onPairAgain,
  nav,
  runAction,
  remote,
  pcTools,
  deviceLink,
  sysInfo,
  onSaveConfig,
}) {
  const { pcConfig, pcState, taskBusy, onSendTask, onViewScreen, onUnpair } = remote;
  const [over, setOver] = useState(null); // "more" | "task" | "id" | "unpair"
  const [run, said, busy] = useDo(runAction);
  const online = pcState === "online";
  const refused = pcState === "unauthorized";
  const link = (deviceLink?.snapshot ?? none)();
  const wake = { label: busy ? "Waking it" : "Wake it up", disabled: busy };
  const action = online
    ? { label: "See its screen", onClick: onViewScreen }
    : refused
      ? { label: "Pair it again", onClick: onPairAgain }
      : { ...wake, onClick: () => void run({ type: "wake_pc" }) };
  return (
    <>
      <Sheet
        open
        title="Your PC"
        onClose={onClose}
        action={action}
        actions={
          <>
            <PcWhy />
            <HeaderButton icon="more" label="More" onClick={() => setOver("more")} />
          </>
        }
      >
        {online ? (
          <button
            type="button"
            className="pg-screen dv-screen"
            aria-label="See its screen"
            onClick={onViewScreen}
          >
            <Strand value={100} />
            <span>Online</span>
          </button>
        ) : (
          <>
            <p className="pg-title">
              {refused
                ? "Your PC doesn’t know this phone"
                : pcState === "connecting"
                  ? "Looking for your PC"
                  : "I can’t reach your PC"}
            </p>
            <Voice>
              {refused
                ? "It turned this phone away. Scan a new code on it to pair them again."
                : pcState === "connecting"
                  ? "This takes a few seconds when it’s on."
                  : "Check that it’s awake, online and running JARVIS. I keep trying by myself."}
            </Voice>
          </>
        )}
        <Said said={said} />
        {!refused && (
          <div className="pg-g2">
            <Row
              title="Give it a task"
              sub={
                taskBusy
                  ? "When I’ve finished what I’m doing"
                  : online
                    ? undefined
                    : "I try to reach it once more first"
              }
              disabled={taskBusy}
              onClick={() => setOver("task")}
            />
            <Row
              title="Take a screenshot"
              sub="The picture comes in our chat"
              disabled={taskBusy}
              onClick={() => onSendTask("take a screenshot")}
            />
            {online && link?.on && (
              <Row
                title="Send it something"
                sub="A link, some text or a file"
                onClick={() => nav.say("Send this to my PC: ")}
              />
            )}
          </div>
        )}
        <Head>What it may do</Head>
        <PcMay
          pcTools={pcTools}
          deviceLink={deviceLink}
          pcState={pcState}
          sysInfo={sysInfo}
          onSave={onSaveConfig}
        />
      </Sheet>
      <AskLine
        open={over === "task"}
        title="What should your PC do?"
        note="I ask for your fingerprint first. How it goes comes in our chat."
        label="The task"
        placeholder="Open Notepad and write a shopping list"
        rows={3}
        done="Send it"
        onDone={onSendTask}
        onClose={() => setOver(null)}
      />
      <Sheet open={over === "more"} low title="Your PC" onClose={() => setOver(null)}>
        {!refused && (
          <Row
            title="Pair it again"
            sub="Only if you reinstalled JARVIS on it"
            onClick={() => {
              setOver(null);
              onPairAgain();
            }}
          />
        )}
        {online && (
          <Row
            title="Wake it up"
            sub="For when it’s asleep"
            onClick={() => {
              setOver(null);
              void run({ type: "wake_pc" });
            }}
          />
        )}
        <Row
          title="How it’s identified"
          sub="Its address and key, to check by eye"
          onClick={() => setOver("id")}
        />
        <Row title="Unpair it" stop onClick={() => setOver("unpair")} />
      </Sheet>
      <Sheet open={over === "id"} low title="How it’s identified" onClose={() => setOver(null)}>
        <Note>{`${pcConfig.host}:${pcConfig.port || 8765}`}</Note>
        {pcConfig.altHost && <Note>{`Also ${pcConfig.altHost}`}</Note>}
        <p className="dv-print">{pcConfig.hostFingerprint}</p>
        <Note>I only talk to a PC that can prove it has this key.</Note>
      </Sheet>
      <Sure
        open={over === "unpair"}
        title="Unpair your PC?"
        keep="Keep it"
        go="Unpair it"
        onGo={() => {
          onUnpair();
          onClose();
        }}
        onClose={() => setOver(null)}
      >
        I forget its address and key and stop talking to it. To use it again you scan a new code on
        the PC.
      </Sure>
    </>
  );
}
