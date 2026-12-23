/* lookNames.js — what the look's settings are called on the phone. */
import { DEFAULT_LOOK, panelShown, THEMES } from "../../brain/mobile/screenConfig";

/** Round the wheel, in the order of the colours themselves. */
export const COLOURS = [
  ["cyan", "Cyan"],
  ["blue", "Blue"],
  ["purple", "Violet"],
  ["magenta", "Magenta"],
  ["pink", "Pink"],
  ["red", "Red"],
  ["orange", "Orange"],
  ["amber", "Amber"],
  ["gold", "Gold"],
  ["lime", "Lime"],
  ["green", "Green"],
  ["white", "White"],
].map(([id, name]) => ({ id, name, accent: THEMES[id][0], accent2: THEMES[id][1] }));

export function colourName(accent = DEFAULT_LOOK.accent) {
  const hex = accent.toLowerCase();
  return (
    COLOURS.find((c) => c.accent === hex)?.name ??
    (hex === THEMES.crimson[0] ? "Crimson" : "Your own")
  );
}

/** The backgrounds that look different here. Behind the orb there is only the plain dark: the
 *  moving depth and the glow belong to the reactor. */
export const backgrounds = (reactor) => [
  ...(reactor
    ? [
        ["3d", "Depth"],
        ["solid", "Glow"],
        ["minimal", "Midnight"],
      ]
    : [["3d", "Midnight"]]),
  ["grid", "Grid"],
  ["aurora", "Aurora"],
  ["image", "Your picture"],
];

/** Which of them is on: [id, name]. */
export function backgroundOf(s) {
  const all = backgrounds(s.core === "reactor");
  return all.find(([id]) => id === (s.background || DEFAULT_LOOK.background)) ?? all[0];
}

/** "Cyan, midnight": the line under Look in Settings. */
export function lookLine(screen) {
  const s = { ...DEFAULT_LOOK, ...screen };
  const [, background] = backgroundOf(s);
  return `${colourName(s.accent)}, ${background.toLowerCase()}`;
}

/** The cards that can still stand under the home: switched on before, or by asking for one. */
const CARDS = [
  ["system", "This phone"],
  ["power", "Battery"],
  ["network", "Network"],
  ["terminal", "What I did"],
];
export const cardsOn = (panels) => CARDS.filter(([id]) => panelShown(panels, id));
