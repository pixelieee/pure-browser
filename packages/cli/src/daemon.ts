// The daemon: a loopback HTTP server that holds one Session, so short-lived CLI calls share one browser. Requests
// need the bearer token from the state file; requests that carry an Origin (a web page) or a foreign Host header
// (DNS rebinding) are refused before the token is even checked.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type BrowserTarget, PureBrowserError, toErrorInfo } from "@pure-browser/driver";
import { validate } from "./args.js";
import type { RunResult } from "./client.js";
import { errorText, findCommand } from "./commands.js";
import { limitsOf } from "./limits.js";
import { type DaemonState, routinesFolder, sessionFiles } from "./paths.js";
import { Session } from "./session.js";

/** Options for runDaemon. */
export interface DaemonOptions {
  home: string;
  session: string;
  /** The browser text as given (launch, headed, extension, cdp:<url>), recorded in the state file. */
  browserText: string;
  target: BrowserTarget;
  /** Stop after this long without a request. Default 30 minutes; 0 never. */
  idleMs?: number;
  /** Echoed in the state file; see DaemonState.nonce. */
  nonce?: string;
}

/** A running daemon. */
export interface DaemonHandle {
  state: DaemonState;
  /** Resolves when the daemon has stopped. */
  stopped: Promise<void>;
  stop(): Promise<void>;
}

const MAX_BODY = 8 * 1024 * 1024;

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new PureBrowserError("INVALID_INPUT", "Request body too large.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  response.end(text);
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Starts a daemon and publishes its state file. */
export async function runDaemon(options: DaemonOptions): Promise<DaemonHandle> {
  const files = sessionFiles(options.home, options.session);
  const session = new Session(options.session, options.target, routinesFolder(options.home));
  const token = randomBytes(24).toString("hex");
  const idleMs = options.idleMs ?? 30 * 60_000;
  let idleTimer: NodeJS.Timeout | undefined;
  let resolveStopped: () => void = () => undefined;
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });
  let stopping = false;

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => send(response, 500, { ok: false, error: toErrorInfo(error) }));
  });

  const touch = () => {
    clearTimeout(idleTimer);
    if (idleMs > 0) idleTimer = setTimeout(() => void stop(), idleMs).unref();
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const port = (server.address() as AddressInfo).port;
    if (request.headers.origin !== undefined || (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`)) {
      return send(response, 403, { ok: false, error: { message: "forbidden" } });
    }
    if (!tokenMatches(request.headers.authorization, token)) return send(response, 401, { ok: false, error: { message: "bad token" } });
    touch();
    if (request.method === "GET" && request.url === "/health") return send(response, 200, { ok: true, pid: process.pid, session: options.session });
    if (request.method === "POST" && request.url === "/shutdown") {
      send(response, 200, { ok: true });
      setImmediate(() => void stop());
      return;
    }
    if (request.method === "POST" && request.url === "/run") {
      // The connection closing before the answer is written is how a caller cancels: an aborted request or a killed CLI.
      const gone = new AbortController();
      response.once("close", () => gone.abort());
      const body = JSON.parse(await readBody(request)) as { command?: string; args?: Record<string, unknown>; limits?: unknown };
      const answer = (result: RunResult, acts: boolean, text: string): void => {
        if (gone.signal.aborted) {
          if (acts) session.leave(`An earlier \`${body.command}\` was cancelled too late to stop it. Do not repeat it blindly. Its report:\n${text}`);
          return;
        }
        const notes = session.takeLeft();
        send(response, 200, notes.length > 0 ? { ...result, notes } : result);
      };
      let acts = false;
      try {
        const command = findCommand(String(body.command));
        const given = validate(body.args ?? {}, command.params);
        const limits = limitsOf(body.limits);
        const args = (await command.admit?.(given, limits)) ?? given;
        acts = command.acts ?? false;
        const takesPage = command.params.some((param) => param.name === "page");
        const output = await session.run(
          (page) => command.run(session, takesPage && page !== undefined ? { ...args, page } : args, gone.signal, limits),
          command.waits?.(args),
          args.page as string | undefined,
          gone.signal,
        );
        return answer({ ok: true, output }, acts, output.text);
      } catch (error) {
        const info = toErrorInfo(error);
        return answer({ ok: false, error: info }, acts && info.outcome !== "not_applied", errorText(info));
      }
    }
    send(response, 404, { ok: false, error: { message: "not found" } });
  }

  async function stop(): Promise<void> {
    if (stopping) return stopped;
    stopping = true;
    clearTimeout(idleTimer);
    await session.close().catch(() => undefined);
    // A request still being served must not keep the daemon: its browser is gone, so it has a moment to answer.
    const cut = setTimeout(() => server.closeAllConnections(), 1000);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearTimeout(cut);
    const published = await readFile(files.state, "utf8").catch(() => "");
    if (published.includes(`"pid":${process.pid},`)) await rm(files.state, { force: true });
    resolveStopped();
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const state: DaemonState = {
    pid: process.pid,
    port: (server.address() as AddressInfo).port,
    token,
    session: options.session,
    browser: options.browserText,
    startedAt: new Date().toISOString(),
    ...(options.nonce ? { nonce: options.nonce } : {}),
  };
  await mkdir(options.home, { recursive: true });
  const temporary = `${files.state}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
  await rename(temporary, files.state);
  touch();
  return { state, stopped, stop };
}
