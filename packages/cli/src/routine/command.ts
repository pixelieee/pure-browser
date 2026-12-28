// The `routine` command: what was done in this session, and routines made of it. Its arguments, and which of them each
// verb takes.
import { type Admit, type Routine, type Routines, type Values, notRoutine } from "@pure-browser/routines";
import type { Args, Param } from "../args.js";
import type { Command, Output } from "../commands.js";
import { type Limits, admitFile, admitUrl } from "../limits.js";
import type { Session } from "../session.js";
import { recordLine, routineList, routineReport, runReport } from "./report.js";

interface Deed {
  /** Its arguments besides `do`; the first ones are required. */
  takes: readonly string[];
  required: number;
  run(routines: Routines, args: Args, session: Session, limits: Limits, signal?: AbortSignal): Promise<Output>;
}

const told = (text: string, data: unknown): Output => ({ text, data });
const shown = (routine: Routine, before = ""): Output => told(before + routineReport(routine), routine);
const nameOf = (args: Args) => args.name as string;

const DEEDS: Record<string, Deed> = {
  history: {
    takes: [],
    required: 0,
    run: async ({ records }) => told(records.all().map(recordLine).join("\n") || "Nothing was done yet.", records.all()),
  },
  list: {
    takes: [],
    required: 0,
    run: async (routines) => {
      const all = await routines.all();
      return told(routineList(all), all);
    },
  },
  show: { takes: ["name"], required: 1, run: async (routines, args) => shown(await routines.get(nameOf(args))) },
  save: {
    takes: ["name", "steps", "parameters", "irreversible"],
    required: 1,
    run: async (routines, args) => {
      const { steps, parameters = {}, irreversible = [] } = args as { steps?: number[]; parameters?: Values; irreversible?: number[] };
      return shown(await routines.save(nameOf(args), steps, parameters, irreversible), "Saved. ");
    },
  },
  run: {
    takes: ["name", "parameters", "page", "from", "irreversible"],
    required: 1,
    run: async (routines, args, session, limits, signal) => {
      const {
        parameters = {},
        irreversible = [],
        from = 1,
        page,
      } = args as { parameters?: Values; irreversible?: number[]; from?: number; page?: string };
      const options = { values: parameters, irreversible, from, ...(page === undefined ? {} : { page }) };
      const admit: Admit = { url: (address) => admitUrl(address, limits), file: (path) => admitFile(path, limits) };
      const context = { browser: await session.browser(), admit, ...(signal ? { signal } : {}) };
      const report = await routines.run(nameOf(args), options, context);
      const { done, stop, looks, ms } = report.replay;
      const data = {
        done: done.map(({ step, record, writes }) => ({ step, result: record?.result ?? "not_needed", writes })),
        ...(stop ? { stop } : {}),
        looks,
        ms,
      };
      return { ...told(runReport(report, options), data), ...(stop ? { failed: true } : {}) };
    },
  },
  mend: {
    takes: ["name", "step", "action"],
    required: 3,
    run: async (routines, args) => {
      const version = await routines.mend(nameOf(args), args.step as number, args.action as number);
      return told(`The next run from the beginning tries it: ${version.changes.map((change) => change.text).join("; ")}.`, version);
    },
  },
  comment: {
    takes: ["name", "step", "text"],
    required: 3,
    run: async (routines, args) => shown(await routines.comment(nameOf(args), args.step as number, args.text as string), "Changed. "),
  },
  restore: {
    takes: ["name"],
    required: 1,
    run: async (routines, args) => shown(await routines.restore(nameOf(args)), "Back to the version before. "),
  },
};

const PARAMS: Param[] = [
  {
    name: "do",
    type: "string",
    positional: true,
    required: true,
    enum: Object.keys(DEEDS),
    description:
      "history: the actions of this session with their numbers. save: make a routine of them. list, show: the routines. run: repeat one. mend: let a step go to the element of an action that you did by hand. comment: say how a step is to be done; every run then leaves that step to you. restore: go back one version.",
  },
  { name: "name", type: "string", positional: true, description: "The routine: small letters, digits and hyphens." },
  { name: "steps", type: "numbers", description: "save: the numbers of the actions, in order. Without it, all that worked." },
  {
    name: "parameters",
    type: "texts",
    description: "save: names for the texts that change from run to run, with the text used now, such as who=Ada. run: what they are this time.",
  },
  { name: "page", type: "string", description: "run: the page to begin in. Default: the current page." },
  { name: "from", type: "number", description: "run: the step to go on from after a stop." },
  {
    name: "irreversible",
    type: "numbers",
    description:
      "run: steps that may not be possible to undo and that the user wants done in this run. save: actions to ask about at every run, besides those that pure-browser finds itself.",
  },
  { name: "step", type: "number", description: "mend, comment: the step of the routine." },
  { name: "action", type: "number", description: "mend: the number of the action in this session." },
  { name: "text", type: "string", description: "comment: the text, such as `take the newest one`. An empty one takes the comment away." },
];

/** The command as the registry has it. */
export const ROUTINE: Command = {
  name: "routine",
  summary:
    "Save what was done in this session as a routine, and repeat it with one call instead of step by step. Elements are found again by what they are; a run stops at the first step that is not there or does not work, and at a step with a comment, which you do as it says. See `list` before doing a task by hand: the user may have taught it.",
  params: PARAMS,
  waits: (args) => (args.do === "run" ? "session" : "none"),
  acts: true,
  run: async (session, args, signal, limits) => {
    const verb = String(args.do);
    const { takes, required, run } = DEEDS[verb] as Deed;
    const missing = takes.slice(0, required).find((name) => args[name] === undefined);
    if (missing) throw notRoutine(`\`${verb}\` needs \`${missing}\`.`);
    const extra = Object.keys(args).find((name) => name !== "do" && !takes.includes(name));
    if (extra) throw notRoutine(`\`${verb}\` does not take \`${extra}\`.`);
    return run(session.routines, args, session, limits ?? { allow: [] }, signal);
  },
};
