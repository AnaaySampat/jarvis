import Icon from "./Icon";
import "./mobile-app-bar.css";

/** The phone home's top bar: the ☰ (pages/Menu.jsx), the way to a new chat while the home
 *  shows one, and whether JARVIS speaks. What JARVIS is doing, and Stop, are in the bar at
 *  the bottom (PhoneHome Composer). */
export default function MobileQuickControls({
  muted,
  unread,
  menuOpen,
  onMenu,
  onMute,
  onNewChat,
}) {
  return (
    <div className="mobile-app-bar">
      <button
        type="button"
        className="mobile-app-bar__nav"
        aria-label={unread ? "Open menu, new reply" : "Open menu"}
        aria-haspopup="dialog"
        aria-expanded={Boolean(menuOpen)}
        onClick={onMenu}
      >
        <Icon name="menu" size={22} strokeWidth={1.8} />
        {unread && <span className="mobile-app-bar__dot" aria-hidden="true" />}
      </button>
      {onNewChat && (
        <button type="button" className="mobile-app-bar__new" onClick={onNewChat}>
          New chat
        </button>
      )}
      <div className="mobile-app-bar__actions" role="group" aria-label="Quick controls">
        <button
          type="button"
          className="mobile-app-bar__button mobile-app-bar__sound"
          aria-label={muted ? "Unmute JARVIS" : "Mute JARVIS"}
          aria-pressed={Boolean(muted)}
          onClick={onMute}
        >
          <Icon name={muted ? "mute" : "volume"} size={20} strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
