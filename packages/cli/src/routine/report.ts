// What an agent reads about routines. Names of elements and texts of dialogs come from websites, so they are quoted.
import { formatEffects } from "../format.js";
import type { ActionRecord } from "./record.js";
import type { Learned } from "./improve.js";
import type { Done, ReplayOptions, Stop } from "./replay.js";
import type { Change, Routine, RoutineStep } from "./routine.js";
import { type Slot, piecesOf } from "./slot.js";
import type { RunReport } from "./store.js";

/** A text with its parameters in braces, quoted unless it is nothing but one. */
export function slotText(value: Slot): string {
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
  const { current, trial, before, runs } = routine;
  const reached = runs.filter((run) => run.done).length;
  return [
    head(routine),
    ...current.plan.steps.map((step, index) => `${index + 1}. ${stepText(step)}`),
    ...(runs.length ? [`Of the last ${runs.length} runs ${reached} got to the end.`] : []),
    ...(current.changes.length ? ["This version differs from the one before:", ...indented(current.changes)] : []),
    ...(trial ? ["The next run tries:", ...indented(trial.changes)] : []),
    ...(before.length ? [`Older versions: ${before.map((version) => version.number).join(", ")}. \`restore\` goes back one.`] : []),
  ].join("\n");
}

/** What a step sent and opened, on its line. */
function causes({ writes, opened }: Done): string {
  const sent = formatEffects({ writes, opened: [], reads: 0 });
  return [...sent, ...(opened.length ? [`opened: ${opened.join(", ")}`] : [])].map((line) => `\n   ${line}`).join("");
}

function learnedLines({ kept, dropped, next }: Learned): string[] {
  return [
    ...(kept ? [`This run confirmed version ${kept.number}, which is kept:`, ...indented(kept.changes)] : []),
    ...(dropped ? [`This run did not confirm version ${dropped.number}, so the one before is back.`] : []),
    ...(next ? ["The next run tries:", ...indented(next.changes)] : []),
  ];
}

/** The report of a run: a line for each step, what each sent, and what to do about the one that it stopped at. */
export function runReport({ routine, version, replay, learned, unlearned }: RunReport, options: ReplayOptions): string {
  const { steps } = version.plan;
  const { stop, done, late, looks, ms, page } = replay;
  const count = `${done.length} step${done.length === 1 ? "" : "s"}`;
  const lines = [
    stop
      ? `${routine.name}: stopped at step ${stop.step} of ${steps.length}`
      : `${routine.name}: done, ${count}, ${looks} looks, ${(ms / 1000).toFixed(1)} s`,
  ];
  const line = (number: number) => `${number}. ${stepText(steps[number - 1] as RoutineStep)}`;
  for (const one of done) lines.push(`${line(one.step)}: ${!one.record ? "not needed" : one.step === stop?.step ? "sent" : "done"}${causes(one)}`);
  if (stop) {
    if (stop.steps) lines.push(...stop.steps.map(line), stop.note);
    else lines.push(done.some((one) => one.step === stop.step) ? `   ${stop.note}` : `${line(stop.step)}: ${stop.note}`);
    lines.push(`next: ${after(stop, routine.name, options)}`);
  }
  if (late.length) lines.push(...formatEffects({ writes: late, opened: [], reads: 0 }).map((text) => `after its step, ${text}`));
  if (page && !page.closed) lines.push(`page: ${page.id} ${page.url}`);
  if (unlearned) lines.push(`Nothing was learned from this run: ${unlearned}`);
  return [...lines, ...learnedLines(learned)].join("\n");
}

/** What to do after a stop. */
function after({ why, step, steps }: Stop, name: string, options: ReplayOptions): string {
  const onFrom = (number: number) => `run it again with \`from: ${number}\``;
  switch (why) {
    case "irreversible":
      return `if the user has asked for exactly this, ${options.from > 1 ? onFrom(options.from) : "run it again"} with \`irreversible: [${steps?.join(", ")}]\`; otherwise ask them first.`;
    case "user":
      return `ask the user to do it, then ${onFrom(step + 1)}.`;
    case "dialog":
      return `read what it asks. Answer it with \`dialog\`, or ask the user, then see where the page is and go on with \`from\`.`;
    case "not_found":
      return `take a snapshot. If another element does this step now, use it, teach the routine with \`mend\` (name ${name}, step ${step}, action: its number in \`history\`), and ${onFrom(step + 1)}.`;
    default:
      return "look at the page before anything is repeated. The steps after this one were not tried; `from` goes on at the one you name.";
  }
}
