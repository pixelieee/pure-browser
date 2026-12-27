// Repeats a plan: finds each element again, does the step like any other command, and stops at the first one that is not
// there or did not work. A plan is no permission: addresses and files are checked against the limits of this caller, and
// steps that may be impossible to undo need the user's word, all of it before the first step.
import { setTimeout as delay } from "node:timers/promises";
import type { RequestEffect } from "@pure-browser/protocol";
import {
  type Browser,
  type Page,
  type PageReading,
  type PureBrowserError,
  elements,
  isWrite,
  toErrorInfo,
  toRequestEffect,
} from "@pure-browser/driver";
import { perform } from "./perform.js";
import { type ActionRecord, type Asked, type Records, caused, originOf, recorded } from "./record.js";
import { risk } from "./risk.js";
import type { ActStep, Plan, StepRun, Target } from "./routine.js";
import { type Values, fillSlot } from "./slot.js";

/** What a caller says about one run. */
export interface ReplayOptions {
  values: Values;
  /** The page to begin in. Default: the current one. */
  page?: string;
  /** The step to begin with, from 1. */
  from: number;
  /** Numbers of steps that cannot be undone and that the user wants done in this run. */
  irreversible: readonly number[];
}

/** What the caller of a run may open and read. Each gives the address or the path to use, or throws NOT_ALLOWED. */
export interface Admit {
  url(address: string): string;
  file(path: string): Promise<string>;
}

/** What a run needs besides its plan. */
export interface ReplayContext {
  browser: Browser;
  records: Records;
  admit: Admit;
  signal?: AbortSignal;
  /** How long a step waits for its element to appear, in ms. Default 10 s. */
  patience?: number;
}

/** Why a run ended before its last step. */
export type Why = "irreversible" | "user" | "page" | "dialog" | "not_found" | "failed" | "cancelled";

/** Where and why a run ended before its last step. */
export interface Stop {
  why: Why;
  /** From 1. */
  step: number;
  note: string;
  /** The steps that need the user's word, when it is that. */
  steps?: number[];
}

/** One step of a run. */
export interface Done {
  /** From 1. */
  step: number;
  /** Absent when the step was not needed. */
  record?: ActionRecord;
  /** What it sent that can change something. */
  writes: RequestEffect[];
  /** Pages that it opened. */
  opened: string[];
}

/** How a run went. */
export interface Replay {
  done: Done[];
  stop?: Stop;
  learned: StepRun[];
  /** Requests that can change something and came after the report of their step, which had not waited for them. */
  late: RequestEffect[];
  /** How often the page was read. */
  looks: number;
  ms: number;
  /** The page that the run was on at its end. */
  page?: Page;
}

/** Failures that can pass while a page is still loading or moving. Nothing was sent when they are `not_applied`. */
const PASSING = new Set(["STALE_REF", "REF_NOT_FOUND", "TARGET_BLOCKED", "TARGET_NOT_INTERACTABLE", "OPTION_NOT_FOUND"]);
const POLL_MS = 150;

class Stopped extends Error {
  constructor(readonly stop: Stop) {
    super(stop.note);
  }
}

/** Runs the plan once. Every end is a result; what the caller may not do at all is thrown before the first step. */
export async function replay(context: ReplayContext, plan: Plan, options: ReplayOptions): Promise<Replay> {
  const start = Date.now();
  const result: Replay = { done: [], learned: [], late: [], looks: 0, ms: 0 };
  const player = new Player(context, plan, options, result);
  await player.admit();
  try {
    await player.play();
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    result.stop = error.stop;
  }
  result.late = player.late();
  result.ms = Date.now() - start;
  return result;
}

/** What can be used on a page, as a text to compare. */
const usable = (reading: PageReading): string =>
  JSON.stringify(
    reading.elements.map(({ sessionId, backendNodeId, role, name, path, disabled }) => [sessionId, backendNodeId, role, name, path, disabled]),
  );

/** An element with the reading that it was found in. */
interface At {
  reading: PageReading;
  element: elements.PageElement;
  sameId: boolean;
}

class Player {
  /** The open pages that stand for those of the plan. */
  private readonly bound = new Map<number, Page>();
  /** Where the requests of each page begin that belong to this run. */
  private readonly marks = new Map<Page, number>();
  /** A reading that still holds, because the step after it is known to change nothing else. */
  private kept: { page: Page; reading: PageReading } | undefined;
  /** A step that is quiet if the next reading of its page shows the same. */
  private doubt: { page: Page; before: string; run: StepRun } | undefined;
  private readonly atStart: readonly Page[];
  /** Addresses and files as the limits let them through, by the step's number. */
  private readonly admitted = new Map<number, string>();
  private readonly patience: number;

  constructor(
    private readonly context: ReplayContext,
    private readonly plan: Plan,
    private readonly options: ReplayOptions,
    private readonly result: Replay,
  ) {
    this.atStart = options.from > 1 ? [] : context.browser.list();
    this.patience = context.patience ?? 10_000;
  }

  /** The steps that this run will do, with their numbers. */
  private steps() {
    return this.plan.steps.map((step, index) => ({ step, number: index + 1 })).filter(({ number }) => number >= this.options.from);
  }

  /** Throws NOT_ALLOWED when a step needs an address or a file that this caller may not use. */
  async admit(): Promise<void> {
    const { admit } = this.context;
    const { values } = this.options;
    for (const { step, number } of this.steps()) {
      if (step.kind !== "act" || !step.value) continue;
      if (step.do === "open") this.admitted.set(number, admit.url(step.origin + fillSlot(step.value, values, true)));
      if (step.do === "upload") this.admitted.set(number, await admit.file(fillSlot(step.value, values)));
    }
  }

  async play(): Promise<void> {
    const unasked = this.steps().filter(({ step, number }) => step.kind === "act" && this.risky(step) && !this.options.irreversible.includes(number));
    if (unasked[0])
      throw new Stopped({
        why: "irreversible",
        step: unasked[0].number,
        steps: unasked.map(({ number }) => number),
        note: "It may not be possible to undo this. Nothing was done in this run.",
      });
    for (const { step, number } of this.steps()) {
      if (step.kind === "user") throw new Stopped({ why: "user", step: number, note: "Only the user can do this step." });
      await this.act(number, step);
    }
  }

  /** What the pages sent without any step reporting it. */
  late(): RequestEffect[] {
    const told = new Set(this.result.done.flatMap(({ writes }) => writes.map((write) => write.requestId)));
    const sent = [...this.marks].flatMap(([page, mark]) => page.network.since(mark).filter(isWrite).map(toRequestEffect));
    return sent.filter((write) => !write.beacon && !told.has(write.requestId));
  }

  /** The mark in the file can only ask more: what the names say is judged again. */
  private risky(step: ActStep): boolean {
    return step.irreversible === true || risk(this.judged(step)) !== undefined;
  }

  private judged({ do: verb, target, value, dialog, sends }: ActStep) {
    const { values } = this.options;
    return {
      do: verb,
      ...(value ? { value: fillSlot(value, values) } : {}),
      ...(target ? { element: { role: target.role, name: fillSlot(target.name, values), ...(target.id ? { id: target.id } : {}) } } : {}),
      ...(dialog ? { dialog: { type: dialog.type, message: fillSlot(dialog.message, values) } } : {}),
      ...(sends ? { sends } : {}),
    };
  }

  /** Does one step as soon as that is possible. */
  private async act(number: number, step: ActStep): Promise<void> {
    const { signal } = this.context;
    for (const deadline = Date.now() + this.patience; ; await delay(POLL_MS)) {
      if (signal?.aborted) throw new Stopped({ why: "cancelled", step: number, note: "The call was cancelled." });
      const page = await this.bind(number, step);
      const missing = typeof page === "string" ? page : await this.once(page, number, step);
      if (missing === undefined) return;
      const [why, note] = typeof missing === "string" ? (["page", missing] as const) : missing;
      if (why === "dialog" || Date.now() >= deadline) throw new Stopped({ why, step: number, note });
    }
  }

  /** Tries one step. Gives why it is not possible yet, or undefined when it is done. */
  private async once(page: Page, number: number, step: ActStep): Promise<[Why, string] | undefined> {
    const { signal } = this.context;
    this.result.page = page;
    try {
      return await page.exclusive(async () => {
        const wrong = this.wrongPlace(page, step);
        if (wrong) return wrong;
        const { target } = step;
        const next = step.do === "scroll" ? this.plan.steps[number] : undefined;
        const follower = next?.kind === "act" && next.page === step.page && next.target ? next.target : undefined;
        if (!target && !follower) return this.perform(page, number, step);
        const reading = await page.untilDialog(this.read(page));
        if (!reading) return this.wrongPlace(page, step) ?? ["page", "The page closed."];
        const early = follower !== undefined && (await this.find(page, reading, follower)).kind === "one";
        if (early && step.onlyIfNeeded) {
          this.kept = { page, reading };
          this.result.done.push({ step: number, writes: [], opened: [] });
          return undefined;
        }
        if (!target) return this.perform(page, number, step, undefined, early);
        const found = await this.find(page, reading, target);
        const what = target.anyName
          ? `${target.role} with ${target.id}`
          : `${target.role} ${JSON.stringify(fillSlot(target.name, this.options.values))}`;
        if (found.kind === "none") return ["not_found", `There is no ${what} on the page${target.beside ? " beside what was there" : ""}.`];
        if (found.kind === "several") return ["not_found", `${found.count} elements are ${what}, and nothing tells them apart.`];
        if (found.element.disabled) return ["not_found", `The ${what} is disabled.`];
        // By its id it may be called anything by now.
        if (target.anyName && !this.options.irreversible.includes(number) && risk({ do: step.do, element: found.element }))
          throw new Stopped({
            why: "irreversible",
            step: number,
            steps: [number],
            note: `It is called ${JSON.stringify(found.element.name)} now, and may not be possible to undo.`,
          });
        return this.perform(page, number, step, { reading, ...found }, early);
      }, signal);
    } catch (error) {
      if (error instanceof Stopped) throw error;
      const { code, message, outcome } = toErrorInfo(error);
      if (code === "CANCELLED") throw new Stopped({ why: "cancelled", step: number, note: message });
      if (outcome === "not_applied" && PASSING.has(code)) return ["not_found", message];
      throw new Stopped({
        why: "failed",
        step: number,
        note: outcome === "not_applied" ? message : `${message} It is not known whether the step was done.`,
      });
    }
  }

  /** Why the page is not where the step belongs, or undefined. */
  private wrongPlace(page: Page, step: ActStep): [Why, string] | undefined {
    if (page.dialog) {
      const { type, message } = page.dialog;
      const wanted = step.dialog;
      if (wanted && wanted.type === type && fillSlot(wanted.message, this.options.values) === message) return undefined;
      return ["dialog", `The page shows a ${type} that this step does not expect: ${JSON.stringify(message)}. It was not answered.`];
    }
    if (step.dialog) return ["not_found", `The page does not show the ${step.dialog.type} that this step answers.`];
    const origin = originOf(page.url);
    if (step.do === "open" || origin === step.origin) return undefined;
    return ["page", `The page is at ${JSON.stringify(origin)}, but this step belongs to ${JSON.stringify(step.origin)}.`];
  }

  private async read(page: Page): Promise<PageReading> {
    const { kept, doubt } = this;
    this.kept = undefined;
    this.doubt = undefined;
    if (kept?.page === page) return kept.reading;
    this.result.looks++;
    const reading = await elements.read(page);
    if (doubt?.page === page) doubt.run.quiet = usable(reading) === doubt.before;
    return reading;
  }

  private find(page: Page, reading: PageReading, target: Target): Promise<elements.Found> {
    const { values } = this.options;
    const { role, name, path, origin, id, beside, anyName } = target;
    return elements.find(page, reading, {
      role,
      name: fillSlot(name, values),
      path: path.map((part) => fillSlot(part, values)),
      origin,
      ...(id === undefined ? {} : { id }),
      ...(beside ? { beside: { where: beside.where, text: fillSlot(beside.text, values) } } : {}),
      ...(anyName ? { anyName } : {}),
    });
  }

  private async perform(page: Page, number: number, step: ActStep, at?: At, early = false): Promise<undefined> {
    const { values } = this.options;
    const value = this.admitted.get(number) ?? (step.value && fillSlot(step.value, values));
    const { dialog, how } = step;
    const asked: Asked = {
      do: step.do,
      ...(value === undefined ? {} : { value }),
      ...(how ? { how } : {}),
      ...(dialog
        ? {
            dialog: {
              type: dialog.type,
              message: fillSlot(dialog.message, values),
              ...(dialog.answer ? { answer: fillSlot(dialog.answer, values) } : {}),
            },
          }
        : {}),
    };
    const target = at && page.refs.refFor(at.element.sessionId, at.element.backendNodeId);
    const describe = async () => at && elements.describe(page, at.element, at.reading);
    const { url, epoch } = page;
    const mark = page.network.mark();
    const { report, record } = await recorded(this.context.records, page, asked, describe, () =>
      perform(page, asked, target, step.noLookAfter ? { settleMs: 0 } : {}),
    );
    const seen = () => {
      const writes = page.network.since(mark).filter(isWrite).map(toRequestEffect);
      return { writes: writes.filter((write) => !write.beacon), ...caused({ ...report.effects, writes }, url), loaded: page.epoch !== epoch };
    };
    // What it caused when it was saved may take longer than the page is quiet.
    for (const end = Date.now() + this.patience; ; await delay(POLL_MS)) {
      const { writes, sends, loaded } = seen();
      if (((sends || !step.sends) && (loaded || !step.loads)) || page.dialog || page.closed || Date.now() >= end || this.context.signal?.aborted)
        break;
      if (step.sends && writes.length && writes.every((write) => write.state !== "pending")) break;
    }
    const { writes, sends, loaded } = seen();
    this.result.done.push({ step: number, record, writes, opened: report.effects.opened.map((opened) => opened.pageId) });
    const status = report.effects.navigation?.status ?? 0;
    const failed = (note: string) => new Stopped({ why: "failed", step: number, note });
    if (report.warning) throw failed(report.warning);
    if (status >= 400) throw failed(`The page that it led to answered with HTTP ${status}.`);
    if (step.sends && !sends)
      throw failed(writes.length ? "Its site did not accept what it sent." : "It sent nothing this time, but it did when it was saved.");
    if (step.loads && !loaded) throw failed("It did not lead to a new page this time, but it did when it was saved.");
    this.note(
      page,
      number,
      step,
      at,
      early,
      !loaded && !writes.length && !report.effects.navigation && !report.effects.opened.length && !report.effects.reads,
    );
    return undefined;
  }

  /** Keeps what a step that worked can teach. */
  private note(page: Page, number: number, step: ActStep, at: At | undefined, early: boolean, silent: boolean): void {
    const run: StepRun = { step: number, sameId: at?.sameId ?? true, quiet: false, early };
    this.result.learned.push(run);
    this.kept = undefined;
    if (!at || !silent || page.dialog) return;
    if (step.noLookAfter) this.kept = { page, reading: at.reading };
    else this.doubt = { page, before: usable(at.reading), run };
  }

  /** The open page that stands for one of the plan, or why there is none. */
  private async bind(number: number, step: ActStep): Promise<Page | string> {
    const { browser } = this.context;
    const known = this.bound.get(step.page);
    if (known) {
      if (known.closed) throw new Stopped({ why: "page", step: number, note: `The page ${known.id} is closed.` });
      return known;
    }
    const keep = (page: Page): Page => {
      this.bound.set(step.page, page);
      this.marks.set(page, page.network.mark());
      return page;
    };
    if (this.bound.size === 0) {
      if (this.options.page === undefined && browser.current === undefined && step.do === "open") return keep(await browser.newPage());
      try {
        return keep(browser.page(this.options.page));
      } catch (error) {
        throw new Stopped({ why: "page", step: number, note: (error as PureBrowserError).message });
      }
    }
    // Another page of the routine is one that this run opened, at the right origin.
    const free = browser.list().filter((page) => ![...this.bound.values(), ...this.atStart].includes(page));
    const fitting = free.filter((page) => originOf(page.url) === step.origin);
    if (fitting.length === 1) return keep(fitting[0] as Page);
    return fitting.length ? "Several pages opened that this step could belong to." : `No page of ${JSON.stringify(step.origin)} opened.`;
  }
}
