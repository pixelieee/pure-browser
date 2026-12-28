// @pure-browser/cli as a library: the command registry and the daemon, for embedding and for tests.
export { type Args, type Param, jsonSchema, parseArgv, usage, validate } from "./args.js";
export {
  type ClientOptions,
  type RunResult,
  ensureDaemon,
  findDaemon,
  isDaemonOf,
  notStarted,
  runRemote,
  type StopResult,
  stopDaemon,
} from "./client.js";
export { COMMANDS, type Command, type Output, ablated, errorText, findCommand } from "./commands.js";
export { type DaemonHandle, type DaemonOptions, runDaemon } from "./daemon.js";
export { formatEffects, formatError, formatPage, formatReport, pageContent } from "./format.js";
export { serveMcp } from "./mcp.js";
export { type DaemonState, checkSessionName, sessionFiles, pureBrowserHome } from "./paths.js";
export { Session, type Waits } from "./session.js";
export { extensionFolder, installExtension, pairingToken } from "./pairing.js";
export { type Limits, limitsFrom } from "./limits.js";
