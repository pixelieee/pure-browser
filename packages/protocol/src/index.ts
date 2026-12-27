// @pure-browser/protocol: the types every layer shares. No runtime logic beyond constants and small guards.
export type { Outcome, RetrySafety, Recovery } from "./outcome.js";
export { ERRORS, isErrorCode } from "./errors.js";
export type { ErrorCode, ErrorInfo, ErrorSpec } from "./errors.js";
export { noEffects } from "./report.js";
export type { ActionReport, Effects, PageState, RequestEffect } from "./report.js";
export { EXTENSION_PATH, EXTENSION_PORTS, WIRE_PROTOCOL, proofText } from "./wire.js";
export type { ExtensionEvent, ExtensionReply, ExtensionTab, HelloMessage, HostRequest, ProofMessage, WelcomeMessage } from "./wire.js";
