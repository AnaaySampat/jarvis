// Customize.jsx — Appearance on the desktop; the phone's page is pages/settings/Look.jsx.
// It opens on a short menu; each row is its own page: Theme, Colours & style (font,
// cards, centrepiece, gauges, corners, glow), Background, Home cards (density, which
// show, in what order).
// Sends partial screen-config patches; brain/mobile/screenConfig.ts checks and stores
// them, so JARVIS (the customize_screen tool) and the user edit the same state.

import { useState, useRef } from "react";
import Sheet from "./Sheet";
import Icon from "./Icon";
import { Switch, ConfirmButton, AddField } from "./controls";
import { BUILT_IN, isLook, readThemeFile, saveThemeFile, shrinkImage, useLivePatch } from "./look";
import { DEFAULT_LOOK, moveInColumn, panelShown, THEMES } from "../brain/mobile/screenConfig";

const SWATCHES = [
  "cyan",
  "blue",
  "amber",
  "gold",
  "red",
  "green",
  "purple",
  "magenta",
  "pink",
  "orange",
  "white",
];

const CHOICES = [
  {
    key: "font",
    label: "Font",
    options: [
      ["clean", "Clean"],
      ["hud", "HUD"],
    ],
  },
  {
    key: "cards",
    label: "Cards",
    options: [
      ["clean", "Clean"],
      ["hud", "HUD"],
    ],
  },
  {
    key: "core",
    label: "Centrepiece",
    options: [
      ["orb", "Orb"],
      ["reactor", "Arc reactor"],
    ],
  },
  {
    key: "gauges",
    label: "Gauges",
    options: [
      ["bars", "Bars"],
      ["rings", "Rings"],
    ],
  },
];
const BACKGROUNDS = [
  { id: "grid", label: "Grid" },
  { id: "solid", label: "Glow" },
  { id: "aurora", label: "Aurora" },
  { id: "minimal", label: "Minimal" },
  { id: "3d", label: "3D" },
];
const DENSITIES = [
  ["normal", "Comfortable"],
  ["compact", "Compact"],
];
const PANEL_LABELS = {
  system: "System",
  power: "Power",
  agenda: "Agenda",
  weather: "Weather",
  network: "Network",
  terminal: "Command log",
};

// The menu's pages.
const PAGES = [
  { id: "theme", title: "Theme" },
  { id: "style", title: "Colours & style" },
  { id: "background", title: "Background" },
  { id: "cards", title: "Home cards" },
];

function Seg({ label, value, options, onPick }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          className={`seg-btn${value === id ? " is-on" : ""}`}
          onClick={() => onPick(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export default function Customize({ screen, onClose, onPatch }) {
  const [s, live] = useLivePatch(screen, onPatch);
  const [error, setError] = useState("");
  const [page, setPage] = useState("menu");
  const bodyRef = useRef(null);
  const picture = useRef(null);
  const themeFile = useRef(null);
  const panels = s.panels || {};
  const accent = (s.accent || "#00e5ff").toLowerCase();
  const background = s.background || DEFAULT_LOOK.background;
  const saved = s.presets || [];
  const column = [
    ...(s.order?.left ?? ["system", "power", "agenda"]),
    ...(s.order?.right ?? ["weather", "network", "terminal"]),
  ];
  const isOn = (look) => isLook(s, look);

  const choosePicture = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      onPatch({ background: "image", image: await shrinkImage(file) });
      setError("");
    } catch {
      setError("That picture couldn't be opened — try a JPEG or PNG.");
    }
  };
  const importTheme = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      onPatch({ import_preset: await readThemeFile(file) });
      setError("");
    } catch {
      setError("That file isn't a JARVIS theme.");
    }
  };

  const shown = (key) => panelShown(panels, key);
  const presetName =
    BUILT_IN.find((p) => isOn(p.look))?.label ?? saved.find((p) => isOn(p))?.name ?? "Custom";
  const bgLabel =
    background === "image"
      ? "Picture"
      : (BACKGROUNDS.find((b) => b.id === background)?.label ?? background);
  const current = PAGES.find((p) => p.id === page);
  const open = (id) => {
    setError("");
    setPage(id);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };
  const back = () => open("menu");

  return (
    <Sheet
      open
      title="Appearance"
      onClose={onClose}
      onBack={current ? back : undefined}
      backLabel={current?.title}
      className="sp--cz"
      bodyRef={bodyRef}
      footer={
        <div className="cz-foot">
          {current ? (
            <span />
          ) : (
            <ConfirmButton
              confirmLabel="Reset everything?"
              onConfirm={() => onPatch({ reset: true })}
              title="Back to the default look and layout (your saved themes stay)"
            >
              Reset to defaults
            </ConfirmButton>
          )}
          <button type="button" className="btn btn--primary" onClick={onClose}>
            Done
          </button>
        </div>
      }
    >
      <div className="cz-body">
        {!current && (
          <>
            <p className="cz-note cz-lede">
              Changes apply live. You can also just tell JARVIS — “make the screen amber”, or
              “switch to Iron Man mode”.
            </p>
            <MenuGroup label="Look">
              <MenuRow
                icon="palette"
                title="Theme"
                value={presetName}
                onClick={() => open("theme")}
              />
              <MenuRow
                icon="sparkle"
                title="Colours & style"
                value={<span className="cz-dot" style={{ "--sw": accent }} aria-hidden />}
                onClick={() => open("style")}
              />
              <MenuRow
                icon="image"
                title="Background"
                value={bgLabel}
                onClick={() => open("background")}
              />
            </MenuGroup>
            <MenuGroup label="Layout">
              <MenuRow
                icon="layout"
                title="Home cards"
                value={`${column.filter(shown).length} of ${column.length} shown`}
                onClick={() => open("cards")}
              />
            </MenuGroup>
          </>
        )}
        {error && (
          <div className="cz-err" role="alert">
            {error}
          </div>
        )}
        {page === "theme" && (
          <>
            <section className="cz-sec">
              <p className="cz-note">
                Start from one, change anything below, then save it as your own.
              </p>
              <div className="cz-presets">
                {BUILT_IN.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`cz-preset${isOn(p.look) ? " is-on" : ""}`}
                    onClick={() => onPatch({ style: p.id })}
                  >
                    {p.label}
                  </button>
                ))}
                {saved.map((p) => (
                  <span
                    key={p.name}
                    className={`cz-preset cz-preset--mine${isOn(p) ? " is-on" : ""}`}
                  >
                    <button
                      type="button"
                      className="cz-preset-name"
                      onClick={() => onPatch({ preset: p.name })}
                      style={{ "--sw": p.accent }}
                    >
                      {p.name}
                    </button>
                    <button
                      type="button"
                      className="cz-preset-act"
                      onClick={() => saveThemeFile(p)}
                      aria-label={`Save ${p.name} to a file`}
                    >
                      <Icon name="download" size={13} />
                    </button>
                    <ConfirmButton
                      className="cz-preset-act"
                      confirmLabel="Delete?"
                      title={`Delete ${p.name}`}
                      onConfirm={() => onPatch({ delete_preset: p.name })}
                    >
                      <Icon name="trash" size={13} />
                    </ConfirmButton>
                  </span>
                ))}
              </div>
              <div className="cz-preset-bar">
                <AddField
                  placeholder="Name this look to save it"
                  button="Save"
                  mono={false}
                  label="Theme name"
                  onAdd={(name) => onPatch({ save_preset: name })}
                />
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => themeFile.current?.click()}
                >
                  <Icon name="upload" size={14} />
                  Import…
                </button>
                <input
                  ref={themeFile}
                  type="file"
                  // A theme shared from the phone travels as text/plain (ArtifactViewer.share), and
                  // the file it was saved as can keep that type: let it be picked.
                  accept=".json,application/json,text/plain"
                  hidden
                  onChange={importTheme}
                />
              </div>
            </section>
          </>
        )}
        {page === "style" && (
          <>
            <section className="cz-sec">
              <h3>Colours</h3>
              <div className="cz-colors">
                <div className="cz-swatches" role="radiogroup" aria-label="Accent colour">
                  {SWATCHES.map((name) => {
                    const [a, a2] = THEMES[name];
                    const on = accent === a;
                    return (
                      <button
                        key={name}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        aria-label={name}
                        className={`cz-swatch ${on ? "cz-swatch--on" : ""}`}
                        style={{ "--sw": a }}
                        onClick={() => onPatch({ accent: a, accent2: a2 })}
                      >
                        {on && <Icon name="check" size={14} strokeWidth={2.4} />}
                      </button>
                    );
                  })}
                </div>
                <span className="cz-picks">
                  <label className="cz-pick">
                    <input
                      type="color"
                      value={accent}
                      onChange={(e) => live({ accent: e.target.value })}
                    />
                    Main
                  </label>
                  <label className="cz-pick">
                    <input
                      type="color"
                      value={(s.accent2 || "#6fe9ff").toLowerCase()}
                      onChange={(e) => live({ accent2: e.target.value })}
                    />
                    Second
                  </label>
                </span>
              </div>
            </section>

            <section className="cz-sec">
              <h3>Style</h3>
              <div className="cz-look">
                {CHOICES.map((c) => (
                  <div key={c.key} className="cz-look-row">
                    <span className="cz-look-l">{c.label}</span>
                    <Seg
                      label={c.label}
                      value={s[c.key]}
                      options={c.options}
                      onPick={(v) => onPatch({ [c.key]: v })}
                    />
                  </div>
                ))}
                {[
                  ["corners", "Corners", 24, "px"],
                  ["glow", "Glow", 100, "%"],
                ].map(([k, label, max, unit]) => (
                  <label key={k} className="cz-look-row">
                    <span className="cz-look-l">{label}</span>
                    <input
                      type="range"
                      className="cz-range"
                      min={0}
                      max={max}
                      value={s[k] ?? 0}
                      onChange={(e) => live({ [k]: Number(e.target.value) })}
                    />
                    <span className="cz-look-v">
                      {s[k] ?? 0}
                      {unit}
                    </span>
                  </label>
                ))}
              </div>
            </section>
          </>
        )}
        {page === "background" && (
          <>
            <section className="cz-sec">
              <h3>Background</h3>
              <div className="cz-bgs" role="radiogroup" aria-label="Background">
                {BACKGROUNDS.map((bg) => (
                  <button
                    key={bg.id}
                    type="button"
                    role="radio"
                    aria-checked={background === bg.id}
                    className={`cz-bg ${background === bg.id ? "is-on" : ""}`}
                    onClick={() => onPatch({ background: bg.id })}
                  >
                    <span className={`cz-bg-prev cz-bg-prev--${bg.id}`} aria-hidden />
                    <span className="cz-bg-l">{bg.label}</span>
                  </button>
                ))}
                <button
                  type="button"
                  role="radio"
                  aria-checked={background === "image"}
                  className={`cz-bg ${background === "image" ? "is-on" : ""}`}
                  onClick={() =>
                    s.image ? onPatch({ background: "image" }) : picture.current?.click()
                  }
                >
                  <span
                    className="cz-bg-prev cz-bg-prev--image"
                    aria-hidden
                    style={s.image ? { backgroundImage: `url("${s.image}")` } : undefined}
                  >
                    {!s.image && <Icon name="image" size={18} />}
                  </span>
                  <span className="cz-bg-l">Picture</span>
                </button>
              </div>
              {background === "image" && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => picture.current?.click()}
                >
                  <Icon name="image" size={13} />
                  Choose another picture…
                </button>
              )}
              <input ref={picture} type="file" accept="image/*" hidden onChange={choosePicture} />
            </section>
          </>
        )}
        {page === "cards" && (
          <>
            <section className="cz-sec">
              <h3>Density</h3>
              <Seg
                label="Density"
                value={s.density || "normal"}
                onPick={(v) => onPatch({ density: v })}
                options={DENSITIES}
              />
            </section>

            <section className="cz-sec">
              <h3>Cards</h3>
              <p className="cz-note">Show or hide each card, and move it up or down.</p>
              <div className="cz-railcol">
                {column.map((key, i) => {
                  const visible = panelShown(panels, key);
                  const name = PANEL_LABELS[key] || key;
                  const move = (delta) => onPatch({ order: moveInColumn(s.order, key, delta) });
                  return (
                    <div key={key} className={`cz-panel-row ${visible ? "" : "is-hidden"}`}>
                      <Switch
                        checked={visible}
                        label={`Show ${name}`}
                        onChange={(on) => onPatch({ panels: { [key]: on } })}
                      />
                      <span className="cz-panel-name">{name}</span>
                      <button
                        type="button"
                        className="cz-move"
                        disabled={i === 0}
                        aria-label={`Move ${name} up`}
                        onClick={() => move(-1)}
                      >
                        <Icon name="chevUp" size={17} />
                      </button>
                      <button
                        type="button"
                        className="cz-move"
                        disabled={i === column.length - 1}
                        aria-label={`Move ${name} down`}
                        onClick={() => move(1)}
                      >
                        <Icon name="chevDown" size={17} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </div>
    </Sheet>
  );
}

/* The menu: one row per page, each with what it's set to now. */
function MenuGroup({ label, children }) {
  return (
    <div className="cz-menu-block">
      <div className="sp-nav-label">{label}</div>
      <div className="sp-nav-group">{children}</div>
    </div>
  );
}

function MenuRow({ icon, title, value, onClick }) {
  return (
    <button type="button" className="sp-nav-row cz-menu-row" onClick={onClick}>
      <Icon name={icon} size={18} className="sp-nav-ico" />
      <span className="sp-nav-title">{title}</span>
      {value != null && <span className="cz-menu-v">{value}</span>}
      <Icon name="chevronRight" size={16} className="sp-nav-chev" />
    </button>
  );
}
