// One entry point for the ways to reach a browser: launch a dedicated Chrome, attach to a DevTools endpoint, wait for
// the pure-browser extension in the user's own Chrome, or use the transport of a program that has a browser of its own.
import { Browser } from "./browser.js";
import { PureBrowserError } from "./errors.js";
import { type LaunchOptions, launchChrome } from "./launch.js";
import { RefCounter } from "./refs.js";
import { connectCdp } from "./transport/cdp.js";
import { listenForExtension } from "./transport/extension.js";
import { CALL_MS, type Transport } from "./transport/transport.js";

/** Where the browser is. `callMs` limits each call to it (default CALL_MS). */
export type BrowserTarget = { callMs?: number } & (
  | ({ kind: "launch" } & LaunchOptions)
  | { kind: "cdp"; url: string }
  /** A browser that the caller reaches itself. `open` is asked at every connection; the session closes what it gets. */
  | { kind: "transport"; open: () => Promise<Transport>; describe: string }
  /** `token` reads the pairing token; it is asked at every connection, so that pairing needs no restart. */
  | { kind: "extension"; token?: () => Promise<string | undefined>; timeoutMs?: number; ports?: readonly number[] }
);

/** A connected browser and what to do to let it go. */
export interface Connection {
  browser: Browser;
  /** Closes the session's own pages, gives back the lent ones, disconnects, and stops a launched Chrome. */
  close(): Promise<void>;
  /** For diagnostics: how it is connected. */
  describe: string;
}

/**
 * Parses PURE_BROWSER_BROWSER-style text: "launch", "headed" (a launched Chrome with a window), "extension",
 * "cdp:ws://..." or "cdp:http://127.0.0.1:9222".
 */
export function parseBrowserTarget(text: string | undefined): BrowserTarget {
  const value = (text ?? "launch").trim();
  if (value === "launch" || value === "headless") return { kind: "launch", headless: true };
  if (value === "headed") return { kind: "launch", headless: false };
  if (value === "extension") return { kind: "extension" };
  if (value.startsWith("cdp:")) return { kind: "cdp", url: value.slice(4) };
  throw new PureBrowserError("INVALID_INPUT", `Unknown browser "${value}". Use launch, headed, extension or cdp:<url>.`);
}

/** Resolves an http://host:port DevTools address to its browser WebSocket URL. */
async function browserWebSocketUrl(url: string): Promise<string> {
  if (url.startsWith("ws://") || url.startsWith("wss://")) return url;
  const response = await fetch(new URL("/json/version", url), { signal: AbortSignal.timeout(CALL_MS) }).catch((error: unknown) => {
    throw new PureBrowserError("NOT_CONNECTED", `No DevTools endpoint at ${url}: ${error instanceof Error ? error.message : String(error)}.`);
  });
  const body = (await response.json()) as { webSocketDebuggerUrl?: string };
  if (!body.webSocketDebuggerUrl) throw new PureBrowserError("NOT_CONNECTED", `${url} did not report a browser WebSocket URL.`);
  return body.webSocketDebuggerUrl;
}

/** Connects to a browser and returns a Browser for one session. `refs` carries ref numbers over from an earlier connection. */
export async function connect(target: BrowserTarget, group = "pure-browser", refs = new RefCounter()): Promise<Connection> {
  if (target.kind === "launch") {
    const chrome = await launchChrome(target);
    try {
      const transport = await connectCdp(chrome.webSocketUrl, target.callMs);
      const browser = Browser.open(transport, group, refs);
      return {
        browser,
        describe: `launched Chrome (pid ${chrome.pid}, ${target.headless === false ? "headed" : "headless"})`,
        close: async () => {
          await browser.close().catch(() => undefined);
          await chrome.close();
        },
      };
    } catch (error) {
      await chrome.close();
      throw error;
    }
  }
  if (target.kind === "cdp") {
    const transport = await connectCdp(await browserWebSocketUrl(target.url), target.callMs);
    const browser = Browser.open(transport, group, refs);
    return { browser, describe: `DevTools endpoint ${target.url}`, close: () => browser.close() };
  }
  if (target.kind === "transport") {
    const browser = Browser.open(await target.open(), group, refs);
    return { browser, describe: target.describe, close: () => browser.close() };
  }
  const token = await target.token?.();
  if (!token)
    throw new PureBrowserError(
      "NOT_CONNECTED",
      "The pure-browser extension is not paired. Run `pure-browser extension` and load the folder it prints in chrome://extensions (Developer mode, Load unpacked).",
    );
  const listener = await listenForExtension({
    token,
    ...(target.ports ? { ports: target.ports } : {}),
    ...(target.callMs === undefined ? {} : { callMs: target.callMs }),
  });
  try {
    const transport = await listener.next(target.timeoutMs ?? 35_000);
    const browser = Browser.open(transport, group, refs);
    return {
      browser,
      describe: `extension ${transport.hello.extensionVersion} on port ${listener.port}`,
      close: async () => {
        await browser.close().catch(() => undefined);
        await listener.close();
      },
    };
  } catch (error) {
    await listener.close();
    throw error;
  }
}
