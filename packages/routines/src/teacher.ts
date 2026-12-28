// Watches the user do a task once on one website, and writes each step down as a record like those of an agent's own
// actions. What the user types is kept in memory until the lesson ends, to find it again in the names of elements; the
// record has only the parameter, which is called like the field.
import { type Browser, type Heard, type Page, PureBrowserError, actions, isWrite, outline, toRequestEffect, watch } from "@pure-browser/driver";
import { type ActionRecord, Records, type Verb, caused, isSecret, originOf, secretAnswer } from "./record.js";
import { type Plan, notRoutine, toPlan, toStep } from "./routine.js";
import { SECRET_COMMENT, secretText } from "./secrets.js";
import { slotText, toSlot } from "./slot.js";
import { stepText } from "./words.js";

/** One line for the user: a step with its number, or something about the lesson. */
export interface Shown {
  kind: "step" | "note";
  text: string;
}

interface Kept {
  record: ActionRecord;
  page: Page;
  /** Where the requests of the page begin that came after it. */
  mark: number;
}

const ACTIONS: Partial<Record<Heard["kind"], Verb>> = { text: "fill" };
/** Kinds whose value differs from run to run: it becomes a parameter. */
const GIVEN = new Set<Heard["kind"]>(["text", "upload"]);
/** How long at the end to wait for what the last step sent. */
const LAST_MS = 3000;
const OUTLINE_MS = 1000;

/** A lesson on one website, in a tab of its own. */
export class Teacher {
  private readonly records = new Records(Number.POSITIVE_INFINITY);
  private readonly kept: Kept[] = [];
  private readonly parameters: Record<string, string> = {};
  private readonly watched = new Map<Page, () => void>();
  /** Pages that were open before, which are none of the lesson's business. */
  private readonly others: ReadonlySet<Page>;
  private shown: Shown[] = [];
  private outlined = 0;

  private constructor(
    private readonly browser: Browser,
    /** The only origin that is recorded. */
    readonly origin: string,
  ) {
    this.others = new Set(browser.list());
  }

  /** Opens the address in a new tab, in front, and begins to watch it. */
  static async start(browser: Browser, url: string): Promise<Teacher> {
    const teacher = new Teacher(browser, originOf(url));
    const page = await browser.newPage();
    await page.send(page.sessionId, "Page.bringToFront").catch(() => undefined);
    await actions.navigate(page, url);
    teacher.keep(page, page.network.mark(), { do: "open", value: url, origin: teacher.origin });
    await teacher.watch(page);
    const now = originOf(page.url);
    if (now !== teacher.origin) teacher.note(`The address leads to ${now}. What you do there is not recorded.`);
    return teacher;
  }

  /** What came since the last call. */
  async poll(): Promise<Shown[]> {
    for (const page of this.browser.list()) {
      if (this.watched.has(page) || this.others.has(page)) continue;
      await this.watch(page);
      this.note("Another tab is open: go on.");
    }
    for (const [page, stop] of this.watched) {
      if (!page.closed) continue;
      stop();
      this.watched.delete(page);
      this.note(this.watched.size ? "A tab was closed." : "The tab is closed, so nothing more can be shown.");
    }
    if (Date.now() - this.outlined > OUTLINE_MS) {
      this.outlined = Date.now();
      // The sign must not hold the lesson up: a page with an open dialog does not answer.
      for (const page of this.watched.keys()) if (!page.dialog) outline(page).catch(() => undefined);
    }
    const { shown } = this;
    this.shown = [];
    return shown;
  }

  /** How many steps were seen; the last one has this number. */
  get count(): number {
    return this.kept.length;
  }

  /**
   * Puts a comment on a step, by its number, in the place of the one that it has; an empty text takes it away. Throws
   * INVALID_INPUT when there is no such step or the text looks like a secret.
   */
  comment(step: number, text: string): void {
    const record = this.kept[step - 1]?.record;
    if (!record) throw notRoutine(`There is no step ${step}.`);
    const comment = text.trim();
    if (secretText(comment)) throw notRoutine(SECRET_COMMENT);
    if (comment) record.comment = comment;
    else delete record.comment;
  }

  /** What was shown as a plan. Waits for what the last step sent. Throws when there is nothing that can be repeated. */
  async plan(): Promise<Plan> {
    await Promise.all([...this.watched.keys()].map((page) => page.settle(LAST_MS)));
    for (const stop of this.watched.values()) stop();
    this.kept.forEach(({ record, page, mark }, index) => {
      const next = this.kept.slice(index + 1).find((other) => other.page === page)?.mark ?? Number.POSITIVE_INFINITY;
      const writes = page.network.since(mark).filter((entry) => entry.seq <= next && isWrite(entry));
      const { sends, deletes } = caused({ writes: writes.map(toRequestEffect), opened: [], reads: 0 }, record.origin);
      Object.assign(record, sends && { sends }, deletes && { deletes });
    });
    return toPlan(this.records.all(), this.parameters);
  }

  private async watch(page: Page): Promise<void> {
    this.watched.set(page, () => undefined);
    const stop = await watch(this.browser, page, {
      origin: this.origin,
      mayRead: (element) => !isSecret(element),
      hear: (heard) => this.hear(page, heard),
    }).catch((error: unknown) => {
      if (page.closed) return () => undefined;
      throw error;
    });
    this.watched.set(page, stop);
  }

  private note(text: string): void {
    this.shown.push({ kind: "note", text });
  }

  /** Turns what the user did into the step that it stands for, if it stands for one. */
  private hear(page: Page, heard: Heard): void {
    const { kind, element, value, dialog, mark } = heard;
    const last = this.kept.findLast((one) => one.page === page)?.record;
    if (kind === "loaded") {
      if (last && last.do !== "open") last.loads = true;
      return;
    }
    if (kind === "lost") return this.note(`Not recorded: ${value} cannot be repeated. Show it in another way.`);
    if (kind === "elsewhere") return void this.forUser(page, mark, `do what is needed at ${value}`);
    if (kind === "open") {
      const origin = originOf(value ?? "");
      if (origin === this.origin) this.keep(page, mark, { do: "open", ...(value === undefined ? {} : { value }), origin });
      return;
    }
    const verb = ACTIONS[kind] ?? (kind as Verb);
    if (!element && verb !== "press" && verb !== "dialog")
      return this.note("Not recorded: that has no role and no name, so it could not be found again.");
    const { origin } = this;
    if (dialog) {
      const { answer, ...asked } = dialog;
      const given = answer !== undefined && !secretAnswer(dialog);
      // The same text again needs no second name.
      if (given && answer !== "" && !Object.values(this.parameters).includes(answer)) this.parameters[this.parameterFor("answer")] = answer;
      return void this.keep(page, mark, { do: verb, value, dialog: given ? dialog : asked, origin });
    }
    if (!GIVEN.has(kind) || isSecret(element))
      return void this.keep(page, mark, {
        do: verb,
        ...(value === undefined ? {} : { value }),
        ...(element ? { element } : {}),
        origin,
      });

    // The same field again, letter by letter or after a look at something: still one step.
    const same = last?.parameter !== undefined && last.do === verb && JSON.stringify(last.element) === JSON.stringify(element);
    const parameter = same ? (last.parameter as string) : this.parameterFor(element?.name ?? "");
    this.parameters[parameter] = value ?? "";
    if (!same) this.keep(page, mark, { do: verb, parameter, ...(element ? { element } : {}), origin });
  }

  /** A parameter called like the field: `Full name` becomes `full-name`. */
  private parameterFor(field: string): string {
    const plain =
      field
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .slice(0, 30)
        .replace(/^-|-$/g, "") || "text";
    let name = plain;
    for (let number = 2; this.parameters[name] !== undefined; number++) name = `${plain}-${number}`;
    return name;
  }

  private forUser(page: Page, mark: number, user: string): boolean {
    return this.keep(page, mark, { do: "click", user, origin: this.origin });
  }

  /** Writes a step down and shows it. One that could not be repeated becomes a step for the user, and says why. Gives whether there is a new step. */
  private keep(page: Page, mark: number, what: Omit<ActionRecord, "number" | "page" | "result">): boolean {
    const number = this.kept.length + 1;
    const record = { ...what, page: page.id, result: "ok" as const };
    let step: ReturnType<typeof toStep>;
    try {
      step = toStep({ ...record, number }, 0, this.parameters, false);
    } catch (error) {
      if (!(error instanceof PureBrowserError)) throw error;
      if (what.parameter !== undefined) delete this.parameters[what.parameter];
      if (this.forUser(page, mark, this.inWords(what)))
        this.note(error.message.replace(/ Use a ref from a snapshot\.| Name (that text|it) in `parameters`.*$/, ""));
      return false;
    }
    // One step for the user, not one for each letter of a password.
    const last = this.kept.at(-1)?.record;
    if (step.kind === "user" && last && this.isUser(last, step.why)) return false;
    this.kept.push({ record: this.records.add(record), page, mark });
    this.shown.push({ kind: "step", text: `${number}. ${stepText(step)}` });
    return true;
  }

  /** What the user did, for a step that they have to do in every run: without a text that they typed, or one that may be secret. */
  private inWords({ do: verb, element }: Pick<ActionRecord, "do" | "element">): string {
    if (!element) return verb === "open" ? "go on to the next page" : verb;
    return `${verb} on ${element.role} ${secretText(element.name) ? "" : slotText(toSlot(element.name, this.parameters))}`.trim();
  }

  private isUser(record: ActionRecord, why: string): boolean {
    const step = toStep(record, 0, this.parameters, false);
    return step.kind === "user" && step.why === why;
  }
}
