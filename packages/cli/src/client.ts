// The client side of the daemon: find a running daemon for a session or start one, then run commands on it.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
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
  const main = fileURLToPath(new URL("./main.js", import.meta.url));
  const nonce = randomBytes(8).toString("hex");
  const args = [main, "daemon", "--session", options.session, "--browser", options.browser, "--nonce", nonce, "--log", files.log];
  startDetached(process.execPath, args, { ...process.env, WEBHAND_HOME: options.home });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const state = await readState(files.state);
    if (state && state.nonce === nonce && (await healthy(state))) return state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new WebhandError("NOT_CONNECTED", `The webhand daemon did not start. See ${files.log}.`);
}

/**
 * Starts a process that outlives this one and holds none of its handles. On Windows a child created by Node inherits
 * every inheritable handle, including this process's stdout pipe, so a caller that waits for that pipe to close (an
 * agent's shell tool) would wait for the daemon's whole life. Start-Process creates the daemon without inheritance.
 */
function startDetached(file: string, args: string[], env: NodeJS.ProcessEnv): void {
  if (process.platform !== "win32") {
    spawn(file, args, { detached: true, stdio: "ignore", env }).unref();
    return;
  }
  const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;
  const argument = (text: string) => literal(/[\s"]/.test(text) ? `"${text.replaceAll('"', '\\"')}"` : text);
  const script = `Start-Process -FilePath ${literal(file)} -ArgumentList @(${args.map(argument).join(",")}) -WindowStyle Hidden`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
    stdio: "ignore",
    windowsHide: true,
    env,
  }).unref();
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

/** What `stopDaemon` did. */
export type StopResult =
  | { status: "stopped" }
  | { status: "killed"; pid: number }
  | { status: "not_running" }
  | { status: "unresponsive"; pid: number };

/**
 * Stops a session's daemon. A daemon that answers is asked to shut down and given time to close its browser. One that
 * does not answer, or does not exit, is killed with its process tree (its browser), but only when its command line
 * shows it is this installation's daemon for this session: a dead daemon's process id may since belong to anything.
 */
export async function stopDaemon(options: Pick<ClientOptions, "home" | "session">, waitMs = 10_000): Promise<StopResult> {
  const files = sessionFiles(options.home, options.session);
  const state = await readState(files.state);
  if (!state) return { status: "not_running" };
  if (await healthy(state)) {
    await fetch(`http://127.0.0.1:${state.port}/shutdown`, { method: "POST", headers: { authorization: `Bearer ${state.token}` } }).catch(
      () => undefined,
    );
    if (await exited(state.pid, waitMs)) return { status: "stopped" };
  }
  if (!alive(state.pid)) {
    await forget(files.state, state.pid);
    return { status: "not_running" };
  }
  if (!isDaemonOf(commandLine(state.pid), options.session)) return { status: "unresponsive", pid: state.pid };
  killTree(state.pid);
  await exited(state.pid, 5_000);
  await forget(files.state, state.pid);
  return { status: "killed", pid: state.pid };
}

/** True when a command line is this installation's daemon, started for `session` (or with the session left to the environment). */
export function isDaemonOf(line: string | undefined, session: string): boolean {
  if (!line) return false;
  const main = fileURLToPath(new URL("./main.js", import.meta.url));
  const normal = (text: string) => (process.platform === "win32" ? text.replaceAll("\\", "/").toLowerCase() : text);
  if (!normal(line).includes(normal(main)) || !/(^|\s)daemon(\s|$)/.test(line)) return false;
  const named = /--session[\s=]+"?([A-Za-z0-9_-]+)/.exec(line)?.[1];
  return named === undefined || named === session;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function exited(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/** Removes a state file that still names `pid` (a newer daemon may have replaced it). */
async function forget(path: string, pid: number): Promise<void> {
  const state = await readState(path);
  if (state?.pid === pid) await rm(path, { force: true });
}

function commandLine(pid: number): string | undefined {
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
    } catch {
      return undefined;
    }
  }
  const [file, args] =
    process.platform === "win32"
      ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`]]
      : ["ps", ["-o", "command=", "-p", String(pid)]];
  const result = spawnSync(file, args, { encoding: "utf8", windowsHide: true, timeout: 15_000 });
  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

/** Kills a process and its children (the daemon's browser). The daemon leads its own process group off Windows. */
function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 15_000 });
    return;
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
      return;
    } catch {}
  }
}
