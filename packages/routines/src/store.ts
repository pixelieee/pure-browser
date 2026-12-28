// What can be done with routines: make one from what was done, and repeat it, mend a step, go
// back a version. Joins the records, the files, the run and what is learned from it.
import { isDeepStrictEqual } from "node:util";
import type { RoutineFiles } from "./file.js";
import { type Learned, comment, learn, mend, overwrite, restore, versionToRun } from "./improve.js";
import type { ActionRecord, Records } from "./record.js";
import { replay } from "./replay.js";
import { type Plan, type Routine, type Run, type Version, needed, notRoutine, toPlan } from "./routine.js";
import type { Replay, ReplayContext, ReplayOptions } from "./run.js";
import { SECRET_COMMENT, secretText } from "./secrets.js";
import { type Values, toSlot } from "./slot.js";

/** What came of a run. */
export interface RunReport {
  routine: Routine;
  version: Version;
  replay: Replay;
  learned: Learned;
  /** Why nothing could be learned from the run, when that was meant to be. */
  unlearned?: string;
}

/** Whether a run says something about the routine, and not only about what the user wants or where the page was. */
const tells = ({ stop }: Replay): boolean => !stop || stop.why === "not_found" || stop.why === "failed";

/** A run that stopped at a step that is somebody else's, and that the next one can go on with. */
interface Halted {
  version: Version;
  /** The step after it. */
  next: number;
  /** What the run has shown so far. */
  so: Pick<Replay, "learned" | "looks" | "ms">;
}

/** The routines of one user, and the actions of one session that they can be made of. */
export class Routines {
  /** What the parameters were in the last run of each routine, in memory only. */
  private readonly lastValues = new Map<string, Values>();
  private readonly halted = new Map<string, Halted>();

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
  keep(name: string, plan: Plan, text: string): Promise<Routine> {
    return this.files.alone(name, async () => {
      const old = await this.files.read(name);
      if (old) overwrite(old, plan, text);
      const routine: Routine = old ?? { format: 1, name, current: { number: 1, changes: [], plan }, before: [], refuted: [], runs: [] };
      await this.files.write(routine);
      return routine;
    });
  }

  /** Repeats a routine. Throws INVALID_INPUT when its parameters are not given, NOT_ALLOWED when the caller may not do a step. */
  async run(name: string, options: ReplayOptions, context: Omit<ReplayContext, "records">): Promise<RunReport> {
    const routine = await this.get(name);
    // Only a run from the beginning can show that a change holds. One that goes on after somebody else's step is part of it.
    const halted = this.halted.get(name);
    const before = halted?.next === options.from && isDeepStrictEqual(halted.version, versionToRun(routine)) ? halted.so : undefined;
    const partial = options.from > 1 && !before;
    const version = partial ? routine.current : versionToRun(routine);
    const { parameters, steps } = version.plan;
    const missing = needed(version.plan).filter((parameter) => options.values[parameter] === undefined);
    if (missing.length) throw notRoutine(`Say in \`parameters\` what this is now: ${missing.join(", ")}.`);
    const unknown = Object.keys(options.values).find((parameter) => !parameters.includes(parameter));
    if (unknown !== undefined) throw notRoutine(`It has no parameter ${JSON.stringify(unknown)}. It has: ${parameters.join(", ") || "none"}.`);
    if (options.from < 1 || options.from > steps.length) throw notRoutine(`It has the steps 1 to ${steps.length}.`);
    this.lastValues.set(name, options.values);
    const result = await replay({ ...context, records: this.records }, version.plan, options);
    const report = { routine, version, replay: result, learned: {} };
    // Nothing was done yet, only asked.
    if (partial || result.stop?.why === "irreversible") return report;
    this.halted.delete(name);
    const { stop } = result;
    const so = {
      learned: [...(before?.learned ?? []), ...result.learned],
      looks: (before?.looks ?? 0) + result.looks,
      ms: (before?.ms ?? 0) + result.ms,
    };
    const others = stop?.why === "comment" || stop?.why === "user";
    if (others && stop.step < steps.length) this.halted.set(name, { version, next: stop.step + 1, so });
    // At the last step nothing is left that the run itself does.
    const done = !stop || (others && stop.step === steps.length);
    if (!done && !tells(result)) return report;
    const run: Run = { at: new Date().toISOString(), version: version.number, done, looks: so.looks, ms: so.ms, steps: so.learned };
    // The run has already sent what it sent, so a file that cannot be written must not hide its report.
    return this.learnFrom(name, version, run).then(
      (learned) => ({ ...report, learned }),
      (error: unknown) => ({ ...report, unlearned: error instanceof Error ? error.message : String(error) }),
    );
  }

  /** Takes a run into the routine as it is now. One that was changed during the run can learn nothing from it. */
  private learnFrom(name: string, version: Version, run: Run): Promise<Learned> {
    return this.files.alone(name, async () => {
      const routine = await this.get(name);
      if (!isDeepStrictEqual(versionToRun(routine), version)) throw notRoutine("The routine was changed during the run.");
      const learned = learn(routine, run);
      await this.files.write(routine);
      return learned;
    });
  }

  /** Lets a step go to the element of an action that was done by hand. The next run from the beginning tries it. */
  mend(name: string, step: number, action: number): Promise<Version> {
    return this.files.alone(name, async () => {
      const routine = await this.get(name);
      const version = mend(routine, step, this.record(action), this.lastValues.get(name) ?? {});
      await this.files.write(routine);
      return version;
    });
  }

  /** Puts a comment on a step, in the place of the one that it has; an empty text takes it away. A parameter is written as {name}. */
  comment(name: string, step: number, text: string): Promise<Routine> {
    return this.files.alone(name, async () => {
      const routine = await this.get(name);
      const plain = text.trim();
      if (secretText(plain)) throw notRoutine(SECRET_COMMENT);
      const names = Object.fromEntries(routine.current.plan.parameters.map((parameter) => [parameter, `{${parameter}}`]));
      comment(routine, step, plain ? toSlot(plain, names) : undefined);
      await this.files.write(routine);
      return routine;
    });
  }

  /** Goes back one version. */
  restore(name: string): Promise<Routine> {
    return this.files.alone(name, async () => {
      const routine = await this.get(name);
      restore(routine);
      await this.files.write(routine);
      return routine;
    });
  }

  private record(number: number): ActionRecord {
    const record = this.records.all().find((candidate) => candidate.number === number);
    if (!record) throw notRoutine(`There is no action ${number} in this session. See \`history\`.`);
    return record;
  }
}
