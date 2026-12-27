// What can be done with routines: make one from what was done, and repeat it. Joins the records, the files and the run.
import type { RoutineFiles } from "./file.js";
import type { ActionRecord, Records } from "./record.js";
import { type Replay, type ReplayContext, type ReplayOptions, replay } from "./replay.js";
import { type Plan, type Routine, type Version, notRoutine, toPlan } from "./routine.js";
import type { Values } from "./slot.js";

/** What came of a run. */
export interface RunReport {
  routine: Routine;
  version: Version;
  replay: Replay;
}

const KEPT_VERSIONS = 5;

/** The routines of one user, and the actions of one session that they can be made of. */
export class Routines {
  constructor(
    readonly files: RoutineFiles,
    readonly records: Records,
  ) {}

  /** Every routine, by name. */
  async all(): Promise<Routine[]> {
    return Promise.all((await this.files.names()).map((name) => this.get(name)));
  }

  /** The routine of this name. Throws INVALID_INPUT when there is none. */
  async get(name: string): Promise<Routine> {
    const routine = await this.files.read(name);
    if (!routine)
      throw notRoutine(`There is no routine called ${JSON.stringify(name)}. There are: ${(await this.files.names()).join(", ") || "none"}.`);
    return routine;
  }

  /** Saves actions of this session, all that worked when no numbers are given. `irreversible` has numbers of actions too. */
  save(name: string, numbers: readonly number[] | undefined, parameters: Values, irreversible: readonly number[]): Promise<Routine> {
    const records = numbers ? numbers.map((number) => this.record(number)) : this.records.all().filter((record) => record.result === "ok");
    for (const number of irreversible) this.record(number);
    return this.keep(name, toPlan(records, parameters, { irreversible }), "saved anew from a session");
  }

  /** Writes a plan under a name. One that exists gets it as its next version, so that nothing is lost. */
  async keep(name: string, plan: Plan, text: string): Promise<Routine> {
    const old = await this.files.read(name);
    const routine: Routine = old
      ? {
          ...old,
          current: { number: old.current.number + 1, changes: [{ key: "saved", text }], plan },
          before: [...old.before, old.current].slice(-KEPT_VERSIONS),
        }
      : { format: 1, name, current: { number: 1, changes: [], plan }, before: [] };
    await this.files.write(routine);
    return routine;
  }

  /** Repeats a routine. Throws INVALID_INPUT when its parameters are not given, NOT_ALLOWED when the caller may not do a step. */
  async run(name: string, options: ReplayOptions, context: Omit<ReplayContext, "records">): Promise<RunReport> {
    const routine = await this.get(name);
    const version = routine.current;
    const { parameters, steps } = version.plan;
    const missing = parameters.filter((parameter) => options.values[parameter] === undefined);
    if (missing.length) throw notRoutine(`Say in \`parameters\` what this is now: ${missing.join(", ")}.`);
    const unknown = Object.keys(options.values).find((parameter) => !parameters.includes(parameter));
    if (unknown !== undefined) throw notRoutine(`It has no parameter ${JSON.stringify(unknown)}. It has: ${parameters.join(", ") || "none"}.`);
    if (options.from < 1 || options.from > steps.length) throw notRoutine(`It has the steps 1 to ${steps.length}.`);
    return { routine, version, replay: await replay({ ...context, records: this.records }, version.plan, options) };
  }

  private record(number: number): ActionRecord {
    const record = this.records.all().find((candidate) => candidate.number === number);
    if (!record) throw notRoutine(`There is no action ${number} in this session. See \`history\`.`);
    return record;
  }
}
