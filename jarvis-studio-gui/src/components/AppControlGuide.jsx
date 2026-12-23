// AppControlGuide.jsx: how to switch on app control (JARVIS's accessibility service),
// including the step a sideloaded install needs on Android 13+: Android greys the switch
// out ("Restricted setting") until "Allow restricted settings" is chosen in App info.
import Sheet from "./Sheet";
import { Acts, Head, Key, Note, Row, Steps } from "./page";

export default function AppControlGuide({ open, onClose, runAction }) {
  const go = (action) => {
    onClose();
    runAction(action);
  };
  return (
    <Sheet open={open} title="Turn on app control" onClose={onClose} low>
      <Note>It lets me tap and type in other apps for you.</Note>
      <Steps
        steps={[
          {
            text: (
              <>
                Find <Key>JARVIS</Key> in Accessibility
              </>
            ),
            sub: "Often under Installed apps or Downloaded apps",
          },
          { text: "Turn it on" },
        ]}
      />
      <Acts>
        <button
          type="button"
          className="pg-main"
          onClick={() => go({ type: "open_a11y_settings" })}
        >
          Open Accessibility
        </button>
      </Acts>
      <Head>Is the switch grey?</Head>
      <Row
        title="Open App info"
        sub="Press ⋮ at the top right, then Allow restricted settings. After that, try the switch again."
        onClick={() => go({ type: "system", target: "app_permissions" })}
      />
    </Sheet>
  );
}
