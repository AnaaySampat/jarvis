import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { LessonCard } from "./LessonCard";
import { addProposed, lessons, operatorNotes, resetProof } from "../brain/proof";

const note = {
  id: "app_note|Clock|phone_task||needs_scroll",
  made: 1,
  state: "proposed",
  kind: "app_note",
  app: "Clock",
  action: "phone_task",
  route: "",
  issue: "needs_scroll",
  line: "",
  because: 3,
};
const text = (view) => JSON.stringify(view.toJSON());
const button = (view, label) =>
  view.root.find((n) => n.type === "button" && n.children.join("") === label);
/** The row as useMemorySync builds it. */
const row = () => {
  const l = lessons()[0];
  return {
    id: l.id,
    where: l.app,
    line: l.line,
    model: l.route,
    because: l.because,
    state: l.state,
  };
};

it("acts on a lesson only from the user's tap, and stops at the next one", async () => {
  resetProof();
  addProposed([note]);
  const onChanged = vi.fn();
  let view;
  await act(async () => {
    view = create(<LessonCard lesson={row()} onChanged={onChanged} />);
  });
  expect(text(view)).toContain("Suggested");
  expect(text(view)).toContain("It went wrong ");
  expect(operatorNotes()).toEqual([]);

  await act(async () => button(view, "Turn on").props.onClick());
  expect(onChanged).toHaveBeenCalledOnce();
  expect(operatorNotes().map((n) => n.app)).toEqual(["Clock"]);
  await act(async () => view.update(<LessonCard lesson={row()} onChanged={onChanged} />));
  await act(async () => button(view, "Turn off").props.onClick());
  expect(operatorNotes()).toEqual([]);
});
