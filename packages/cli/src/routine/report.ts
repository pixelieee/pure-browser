// What an agent reads about routines. Names of elements and texts of dialogs come from websites, so they are quoted.
import type { ActionRecord } from "./record.js";
import type { Change, Routine, RoutineStep } from "./routine.js";
import { type Slot, piecesOf } from "./slot.js";

/** A text with its parameters in braces, quoted unless it is nothing but one. */
function slot(value: Slot): string {
  if (value.kind === "parameter") return `{${value.parameter}}`;
  return JSON.stringify(
    piecesOf(value)
      .map((piece) => (piece.kind === "text" ? piece.text : `{${piece.parameter}}`))
      .join(""),
  );
}

/** One action of the session, for `history`. */
export function recordLine({ number, do: verb, value, element, dialog, result, page }: ActionRecord): string {
  const what = value === undefined ? "" : ` ${JSON.stringify(value.slice(0, 80))}`;
  const where = element
    ? ` on ${element.role} ${JSON.stringify(element.name)}`
    : dialog
      ? ` the ${dialog.type} ${JSON.stringify(dialog.message)}`
      : "";
  return `${number}. ${verb}${what}${where}: ${result} (${page})`;
}

/** One step, without its number. */
function stepText(step: RoutineStep): string {
  if (step.kind === "user") return `the user: ${step.why}`;
  const { do: verb, value, target, dialog, irreversible, page, origin } = step;
  const notes = [irreversible && "may not be possible to undo: needs the user's word in every run", page > 0 && `on page ${page + 1}`].filter(
    Boolean,
  );
  const end = notes.length ? ` (${notes.join("; ")})` : "";
  if (dialog)
    return `${value ? piecesOf(value).map((piece) => (piece.kind === "text" ? piece.text : "")) : verb} the ${dialog.type} ${slot(dialog.message)}${end}`;
  const what = value ? ` ${slot(verb === "open" ? { kind: "joined", pieces: [{ kind: "text", text: origin }, ...piecesOf(value)] } : value)}` : "";
  const beside = target?.beside ? ` near ${slot(target.beside.text)}` : "";
  return `${verb}${what}${target ? ` on ${target.role} ${slot(target.name)}${beside}` : ""}${end}`;
}

const sites = ({ current }: Routine) => [...new Set(current.plan.steps.flatMap((step) => (step.kind === "act" ? [step.origin] : [])))].join(", ");

const head = (routine: Routine): string => {
  const { parameters, steps } = routine.current.plan;
  const needs = parameters.length ? `, needs ${parameters.join(", ")}` : "";
  return `${routine.name}: ${steps.length} steps on ${sites(routine)}${needs}, version ${routine.current.number}`;
};

/** One line for each routine. */
export const routineList = (routines: readonly Routine[]): string => (routines.length ? routines.map(head).join("\n") : "No routine was saved yet.");

const indented = (changes: readonly Change[]) => changes.map((change) => `   ${change.text}`);

/** A routine with its steps and what is known about it. */
export function routineReport(routine: Routine): string {
  const { current, before } = routine;
  return [
    head(routine),
    ...current.plan.steps.map((step, index) => `${index + 1}. ${stepText(step)}`),
    ...(current.changes.length ? ["This version differs from the one before:", ...indented(current.changes)] : []),
    ...(before.length ? [`Older versions: ${before.map((version) => version.number).join(", ")}.`] : []),
  ].join("\n");
}
