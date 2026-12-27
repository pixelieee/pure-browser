// Error codes as data: one table gives every code its default outcome, retry safety and recovery hint, so the
// driver, the CLI exit codes, the MCP tool results and the docs all read the same source.
import type { Outcome, Recovery, RetrySafety } from "./outcome.js";
import type { Effects } from "./report.js";

/** The defaults for one error code. A thrower may override the outcome when it knows better. */
export interface ErrorSpec {
  outcome: Outcome;
  retrySafety: RetrySafety;
  recovery: Recovery;
  /** One line for the docs. */
  summary: string;
}

/** Every error code pure-browser emits, with its defaults. */
export const ERRORS = {
  INVALID_INPUT: { outcome: "not_applied", retrySafety: "forbidden", recovery: "fix_input", summary: "The command's arguments are invalid." },
  NOT_CONNECTED: { outcome: "not_applied", retrySafety: "safe", recovery: "connect", summary: "No browser is connected." },
  NO_PAGE: { outcome: "not_applied", retrySafety: "safe", recovery: "open_page", summary: "The session has no open page." },
  PAGE_NOT_FOUND: { outcome: "not_applied", retrySafety: "safe", recovery: "open_page", summary: "The page id does not belong to this session." },
  STALE_REF: {
    outcome: "not_applied",
    retrySafety: "safe",
    recovery: "snapshot",
    summary: "The ref comes from an earlier document or its element is gone. Take a new snapshot.",
  },
  REF_NOT_FOUND: {
    outcome: "not_applied",
    retrySafety: "safe",
    recovery: "snapshot",
    summary: "No element has this ref, or the selector matches nothing.",
  },
  AMBIGUOUS_TARGET: { outcome: "not_applied", retrySafety: "safe", recovery: "fix_input", summary: "The selector matches more than one element." },
  TARGET_NOT_INTERACTABLE: {
    outcome: "not_applied",
    retrySafety: "safe",
    recovery: "inspect",
    summary: "The element is hidden, disabled, inert or outside the viewport.",
  },
  TARGET_BLOCKED: {
    outcome: "not_applied",
    retrySafety: "safe",
    recovery: "inspect",
    summary: "Another element covers the target at every clickable point.",
  },
  TARGET_NOT_EDITABLE: { outcome: "not_applied", retrySafety: "safe", recovery: "fix_input", summary: "The element does not accept text." },
  OPTION_NOT_FOUND: { outcome: "not_applied", retrySafety: "safe", recovery: "fix_input", summary: "The select element has no such option." },
  DIALOG_OPEN: { outcome: "not_applied", retrySafety: "safe", recovery: "handle_dialog", summary: "A JavaScript dialog blocks the page." },
  NAVIGATION_FAILED: {
    outcome: "unknown",
    retrySafety: "safe",
    recovery: "inspect",
    summary: "The navigation did not commit (network error, blocked URL).",
  },
  INPUT_LOST: {
    outcome: "unknown",
    retrySafety: "verify_first",
    recovery: "inspect",
    summary: "Input was being dispatched when the connection or the page went away.",
  },
  PAGE_SCRIPT_ERROR: {
    outcome: "unknown",
    retrySafety: "verify_first",
    recovery: "inspect",
    summary: "Page JavaScript threw. It may have changed the page before throwing.",
  },
  PAGE_CLOSED: { outcome: "unknown", retrySafety: "verify_first", recovery: "open_page", summary: "The page closed while the command ran." },
  TIMEOUT: { outcome: "unknown", retrySafety: "verify_first", recovery: "inspect", summary: "The command did not finish in time." },
  NOT_ALLOWED: {
    outcome: "not_applied",
    retrySafety: "forbidden",
    recovery: "none",
    summary: "The user has not allowed this. See PURE_BROWSER_ALLOW.",
  },
  CANCELLED: {
    outcome: "not_applied",
    retrySafety: "safe",
    recovery: "none",
    summary: "The caller cancelled the command before any input was sent.",
  },
  CDP_ERROR: { outcome: "not_applied", retrySafety: "verify_first", recovery: "inspect", summary: "The browser rejected a protocol command." },
  INTERNAL: {
    outcome: "unknown",
    retrySafety: "verify_first",
    recovery: "inspect",
    summary: "A bug in pure-browser. Unclassified, so treated as unknown.",
  },
} as const satisfies Record<string, ErrorSpec>;

/** A pure-browser error code. */
export type ErrorCode = keyof typeof ERRORS;

/** An error as it crosses a process boundary (daemon reply, MCP result). */
export interface ErrorInfo {
  code: ErrorCode;
  message: string;
  outcome: Outcome;
  retrySafety: RetrySafety;
  recovery: Recovery;
  /** What the browser observed while the failed command ran, when it got that far. */
  effects?: Effects;
  /** Extra machine-readable detail, for example the element that blocks a click. */
  detail?: Record<string, unknown>;
}

/** True when `code` is a known error code. Use at trust boundaries. */
export function isErrorCode(code: unknown): code is ErrorCode {
  return typeof code === "string" && Object.hasOwn(ERRORS, code);
}
