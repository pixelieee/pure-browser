// The client side of the daemon: find a running daemon for a session or start one, then run commands on it.
import { spawn } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { WebhandError } from "@webhand/driver";
import type { ErrorInfo } from "@webhand/protocol";
import type { Output } from "./commands.js";
import { type DaemonState, sessionFiles } from "./paths.js";

/** The daemon's answer to one command. */
export type RunResult = { ok: true; output: Output } | { ok: false; error: ErrorInfo };

/** Where to find or how to start a daemon. */
export interface ClientOptions {
  home: string;
  session: string;
  /** Browser text for a daemon this client starts; also checked against a running one when explicit. */
  browser: string;
  /** True when the user chose the browser on this call (flag or env), so a mismatch is an error. */
  browserExplicit: boolean;
}

async function readState(path: string): Promise<DaemonState | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as DaemonState;
  } catch {
    return undefined;
  }
}

async function healthy(state: DaemonState): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${state.port}/health`, {
      headers: { authorization: `Bearer ${state.token}` },
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** The running daemon of a session, if there is one that answers. */
export async function findDaemon(options: Pick<ClientOptions, "home" | "session">): Promise<DaemonState | undefined> {
  const state = await readState(sessionFiles(options.home, options.session).state);
  return state && (await healthy(state)) ? state : undefined;
}

/** Returns a healthy daemon for the session, starting one in the background when needed. */
export async function ensureDaemon(options: ClientOptions): Promise<DaemonState> {
  const running = await findDaemon(options);
  if (running) {
    if (options.browserExplicit && running.browser !== options.browser) {
      throw new WebhandError(
        "INVALID_INPUT",
        `Session "${options.session}" already runs with browser "${running.browser}". Run \`webhand stop\` first, or use another --session.`,
      );
    }
    return running;
  }
  const files = sessionFiles(options.home, options.session);
  await mkdir(options.home, { recursive: true });
  const log = await open(files.log, "a");
  const main = fileURLToPath(new URL("./main.js", import.meta.url));
  const child = spawn(process.execPath, [main, "daemon", "--session", options.session, "--browser", options.browser], {
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
    windowsHide: true,
    env: { ...process.env, WEBHAND_HOME: options.home },
  });
  child.unref();
  await log.close();
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    const state = await readState(files.state);
    if (state && state.pid === child.pid && (await healthy(state))) return state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new WebhandError("NOT_CONNECTED", `The webhand daemon did not start. See ${files.log}.`);
}

/** Runs one command on a daemon. */
export async function runRemote(state: DaemonState, command: string, args: Record<string, unknown>): Promise<RunResult> {
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${state.port}/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${state.token}`, "content-type": "application/json" },
      body: JSON.stringify({ command, args }),
    });
  } catch (error) {
    throw new WebhandError("NOT_CONNECTED", `The webhand daemon stopped answering: ${error instanceof Error ? error.message : String(error)}.`, {
      outcome: "unknown",
      retrySafety: "verify_first",
    });
  }
  return (await response.json()) as RunResult;
}

/** Asks a session's daemon to stop. Resolves false when none was running. */
export async function stopDaemon(options: Pick<ClientOptions, "home" | "session">): Promise<boolean> {
  const state = await findDaemon(options);
  if (!state) return false;
  await fetch(`http://127.0.0.1:${state.port}/shutdown`, { method: "POST", headers: { authorization: `Bearer ${state.token}` } }).catch(
    () => undefined,
  );
  return true;
}
