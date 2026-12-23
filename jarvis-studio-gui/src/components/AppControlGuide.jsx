// AppControlGuide.jsx — how to switch on app control (JARVIS's accessibility service),
// including the step a sideloaded install needs on Android 13+: Android greys the switch
// out ("Restricted setting") until "Allow restricted settings" is chosen in App info.
import Sheet, { Group, ActionRow } from "./Sheet";

export default function AppControlGuide({ open, onClose, runAction }) {
  const go = (action) => {
    onClose();
    runAction(action);
  };
  return (
    <Sheet
      open={open}
      title="Turn on app control"
      sub="Lets JARVIS tap and type in other apps for you."
      onClose={onClose}
      low
    >
      <div className="sp-sheet">
        <ol className="sp-desc" style={{ margin: "0 0 14px", paddingLeft: 22 }}>
          <li>
            Open Accessibility, find JARVIS (often under Installed or Downloaded apps) and turn it
            on.
          </li>
          <li>
            Switch greyed out, or a &quot;Restricted setting&quot; message? Open App info, tap ⋮ at
            the top right, choose Allow restricted settings, then try again.
          </li>
        </ol>
        <Group>
          <ActionRow
            icon="hand"
            title="Open Accessibility"
            leaves
            onClick={() => go({ type: "open_a11y_settings" })}
          />
          <ActionRow
            icon="info"
            title="Open App info"
            leaves
            onClick={() => go({ type: "system", target: "app_permissions" })}
          />
        </Group>
      </div>
    </Sheet>
  );
}
