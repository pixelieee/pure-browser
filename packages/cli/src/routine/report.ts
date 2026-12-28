// What the `routine` command answers. Names of elements and texts of dialogs come from websites, so they are quoted.
import { formatEffects } from "../format.js";
import {
  type ActionRecord,
  type Change,
  type Done,
  type Learned,
  type ReplayOptions,
  type Routine,
  type RoutineStep,
  type RunReport,
  type Stop,
  slotText,
  stepText,
} from "@pure-browser/routines";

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
    ...current.plan.steps.flatMap((step, index) => [
      `${index + 1}. ${stepText(step)}`,
      ...(step.comment ? [`   comment: ${slotText(step.comment)}`] : []),
    ]),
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
    lines.push(`next: ${after(stop, routine.name, options, steps)}`);
  }
  if (late.length) lines.push(...formatEffects({ writes: late, opened: [], reads: 0 }).map((text) => `after its step, ${text}`));
  if (page && !page.closed) lines.push(`page: ${page.id} ${page.url}`);
  if (unlearned) lines.push(`Nothing was learned from this run: ${unlearned}`);
  return [...lines, ...learnedLines(learned)].join("\n");
}

/** What to do after a stop. */
function after({ why, step, steps }: Stop, name: string, options: ReplayOptions, all: readonly RoutineStep[]): string {
  const onFrom = (number: number) => `run it again with \`from: ${number}\``;
  const goOn = step === all.length ? ". That was the last step." : `, then ${onFrom(step + 1)}.`;
  const saved = all[step - 1];
  const undo = saved?.kind === "act" && saved.irreversible;
  switch (why) {
    case "irreversible":
      return `if the user has asked for exactly this, ${options.from > 1 ? onFrom(options.from) : "run it again"} with \`irreversible: [${steps?.join(", ")}]\`; otherwise ask them first.`;
    case "user":
      return `ask the user to do it${goOn}`;
    case "comment":
      return `do this step by hand as the comment says${goOn} The line above is what the step was when it was saved.${undo ? " It may not be possible to undo, so ask the user first unless they have asked for exactly this." : ""}`;
    case "dialog":
      return `read what it asks. Answer it with \`dialog\`, or ask the user, then see where the page is and go on with \`from\`.`;
    case "not_found":
      return `take a snapshot. If another element does this step now, use it, teach the routine with \`mend\` (name ${name}, step ${step}, action: its number in \`history\`), and ${onFrom(step + 1)}.`;
    default:
      return "look at the page before anything is repeated. The steps after this one were not tried; `from` goes on at the one you name.";
  }
}
