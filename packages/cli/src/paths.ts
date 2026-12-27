// Where pure-browser keeps per-user state: one state file and one log per session daemon.
import { homedir } from "node:os";
import { join } from "node:path";
import { PureBrowserError } from "@pure-browser/driver";

/** The state directory: PURE_BROWSER_HOME, else ~/.pure-browser. */
export function pureBrowserHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.PURE_BROWSER_HOME || join(homedir(), ".pure-browser");
}

/** Checks a session name: letters, digits, "-" and "_", at most 32 characters. */
export function checkSessionName(name: string): string {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(name))
    throw new PureBrowserError("INVALID_INPUT", `Invalid session name "${name}": use letters, digits, - and _ (at most 32).`);
  return name;
}

/** Files of one session. */
export function sessionFiles(home: string, session: string): { state: string; log: string } {
  return { state: join(home, `daemon-${session}.json`), log: join(home, `daemon-${session}.log`) };
}

/** The folder with one file for each routine. */
export function routinesFolder(home: string): string {
  return join(home, "routines");
}

/** What a running daemon publishes in its state file. The file is readable by the user only. */
export interface DaemonState {
  pid: number;
  port: number;
  token: string;
  session: string;
  browser: string;
  startedAt: string;
  /** Set by the client that started the daemon, so it can tell its daemon from an older one. */
  nonce?: string;
}
