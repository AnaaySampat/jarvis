/* Menu.jsx — the phone's menu, opened from the home's top bar: six places, each with what is
   going on there now, and above them what needs the user. Back from a place leads here. The
   lines say only what is known: a place with nothing to say has none. */
import Icon from "../components/Icon";
import { Card } from "../components/page";
import Sheet from "../components/Sheet";

export default function Menu({ open, onClose, places, needs = [], onFind }) {
  return (
    <Sheet
      open={open}
      title="Menu"
      onClose={onClose}
      top
      action={{
        label: (
          <>
            <Icon name="search" size={22} strokeWidth={1.7} />
            Find anything
          </>
        ),
        onClick: onFind,
      }}
    >
      <nav className="pg-menu" aria-label="Menu">
        {needs.length > 0 && (
          <div className="pg-menu__needs">
            {needs.map((n) => (
              <Card key={n.id} title={n.title} sub={n.detail} left={n.left} onClick={n.open} />
            ))}
          </div>
        )}
        {places.map(({ name, line, go }) => (
          <button key={name} type="button" className="pg-row" aria-label={name} onClick={go}>
            <span>{name}</span>
            {line && <small>{line}</small>}
          </button>
        ))}
      </nav>
    </Sheet>
  );
}
