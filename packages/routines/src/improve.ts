// Makes a routine shorter and surer from the records of its runs. A change is first a trial: the next run uses it,
// and only a run that gets to the end keeps it. The version before stays and can be brought back. The rules are
// pure-computer's.
import { isDeepStrictEqual } from "node:util";
import type { ActionRecord } from "./record.js";
import {
  type ActStep,
  type Change,
  type Plan,
  type Routine,
  type RoutineStep,
  type Run,
  type StepRun,
  type Version,
  notRoutine,
  toStep,
} from "./routine.js";
import { type Slot, type Values, slotText } from "./slot.js";

/** So many runs in a row must agree before something is changed. */
const RUNS = 2;
/** A run can stop for reasons of its own, so one failure does not rule a change out. */
const FAILURES = 2;
const KEPT_VERSIONS = 5;
const KEPT_RUNS = 10;

interface Rule {
  key: string;
  text: string;
  /** Whether a run speaks for the change. */
  shows(run: StepRun): boolean;
  /** Whether there is something to change. */
  applies(step: ActStep): boolean;
  change(step: ActStep): void;
}

const RULES: readonly Rule[] = [
  {
    key: "look",
    text: "not waited and not looked at the page again after it, because nothing else changed",
    shows: (run) => run.quiet,
    applies: (step) => !step.noLookAfter,
    change: (step) => {
      step.noLookAfter = true;
    },
  },
  {
    key: "skip",
    text: "left out when the next element is there without it",
    shows: (run) => run.early,
    applies: (step) => !step.onlyIfNeeded,
    change: (step) => {
      step.onlyIfNeeded = true;
    },
  },
  {
    key: "id",
    text: "found without its id, because the page gives a new one every time",
    shows: (run) => !run.sameId,
    applies: (step) => step.target?.id !== undefined,
    change: (step) => {
      delete step.target?.id;
    },
  },
];

const ruledOut = (routine: Routine, key: string) => routine.refuted.filter((other) => other === key).length >= FAILURES;

const nextNumber = (routine: Routine) => Math.max(routine.current.number, ...routine.before.map((version) => version.number)) + 1;

/** The next version, when the last runs agree on something that is not ruled out. */
function improved(routine: Routine): Version | undefined {
  const runs = routine.runs.slice(-RUNS);
  if (runs.length < RUNS || !runs.every((run) => run.done)) return undefined;
  const plan = structuredClone(routine.current.plan);
  const changes: Change[] = [];
  plan.steps.forEach((step, index) => {
    if (step.kind !== "act") return;
    const seen = runs.map((run) => run.steps.find((other) => other.step === index + 1));
    for (const rule of RULES) {
      const key = `${rule.key}:${index + 1}`;
      if (ruledOut(routine, key) || !rule.applies(step) || !seen.every((run) => run && rule.shows(run))) continue;
      rule.change(step);
      changes.push({ key, text: `step ${index + 1}: ${rule.text}` });
    }
  });
  return changes.length ? { number: nextNumber(routine), changes, plan } : undefined;
}

/** The version that the next run from the beginning uses. */
export const versionToRun = (routine: Routine): Version => routine.trial ?? routine.current;

/** What came of a run for the routine: which changes were kept, dropped, or are to be tried next. */
export interface Learned {
  kept?: Version;
  dropped?: Version;
  next?: Version;
}

/** Takes a finished run into the routine. Changes `routine`. */
export function learn(routine: Routine, run: Run): Learned {
  const learned: Learned = {};
  const { trial } = routine;
  routine.runs = [...routine.runs, run].slice(-KEPT_RUNS);
  if (trial && run.version === trial.number) {
    delete routine.trial;
    if (run.done) {
      learned.kept = trial;
      replace(routine, trial);
    } else {
      learned.dropped = trial;
      routine.refuted.push(...trial.changes.map((change) => change.key));
    }
  }
  const next = improved(routine);
  if (next) {
    learned.next = next;
    routine.trial = next;
  }
  return learned;
}

/** Puts a version in the place of the current one, which stays among the older ones. */
function replace(routine: Routine, version: Version): void {
  routine.before = [...routine.before, routine.current].slice(-KEPT_VERSIONS);
  routine.current = version;
}

/** Makes a version of a plan that was saved under a name that exists. What was learned about the old one is void. */
export function overwrite(routine: Routine, plan: Version["plan"], text: string): void {
  replace(routine, { number: nextNumber(routine), changes: [{ key: "saved", text }], plan });
  delete routine.trial;
  routine.refuted = [];
  routine.runs = [];
}

/** Brings the version before back. What the later one had changed is not tried again. Throws INVALID_INPUT when there is none. */
export function restore(routine: Routine): Version {
  const version = routine.before.pop();
  if (!version) throw notRoutine("There is no older version of this routine.");
  const undone = [routine.current, routine.trial].flatMap((later) => later?.changes.map((change) => change.key) ?? []);
  for (let index = 0; index < FAILURES; index++) routine.refuted.push(...undone);
  routine.current = version;
  delete routine.trial;
  routine.runs = [];
  return version;
}

/**
 * Learns from an action that did by hand what step `number` could not: the step goes to that action's element from now
 * on. When only its name is another one, it goes by its id from now on; when only its id is, by its name. `values` are
 * those of the run that stopped, to know the parameters in the new name.
 */
export function mend(routine: Routine, number: number, record: ActionRecord, values: Values): Version {
  const plan = structuredClone(routine.current.plan);
  const old = plan.steps[number - 1];
  if (old?.kind !== "act") throw notRoutine(`Step ${number} is not one that pure-browser does.`);
  if (record.do !== old.do) throw notRoutine(`Step ${number} is "${old.do}", but action ${record.number} is "${record.do}".`);
  const step = toStep(record, old.page, values, old.irreversible === true);
  if (step.kind !== "act") throw notRoutine(`Action ${record.number} is one that only the user can do.`);
  // What was typed by hand this time is not what the step is to type from now on.
  if (old.value && old.do !== "open") step.value = old.value;
  if (old.comment) step.comment = old.comment;
  const { target } = step;
  if (target && old.target && old.target.role === target.role && old.target.id !== undefined) {
    const sameName = JSON.stringify(old.target.name) === JSON.stringify(target.name);
    if (old.target.id === target.id && !sameName) target.anyName = true;
    if (old.target.id !== target.id && sameName) delete target.id;
  }
  plan.steps[number - 1] = step;
  const version: Version = {
    number: nextNumber(routine),
    changes: [{ key: `element:${number}`, text: `step ${number}: goes to the element of action ${record.number}` }],
    plan,
  };
  routine.trial = version;
  return version;
}

/** Puts a comment on step `number`, in the place of the one that it has; none takes it away. It counts from the next run on. */
export function comment(routine: Routine, number: number, text: Slot | undefined): void {
  const old = routine.current.plan.steps[number - 1];
  if (!old) throw notRoutine(`It has the steps 1 to ${routine.current.plan.steps.length}.`);
  if (isDeepStrictEqual(old.comment, text)) throw notRoutine(`Step ${number} has ${text ? "that comment already" : "no comment"}.`);
  const put = (plan: Plan): Plan => {
    const changed = structuredClone(plan);
    const step = changed.steps[number - 1] as RoutineStep;
    if (text) step.comment = text;
    else delete step.comment;
    return changed;
  };
  const was = old.comment ? slotText(old.comment) : "none";
  const { trial } = routine;
  replace(routine, {
    number: nextNumber(routine),
    changes: [{ key: `comment:${number}`, text: `step ${number}: the comment is ${text ? slotText(text) : "none"}, it was ${was}` }],
    plan: put(routine.current.plan),
  });
  if (trial) routine.trial = { ...trial, number: nextNumber(routine), plan: put(trial.plan) };
}
