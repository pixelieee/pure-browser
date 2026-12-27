// The action pipeline: prepare, dispatch, settle, report. This is where the outcome contract is decided. A failure
// before dispatch starts is `not_applied` by construction (nothing reached the page). A failure after it is `unknown`
// and carries the effects observed so far. A command that dispatched and returned is `applied`, even when the page
// did not settle in time (`settled: false`).
import type { ActionReport, Effects } from "@pure-browser/protocol";
import { PureBrowserError, describeFailure } from "./errors.js";
import { isWrite, toRequestEffect } from "./network.js";
import type { Page } from "./page.js";
import { TransportError } from "./transport/transport.js";

/** Options common to every action. */
export interface ActOptions {
  /** How long to wait for the page to become quiet after dispatch. Default 3000 ms. */
  settleMs?: number;
  /** Run even when a dialog is open (used by the dialog command itself). */
  allowDialog?: boolean;
}

/** The two halves of an action. `markDispatched` must be called right before the first input that can change state. */
export interface ActionSteps<P> {
  prepare(): Promise<P>;
  dispatch(prepared: P, markDispatched: () => void): Promise<unknown>;
  /**
   * Reads back, once the page has settled, whether it holds what was asked for. `result` replaces what dispatch
   * returned. Not called when a dialog is open or the page closed. A failure here becomes a warning, never an error:
   * the input has gone in.
   */
  verify?(prepared: P, result: unknown): Promise<Verified>;
}

/** What verify() read back. `warning` is a sentence for the caller when the page differs from what was asked. */
export interface Verified {
  result: unknown;
  warning?: string;
}

/** Errors that page scripts raise before they mutate anything; they stay `not_applied` even after dispatch began. */
const PRE_MUTATION = new Set(["TARGET_NOT_INTERACTABLE", "TARGET_BLOCKED", "TARGET_NOT_EDITABLE", "OPTION_NOT_FOUND", "INVALID_INPUT"]);

/** Runs one action on a page and returns its report, or throws a PureBrowserError with the right outcome. */
export async function act<P>(page: Page, steps: ActionSteps<P>, options: ActOptions = {}): Promise<ActionReport> {
  const started = Date.now();
  if (page.closed) throw new PureBrowserError("PAGE_CLOSED", `The page closed: ${page.closed}.`, { outcome: "not_applied", retrySafety: "safe" });
  if (page.dialog && !options.allowDialog) {
    throw new PureBrowserError(
      "DIALOG_OPEN",
      `A ${page.dialog.type} dialog is open: ${JSON.stringify(page.dialog.message)}. Accept or dismiss it first.`,
      {
        detail: { dialog: page.dialog },
      },
    );
  }

  let prepared: P;
  try {
    prepared = await steps.prepare();
  } catch (error) {
    throw asNotApplied(error);
  }

  const networkMark = page.network.mark();
  const openedMark = page.openedMark();
  const before = { url: page.url, epoch: page.epoch };
  const collect = async (): Promise<Effects> => {
    const entries = page.network.since(networkMark);
    const opened = await Promise.all(page.openedSince(openedMark).map((opened) => opened.state()));
    const effects: Effects = {
      opened,
      writes: entries.filter(isWrite).map(toRequestEffect),
      reads: entries.filter((entry) => !isWrite(entry) && (entry.type === "XHR" || entry.type === "Fetch")).length,
    };
    if (page.epoch !== before.epoch) {
      const status = entries.filter((entry) => entry.isDocument && page.network.isMainDocument(entry)).at(-1)?.status;
      effects.navigation = { from: before.url, to: page.url, kind: "new_document", ...(status === undefined ? {} : { status }) };
    } else if (page.url !== before.url) effects.navigation = { from: before.url, to: page.url, kind: "same_document" };
    if (page.dialog) effects.dialog = { ...page.dialog };
    return effects;
  };

  let dispatched = false;
  let result: unknown;
  try {
    result = await steps.dispatch(prepared, () => {
      if (!dispatched) page.commit();
      dispatched = true;
    });
  } catch (error) {
    const effects = await collect().catch(() => undefined);
    throw afterDispatch(error, dispatched, effects);
  }

  const settled = await page.settle(options.settleMs ?? 3000);
  let warning: string | undefined;
  if (steps.verify && !page.dialog && !page.closed) {
    try {
      ({ result, warning } = await steps.verify(prepared, result));
    } catch (error) {
      warning = `The input was sent, but its result could not be read back: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  const effects = await collect();
  return {
    page: await page.state(),
    effects,
    settled,
    ms: Date.now() - started,
    ...(result === undefined ? {} : { result }),
    ...(warning === undefined ? {} : { warning }),
  };
}

/** Before dispatch nothing reached the page: every failure is not_applied and safe to retry. */
function asNotApplied(error: unknown): PureBrowserError {
  if (error instanceof PureBrowserError) {
    if (error.outcome === "not_applied") return error;
    return new PureBrowserError(error.code, error.message, { outcome: "not_applied", retrySafety: "safe", cause: error });
  }
  if (error instanceof TransportError) {
    const code = { protocol: "CDP_ERROR", closed: "PAGE_CLOSED", timeout: "TIMEOUT" } as const;
    return new PureBrowserError(code[error.reason], describeFailure(error), { outcome: "not_applied", retrySafety: "safe", cause: error });
  }
  return new PureBrowserError("INTERNAL", error instanceof Error ? error.message : String(error), {
    outcome: "not_applied",
    retrySafety: "safe",
    cause: error,
  });
}

/** After dispatch began the page may have changed, unless a page script reported a pre-mutation failure. */
function afterDispatch(error: unknown, dispatched: boolean, effects: Effects | undefined): PureBrowserError {
  if (!dispatched) {
    const failure = asNotApplied(error);
    if (effects) failure.effects = effects;
    return failure;
  }
  let failure: PureBrowserError;
  if (error instanceof PureBrowserError) {
    failure =
      PRE_MUTATION.has(error.code) || error.outcome !== "not_applied"
        ? error
        : new PureBrowserError(error.code, error.message, { outcome: "unknown", retrySafety: "verify_first", cause: error });
  } else if (error instanceof TransportError) {
    switch (error.reason) {
      case "closed":
        failure = new PureBrowserError("INPUT_LOST", `Input was dispatched, then the connection ended: ${error.message}.`, { cause: error });
        break;
      case "timeout":
        failure = new PureBrowserError("TIMEOUT", `Input was dispatched, then ${describeFailure(error)}`, { cause: error });
        break;
      case "protocol":
        failure = new PureBrowserError("CDP_ERROR", error.message, { outcome: "unknown", retrySafety: "verify_first", cause: error });
    }
  } else {
    failure = new PureBrowserError("INTERNAL", error instanceof Error ? error.message : String(error), { cause: error });
  }
  if (effects) failure.effects = effects;
  return failure;
}
