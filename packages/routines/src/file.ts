// Routines on disk, one file each. They are read like anything else from outside: a file that is not a routine is an
// error, not a guess.
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PureBrowserError } from "@pure-browser/driver";
import { VERBS } from "./record.js";
import { type Routine, notRoutine } from "./routine.js";

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PREFIX = "routine-";
/** A lock is held for one read and one write. One this old was left by a process that was killed. */
const LOCK_MS = 10_000;

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const isList = (value: unknown, each: (item: unknown) => boolean): boolean => Array.isArray(value) && value.every(each);
const isFlag = (value: unknown) => value === undefined || value === true;
const maybe = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);

const isPiece = (value: unknown) =>
  isFields(value) && (value.kind === "text" ? isText(value.text) : value.kind === "parameter" && isText(value.parameter));
const isSlot = (value: unknown) => isPiece(value) || (isFields(value) && value.kind === "joined" && isList(value.pieces, isPiece));

const isTarget = (value: unknown) =>
  isFields(value) &&
  isText(value.role) &&
  isSlot(value.name) &&
  maybe(value.id, isText) &&
  isList(value.path, isSlot) &&
  isText(value.origin) &&
  maybe(value.beside, (beside) => isFields(beside) && isText(beside.where) && isSlot(beside.text)) &&
  isFlag(value.anyName);

const isDialog = (value: unknown) => isFields(value) && isText(value.type) && isSlot(value.message) && maybe(value.answer, isSlot);
const isHow = (value: unknown) => isFields(value) && isFlag(value.double) && isFlag(value.right) && maybe(value.modifiers, isText);

/** Verbs that do nothing without an element, and verbs that do nothing without a value. */
const AIMED = ["click", "fill", "select", "check", "uncheck", "hover", "upload"];
const VALUED = ["open", "fill", "type", "press", "select", "upload", "scroll", "dialog"];

const isStep = (value: unknown) =>
  isFields(value) &&
  maybe(value.comment, isSlot) &&
  (value.kind === "user"
    ? isText(value.why)
    : value.kind === "act" &&
      VERBS.some((verb) => verb === value.do) &&
      isCount(value.page) &&
      isText(value.origin) &&
      (value.do !== "open" || /^https?:\/\/[^/]+$/.test(value.origin)) &&
      (AIMED.includes(String(value.do)) ? isTarget(value.target) : maybe(value.target, isTarget)) &&
      (VALUED.includes(String(value.do)) ? isSlot(value.value) : value.value === undefined) &&
      (value.do === "dialog" ? isDialog(value.dialog) : value.dialog === undefined) &&
      maybe(value.how, isHow) &&
      isFlag(value.sends) &&
      isFlag(value.loads) &&
      isFlag(value.irreversible) &&
      isFlag(value.onlyIfNeeded) &&
      isFlag(value.noLookAfter));

const isVersion = (value: unknown): boolean =>
  isFields(value) &&
  isCount(value.number) &&
  isList(value.changes, (change) => isFields(change) && isText(change.key) && isText(change.text)) &&
  isFields(value.plan) &&
  isList(value.plan.parameters, isText) &&
  isList(value.plan.steps, isStep);

const isRun = (value: unknown) =>
  isFields(value) &&
  isText(value.at) &&
  isCount(value.version) &&
  typeof value.done === "boolean" &&
  isCount(value.looks) &&
  isCount(value.ms) &&
  isList(value.steps, (step) => isFields(step) && isCount(step.step));

const isRoutine = (value: unknown): value is Routine =>
  isFields(value) &&
  value.format === 1 &&
  isText(value.name) &&
  isVersion(value.current) &&
  maybe(value.trial, isVersion) &&
  isList(value.before, isVersion) &&
  isList(value.refuted, isText) &&
  isList(value.runs, isRun);

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** The routines in one folder. */
export class RoutineFiles {
  constructor(readonly folder: string) {}

  /** Names of the routines, in order. */
  async names(): Promise<string[]> {
    const files = await readdir(this.folder).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    return files
      .filter((file) => file.startsWith(PREFIX) && file.endsWith(".json"))
      .map((file) => file.slice(PREFIX.length, -".json".length))
      .filter((name) => NAME.test(name))
      .sort();
  }

  /** Undefined when there is no routine of this name. Throws INVALID_INPUT when the name or the file is not one of a routine. */
  async read(name: string): Promise<Routine | undefined> {
    const file = this.path(name);
    const text = await readFile(file, "utf8").catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (text === undefined) return undefined;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
    if (!isRoutine(data)) throw new PureBrowserError("INVALID_INPUT", `${file} cannot be understood as a routine.`);
    return data;
  }

  /**
   * Does `work` while nobody else changes the routine of this name, in this process or another. Whoever writes what it
   * has read does both inside, else it could undo what was written in between.
   */
  async alone<T>(name: string, work: () => Promise<T>): Promise<T> {
    const lock = `${this.path(name)}.lock`;
    await mkdir(this.folder, { recursive: true });
    const deadline = Date.now() + 2 * LOCK_MS;
    for (;;) {
      try {
        await writeFile(lock, "", { flag: "wx", mode: 0o600 });
        break;
      } catch (error) {
        // Windows says EPERM while the last holder's file is on its way out.
        if (!["EEXIST", "EPERM"].includes(String((error as NodeJS.ErrnoException).code)) || Date.now() > deadline) throw error;
        const held = await stat(lock).catch(() => undefined);
        if (held && Date.now() - held.mtimeMs > LOCK_MS) await rm(lock, { force: true });
        else await delay(10);
      }
    }
    try {
      return await work();
    } finally {
      await rm(lock, { force: true });
    }
  }

  /** Writes a routine in the place of the one of its name. Called inside `alone`. */
  async write(routine: Routine): Promise<void> {
    const file = this.path(routine.name);
    const temporary = `${file}.${process.pid}.new`;
    await mkdir(this.folder, { recursive: true });
    await writeFile(temporary, `${JSON.stringify(routine, null, 1)}\n`, { mode: 0o600 });
    await rename(temporary, file);
  }

  private path(name: string): string {
    if (!NAME.test(name)) throw notRoutine("A routine's name has 1 to 40 small letters, digits and hyphens, such as `add-person`.");
    return join(this.folder, `${PREFIX}${name}.json`);
  }
}
