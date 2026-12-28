// Launching a Chrome that pure-browser owns: a separate profile with a DevTools port. Used for CI, automated
// evaluation and people who want agents kept away from their own profile. The user's daily Chrome is reached through
// the extension.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PureBrowserError } from "./errors.js";

/** How to start Chrome. */
export interface LaunchOptions {
  /** Chrome or Chromium binary. Default: PURE_BROWSER_CHROME, then the usual install locations. */
  executablePath?: string;
  /** Run without a window. Default true. */
  headless?: boolean;
  /** Profile directory. Default: a new temporary directory, deleted on close. A given directory is kept. */
  userDataDir?: string;
  /** Extra command-line switches. */
  args?: string[];
  /** How long to wait for the DevTools endpoint. Default 20000 ms. */
  timeoutMs?: number;
}

/** A running Chrome. Call close() to stop it; that also deletes a temporary profile. */
export interface LaunchedChrome {
  webSocketUrl: string;
  pid: number;
  userDataDir: string;
  close(): Promise<void>;
}

const CANDIDATES: Record<string, string[]> = {
  win32: [
    join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "Application", "chrome.exe"),
    join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Chromium", "Application", "chrome.exe"),
  ],
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
};

/** The Chrome binary to use: PURE_BROWSER_CHROME when set, else the first installed candidate, else undefined. */
export function findChrome(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | undefined {
  if (env.PURE_BROWSER_CHROME) return env.PURE_BROWSER_CHROME;
  return (CANDIDATES[platform] ?? CANDIDATES.linux ?? []).find((path) => existsSync(path));
}

/** Starts Chrome with a DevTools port and resolves once its browser WebSocket URL is known. */
export async function launchChrome(options: LaunchOptions = {}): Promise<LaunchedChrome> {
  const executable = options.executablePath ?? findChrome();
  if (!executable) throw new PureBrowserError("NOT_CONNECTED", "Chrome was not found. Install Chrome or set PURE_BROWSER_CHROME to its path.");
  const ownsProfile = options.userDataDir === undefined;
  const userDataDir = options.userDataDir ?? (await mkdtemp(join(tmpdir(), "pure-browser-chrome-")));
  const args = [
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate,OptimizationHints,MediaRouter",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--password-store=basic",
    "--use-mock-keychain",
    ...(options.headless === false ? [] : ["--headless=new"]),
    ...(options.args ?? []),
    "about:blank",
  ];
  const child = spawn(executable, args, { stdio: "ignore", windowsHide: true });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    const webSocketUrl = await readEndpoint(userDataDir, child, options.timeoutMs ?? 20_000);
    return {
      webSocketUrl,
      pid: child.pid ?? -1,
      userDataDir,
      close: async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        // A Chrome that does not act on a polite signal is killed: closing must not wait for it for ever.
        const force = setTimeout(() => child.kill("SIGKILL"), 5000);
        await exited;
        clearTimeout(force);
        if (ownsProfile) await rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      },
    };
  } catch (error) {
    child.kill();
    await exited;
    if (ownsProfile) await rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    throw error;
  }
}

/** Chrome writes "PORT\n/devtools/browser/ID" to DevToolsActivePort in the profile once the port is open. */
async function readEndpoint(userDataDir: string, child: ChildProcess, timeoutMs: number): Promise<string> {
  const file = join(userDataDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new PureBrowserError("NOT_CONNECTED", `Chrome exited during startup with code ${child.exitCode}.`);
    const text = await readFile(file, "utf8").catch(() => "");
    const [port, path] = text.split(/\r?\n/);
    if (port && path) return `ws://127.0.0.1:${port}${path}`;
    await delay(50);
  }
  throw new PureBrowserError("NOT_CONNECTED", `Chrome did not open its DevTools port within ${timeoutMs} ms.`);
}
