// PureBrowserError: the typed failure every driver operation throws, carrying the outcome model from
// @pure-browser/protocol. Anything else that escapes is a bug and is reported as INTERNAL with an unknown outcome,
// never as "safe".
import { ERRORS, type Effects, type ErrorCode, type ErrorInfo, type Outcome, type Recovery, type RetrySafety } from "@pure-browser/protocol";
import { TransportError } from "./transport/transport.js";

/** Options for a PureBrowserError beyond its code and message. */
export interface PureBrowserErrorOptions {
  /** Overrides the code's default outcome, for a thrower that knows more. */
  outcome?: Outcome;
  retrySafety?: RetrySafety;
  effects?: Effects;
  detail?: Record<string, unknown>;
  cause?: unknown;
}

/** An expected failure, with what it did to the page. The message is fit to show to a user or a model. */
export class PureBrowserError extends Error {
  readonly outcome: Outcome;
  readonly retrySafety: RetrySafety;
  readonly recovery: Recovery;
  effects: Effects | undefined;
  readonly detail: Record<string, unknown> | undefined;

  constructor(
    readonly code: ErrorCode,
    message: string,
    options: PureBrowserErrorOptions = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "PureBrowserError";
    const spec = ERRORS[code];
    this.outcome = options.outcome ?? spec.outcome;
    this.retrySafety = options.retrySafety ?? spec.retrySafety;
    this.recovery = spec.recovery;
    this.effects = options.effects;
    this.detail = options.detail;
  }

  /** The wire form of this error. */
  toInfo(): ErrorInfo {
    return {
      code: this.code,
      message: this.message,
      outcome: this.outcome,
      retrySafety: this.retrySafety,
      recovery: this.recovery,
      ...(this.effects ? { effects: this.effects } : {}),
      ...(this.detail ? { detail: this.detail } : {}),
    };
  }
}

/** The error of a command that was cancelled before it sent any input. */
export function cancelled(): PureBrowserError {
  return new PureBrowserError("CANCELLED", "The command was cancelled before any input was sent.");
}

/** A transport failure in words for the caller. A page that does not answer is named as such, with what still works. */
export function describeFailure(error: TransportError): string {
  if (error.reason !== "timeout") return error.message;
  return `${error.message}. A script may be holding the page; other pages still work, and \`close <page>\` or \`open <url> --new\` gets past it.`;
}

/** Converts any thrown value to wire form. Unclassified errors become INTERNAL with an unknown outcome. */
export function toErrorInfo(error: unknown): ErrorInfo {
  if (error instanceof PureBrowserError) return error.toInfo();
  if (error instanceof TransportError && error.reason === "closed") {
    return new PureBrowserError("NOT_CONNECTED", `The browser connection was lost: ${error.message}`, {
      outcome: "unknown",
      retrySafety: "verify_first",
    }).toInfo();
  }
  if (error instanceof TransportError && error.reason === "timeout") return new PureBrowserError("TIMEOUT", describeFailure(error)).toInfo();
  const message = error instanceof Error ? error.message : String(error);
  return new PureBrowserError("INTERNAL", message).toInfo();
}
