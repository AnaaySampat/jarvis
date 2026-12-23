/* readForTests.js — finds and reads what a page shows, by the names a user would use. */

/** Everything on the page as one line of words. */
export const words = (view) => {
  const say = (n) =>
    n == null
      ? ""
      : typeof n === "string"
        ? n
        : Array.isArray(n)
          ? n.map(say).join("")
          : say(n.children);
  return say(view.toJSON()).replace(/\s+/g, " ");
};
const said = (n) => (typeof n === "string" ? n : (n.children ?? []).map(said).join(""));
/** The topmost thing to press with this name: its label, how its words start, or (after the time
 *  at the left of a row) what they hold. */
export const button = (view, name) => {
  const all = view.root.findAll(
    (n) => typeof n.type === "string" && (n.type === "button" || n.props.role === "button"),
  );
  const named = (fits) => all.filter((n) => n.props["aria-label"] === name || fits(said(n))).at(-1);
  return named((w) => w.startsWith(name)) ?? named((w) => w.includes(name));
};
export const field = (view, label) =>
  view.root.findAll((n) => typeof n.type === "string" && n.props["aria-label"] === label).at(-1);
