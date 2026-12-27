// The `routine` command: what was done in this session, and routines made of it. Its arguments, and which of them each
// verb takes.
import type { Args, Param } from "../args.js";
import type { Command, Output } from "../commands.js";
import { recordLine, routineList, routineReport } from "./report.js";
import { type Routine, notRoutine } from "./routine.js";
import type { Values } from "./slot.js";
import type { Routines } from "./store.js";

interface Deed {
  /** Its arguments besides `do`; the first ones are required. */
  takes: readonly string[];
  required: number;
  run(routines: Routines, args: Args): Promise<Output>;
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
};

const PARAMS: Param[] = [
  {
    name: "do",
    type: "string",
    positional: true,
    required: true,
    enum: Object.keys(DEEDS),
    description: "history: the actions of this session with their numbers. save: make a routine of them. list, show: the routines.",
  },
  { name: "name", type: "string", positional: true, description: "The routine: small letters, digits and hyphens." },
  { name: "steps", type: "numbers", description: "save: the numbers of the actions, in order. Without it, all that worked." },
  {
    name: "parameters",
    type: "texts",
    description: "save: names for the texts that change from run to run, with the text used now, such as who=Ada.",
  },
  {
    name: "irreversible",
    type: "numbers",
    description: "save: actions that may not be possible to undo, besides those that webhand finds itself.",
  },
];

/** The command as the registry has it. */
export const ROUTINE: Command = {
  name: "routine",
  summary: "Save what was done in this session as a routine: its steps, with names for the texts that change.",
  params: PARAMS,
  waits: () => "none",
  run: async (session, args) => {
    const verb = String(args.do);
    const { takes, required, run } = DEEDS[verb] as Deed;
    const missing = takes.slice(0, required).find((name) => args[name] === undefined);
    if (missing) throw notRoutine(`\`${verb}\` needs \`${missing}\`.`);
    const extra = Object.keys(args).find((name) => name !== "do" && !takes.includes(name));
    if (extra) throw notRoutine(`\`${verb}\` does not take \`${extra}\`.`);
    return run(session.routines, args);
  },
};
