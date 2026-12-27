// What a routine is: steps that worked once, with what is needed to find their elements again. This file makes one from
// the records of a session; it holds no position, no script and nothing that was typed into a field for secrets.
import { type Beside, type Description, PureBrowserError } from "@pure-browser/driver";
import { type ActionRecord, type How, type Verb, isSecret, secretAnswer } from "./record.js";
import { risk } from "./risk.js";
import { secretInAddress, secretText } from "./secrets.js";
import { type Slot, type Values, fillSlot, piecesOf, toSlot } from "./slot.js";

/** An element, described by what it is; `elements.find` says how it is found again. */
export interface Target {
  role: string;
  name: Slot;
  /** Its test id or id: `data-testid=save`. */
  id?: string;
  /** Names of the parts of the page that it is in, outermost first. */
  path: Slot[];
  origin: string;
  /** A text beside it, by which it was told apart from others with its role and name. */
  beside?: { where: Beside["where"]; text: Slot };
  /** Its name was seen to change, so it goes by its id. */
  anyName?: true;
}

/** Every step can have a comment. */
interface Commented {
  /** Says how the step is to be done, such as "take the newest one". A run leaves such a step to the agent. */
  comment?: Slot;
}

/** A step that pure-browser does. */
export interface ActStep extends Commented {
  kind: "act";
  do: Verb;
  /** Which of the routine's pages, from 0 in the order of their first use. */
  page: number;
  /** The origin that the page must have. For `open`, that of the address; `value` is then the rest of the address. */
  origin: string;
  target?: Target;
  value?: Slot;
  how?: How;
  dialog?: { type: string; message: Slot; answer?: Slot };
  /** When it was saved it sent something that its site accepted, or led to a new document. It must do so again. */
  sends?: true;
  loads?: true;
  /** It may not be possible to undo. It needs the user's word again in every run. */
  irreversible?: true;
  /** Learned: what follows was found without this step, so it is done only when it is not. */
  onlyIfNeeded?: true;
  /** Learned: nothing else changed after this step, so nothing is waited for, and the page is not read again. */
  noLookAfter?: true;
}

/** One step. A `user` step is one that only the user can do, such as filling in a password. */
export type RoutineStep = ActStep | ({ kind: "user"; why: string } & Commented);

/** The steps with the names of what differs from run to run. */
export interface Plan {
  parameters: string[];
  steps: RoutineStep[];
}

/** One change to a plan. The key names it, so that a change that did not hold is not tried for ever. */
export interface Change {
  key: string;
  text: string;
}

/** A plan as it was at one time. */
export interface Version {
  number: number;
  changes: Change[];
  plan: Plan;
}

/** What one step was like in a run, as far as something can be learned from it. */
export interface StepRun {
  /** From 1. */
  step: number;
  /** The element had the id that the plan knows. */
  sameId: boolean;
  /** It sent, loaded and opened nothing, and every element of the page that can be used was the same after it. */
  quiet: boolean;
  /** For `scroll`: the element of the next step was there already. */
  early: boolean;
}

/** One run from the beginning. */
export interface Run {
  at: string;
  version: number;
  /** It got to the end. */
  done: boolean;
  /** How often a page was read. */
  looks: number;
  ms: number;
  steps: StepRun[];
}

/** A routine with its history. */
export interface Routine {
  format: 1;
  name: string;
  current: Version;
  /** A change that the next run tries. It takes the place of `current` when that run gets to the end. */
  trial?: Version;
  /** Older versions, the newest last. */
  before: Version[];
  /** Keys of changes that did not hold or were taken back, one entry for each time. */
  refuted: string[];
  runs: Run[];
}

/** An error of a caller who asked for a routine that cannot be. */
export const notRoutine = (message: string): PureBrowserError => new PureBrowserError("INVALID_INPUT", message);

/** How an element is found again, with parameters in the place of their texts. */
export function toTarget(element: Description, values: Values): Target {
  const { role, name, id, path, origin } = element;
  // Of several texts beside it, one that a parameter gives says the most, then one with a word in it.
  const beside = element.beside.map(({ where, text }) => ({ where, text: toSlot(text, values), plain: text }));
  const best =
    beside.find((one) => one.text.kind === "parameter") ?? beside.find((one) => /\p{L}{2}/u.test(one.plain) && !secretText(one.plain)) ?? beside[0];
  return {
    role,
    name: toSlot(name, values),
    ...(id === undefined ? {} : { id }),
    path: path.map((part) => toSlot(part, values)),
    origin,
    ...(best ? { beside: { where: best.where, text: best.text } } : {}),
  };
}

const userStep = (element: Description | undefined): RoutineStep => ({
  kind: "user",
  why: `fill in ${JSON.stringify(element?.name ?? "")}, which pure-browser does not keep`,
});

/** The step for one record. Throws INVALID_INPUT when it cannot be repeated or holds a secret. */
export function toStep(record: ActionRecord, page: number, values: Values, marked: boolean): RoutineStep {
  const step = plainStep(record, page, values, marked);
  if (record.comment) step.comment = toSlot(record.comment, values);
  const [what] = slotsOf(step).find(([, slot]) => piecesOf(slot).some((piece) => piece.kind === "text" && secretText(piece.text))) ?? [];
  if (what)
    throw notRoutine(
      `Action ${record.number}: ${what} looks like a card number, a key or a token. Name that text in \`parameters\`; then only the name is kept.`,
    );
  return step;
}

function plainStep(record: ActionRecord, page: number, values: Values, marked: boolean): RoutineStep {
  const { do: verb, element, value, parameter, user, dialog, how, number, sends, loads } = record;
  if (user !== undefined) return { kind: "user", why: user };
  if (isSecret(element) && value === undefined && ["fill", "type", "press"].includes(verb)) return userStep(element);
  if (value === "accept" && secretAnswer(dialog))
    return { kind: "user", why: `answer the prompt ${JSON.stringify(dialog?.message)}, which pure-browser does not keep` };
  if (record.result !== "ok") throw notRoutine(`Action ${number} did not work. A routine can only hold what worked.`);
  const needsElement = !["open", "back", "forward", "reload", "scroll", "press", "dialog"].includes(verb);
  if (!element && needsElement) throw notRoutine(`Action ${number} was aimed at something that has no role and name. Use a ref from a snapshot.`);
  if (element && !element.name && element.id === undefined) throw notRoutine(`The ${element.role} of action ${number} has neither a name nor an id.`);
  if (element?.ambiguous)
    throw notRoutine(
      `Action ${number} was on one of several elements that are called ${element.role} ${JSON.stringify(element.name)}, and nothing tells them apart.`,
    );
  let { origin } = record;
  let slot: Slot | undefined = parameter === undefined ? (value === undefined ? undefined : toSlot(value, values)) : { kind: "parameter", parameter };
  if (verb === "open") {
    const url = new URL(value ?? "about:blank");
    if (!/^https?:$/.test(url.protocol)) throw notRoutine(`Action ${number} opened an address that is not one of a website.`);
    origin = url.origin;
    slot = toSlot(url.href.slice(url.origin.length) || "/", values, true);
    const where = secretInAddress(fillSlot(slot, {}));
    if (where)
      throw notRoutine(`The address of action ${number} has something in ${where} that may be a secret. Name it in \`parameters\`, or leave it out.`);
  }
  return {
    kind: "act",
    do: verb,
    page,
    origin,
    ...(element ? { target: toTarget(element, values) } : {}),
    ...(slot ? { value: slot } : {}),
    ...(how ? { how } : {}),
    ...(dialog
      ? {
          dialog: {
            type: dialog.type,
            message: toSlot(dialog.message, values),
            ...(dialog.answer === undefined ? {} : { answer: toSlot(dialog.answer, values) }),
          },
        }
      : {}),
    ...(sends && ["click", "press", "dialog"].includes(verb) ? { sends } : {}),
    ...(loads && ["click", "press", "dialog"].includes(verb) ? { loads } : {}),
    ...(marked || risk(record) ? { irreversible: true as const } : {}),
  };
}

/** Every slot of a step, with what it is called in a message. */
function slotsOf(step: RoutineStep): [string, Slot][] {
  const comment: [string, Slot][] = step.comment ? [["its comment", step.comment]] : [];
  if (step.kind === "user") return comment;
  const { value, target, dialog } = step;
  return [
    ...comment,
    ...(value && step.do !== "open" ? [["what it entered", value] as [string, Slot]] : []),
    ...(target
      ? [target.name, ...target.path, ...(target.beside ? [target.beside.text] : [])].map((slot): [string, Slot] => ["its element's name", slot])
      : []),
    ...(dialog ? [dialog.message, ...(dialog.answer ? [dialog.answer] : [])].map((slot): [string, Slot] => ["the dialog", slot]) : []),
  ];
}

/** The parameters in the slots of a step. */
const parametersIn = (step: RoutineStep): string[] =>
  [...slotsOf(step).map(([, slot]) => slot), ...(step.kind === "act" && step.value ? [step.value] : [])].flatMap(namesIn);

const namesIn = (slot: Slot) => piecesOf(slot).flatMap((piece) => (piece.kind === "parameter" ? [piece.parameter] : []));

/** The parameters that a run cannot do without. A step with a comment is not done by the run, so only its comment counts. */
export function needed({ parameters, steps }: Plan): string[] {
  const used = new Set(steps.flatMap((step) => (step.comment ? namesIn(step.comment) : parametersIn(step))));
  return parameters.filter((parameter) => used.has(parameter));
}

const sameField = (one: ActionRecord, other: ActionRecord | undefined) =>
  other?.do === "fill" &&
  one.page === other.page &&
  [one.element, other.element]
    .map((element) => JSON.stringify([element?.role, element?.name, element?.id, element?.path]))
    .every((key, _, all) => key === all[0]);

/** Which actions need the user's word although no word on them says so. */
export interface PlanOptions {
  irreversible?: readonly number[];
}

/**
 * Makes a plan from records. `parameters` names texts that were used and that will differ from run to run; the plan has
 * the name wherever the text was. Throws INVALID_INPUT when a record cannot be repeated or holds a secret.
 */
export function toPlan(records: readonly ActionRecord[], parameters: Values, { irreversible = [] }: PlanOptions = {}): Plan {
  const pages: string[] = [];
  const steps: RoutineStep[] = [];
  records.forEach((record, index) => {
    // Of several texts for the same field only the last one stayed.
    if (record.do === "fill" && !record.comment && sameField(record, records[index + 1])) return;
    if (!pages.includes(record.page)) pages.push(record.page);
    const step = toStep(record, pages.indexOf(record.page), parameters, irreversible.includes(record.number));
    const last = steps.at(-1);
    if (step.kind === "user" && last?.kind === "user" && last.why === step.why && !step.comment) return;
    steps.push(step);
  });
  if (!steps.some((step) => step.kind === "act")) throw notRoutine("There is no action that worked to save.");
  const used = new Set(steps.flatMap(parametersIn));
  const unused = Object.keys(parameters).find((name) => !used.has(name));
  if (unused !== undefined) throw notRoutine(`No step used the text of the parameter ${JSON.stringify(unused)}.`);
  return { parameters: Object.keys(parameters), steps };
}
