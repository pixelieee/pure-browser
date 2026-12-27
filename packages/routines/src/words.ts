// A step in words, for the user and for an agent. Names of elements and texts of dialogs come from websites, so they are
// quoted.
import type { RoutineStep } from "./routine.js";
import { type Slot, piecesOf } from "./slot.js";

/** A text with its parameters in braces, quoted unless it is nothing but one. */
export function slotText(value: Slot): string {
  if (value.kind === "parameter") return `{${value.parameter}}`;
  return JSON.stringify(
    piecesOf(value)
      .map((piece) => (piece.kind === "text" ? piece.text : `{${piece.parameter}}`))
      .join(""),
  );
}

/** One step, without its number. */
export function stepText(step: RoutineStep): string {
  if (step.kind === "user") return `the user: ${step.why}`;
  const { do: verb, value, target, dialog, irreversible, page, origin } = step;
  const notes = [
    irreversible && "may not be possible to undo: needs the user's word in every run",
    step.onlyIfNeeded && "only if needed",
    page > 0 && `on page ${page + 1}`,
  ].filter(Boolean);
  const end = notes.length ? ` (${notes.join("; ")})` : "";
  if (dialog)
    return `${value ? piecesOf(value).map((piece) => (piece.kind === "text" ? piece.text : "")) : verb} the ${dialog.type} ${slotText(dialog.message)}${end}`;
  const what = value
    ? ` ${slotText(verb === "open" ? { kind: "joined", pieces: [{ kind: "text", text: origin }, ...piecesOf(value)] } : value)}`
    : "";
  const beside = target?.beside ? ` near ${slotText(target.beside.text)}` : "";
  return `${verb}${what}${target ? ` on ${target.role} ${slotText(target.name)}${beside}` : ""}${end}`;
}
