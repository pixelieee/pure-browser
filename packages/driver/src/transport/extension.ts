// ExtensionTransport: the Transport over the pure-browser extension, which relays chrome.debugger inside the user's
// own Chrome. The host listens on a loopback port; the extension connects out to it. Only a socket whose Origin is
// the pure-browser extension is accepted, so a web page cannot pose as the extension, and then both ends prove that
// they hold the pairing token, since any other program on the machine can listen on the port or make up an Origin.
// Root sessions are named "tab-<tabId>"; child sessions (out-of-process iframes) keep their DevTools session ids.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  EXTENSION_PATH,
  EXTENSION_PORTS,
  type ExtensionEvent,
  type ExtensionReply,
  type HelloMessage,
  type ProofMessage,
  WIRE_PROTOCOL,
  type WelcomeMessage,
  proofText,
} from "@pure-browser/protocol";
import { type WebSocket, WebSocketServer } from "ws";
import { PureBrowserError } from "../errors.js";
import { CALL_MS, type CdpEvent, type OpenedTarget, type PageTarget, type Settlers, type Transport, TransportError, limited } from "./transport.js";

/** The id Chrome derives from the key in the extension's manifest. */
export const EXTENSION_ID = "ficmkpkneeocfkhhjphepkpdlpjailko";

interface Route {
  tabId: number;
  /** Absent for a tab's root session. */
  cdpSessionId?: string;
}

interface Pending extends Settlers {
  tabId: number | undefined;
  sessionId: string | undefined;
}

const rootSession = (tabId: number) => `tab-${tabId}`;
const tabOf = (targetId: string) => {
  const match = /^tab-(\d+)$/.exec(targetId);
  if (!match) throw new PureBrowserError("INVALID_INPUT", `Not an extension tab target: ${targetId}.`);
  return Number(match[1]);
};

/** A Transport over one connected extension. Create it with listenForExtension. */
export class ExtensionTransport implements Transport {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly routes = new Map<string, Route>();
  private readonly events = new Set<(event: CdpEvent) => void>();
  private readonly opened = new Set<(target: OpenedTarget) => void>();
  private readonly gone = new Set<(targetId: string, reason: string) => void>();
  private closed = false;

  constructor(
    private readonly socket: WebSocket,
    /** What the extension said about itself. */
    readonly hello: HelloMessage,
    private readonly onClose: () => void = () => undefined,
    /** The limit of a call that names none. */
    private readonly callMs = CALL_MS,
  ) {
    socket.on("message", (data) => this.onMessage(String(data)));
    socket.on("close", () => this.shutdown("the extension disconnected"));
    socket.on("error", () => this.shutdown("the extension connection failed"));
  }

  async openPage(group: string): Promise<PageTarget> {
    const { tabId } = (await this.request("tab.create", { url: "about:blank", group, active: false })) as { tabId: number };
    return this.adoptPage(rootSession(tabId));
  }

  async adoptPage(targetId: string): Promise<PageTarget> {
    const tabId = tabOf(targetId);
    await this.request("tab.attach", { tabId });
    this.routes.set(rootSession(tabId), { tabId });
    return { targetId, sessionId: rootSession(tabId) };
  }

  async closePage(targetId: string): Promise<void> {
    await this.request("tab.close", { tabId: tabOf(targetId) });
  }

  async releasePage(targetId: string): Promise<void> {
    const tabId = tabOf(targetId);
    await this.request("tab.detach", { tabId });
    this.dropTab(tabId, "the tab was given back");
  }

  send<T = unknown>(sessionId: string, method: string, params: Record<string, unknown> = {}, timeoutMs = this.callMs): Promise<T> {
    const route = this.routes.get(sessionId);
    if (!route) return Promise.reject(new TransportError("closed", `session ${sessionId} is not attached`));
    return this.request(
      "cdp",
      { tabId: route.tabId, ...(route.cdpSessionId ? { sessionId: route.cdpSessionId } : {}), method, params },
      { tabId: route.tabId, sessionId, timeoutMs },
    ) as Promise<T>;
  }

  onEvent(listener: (event: CdpEvent) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }

  onPageOpened(listener: (target: OpenedTarget) => void): () => void {
    this.opened.add(listener);
    return () => this.opened.delete(listener);
  }

  onPageGone(listener: (targetId: string, reason: string) => void): () => void {
    this.gone.add(listener);
    return () => this.gone.delete(listener);
  }

  isClosed(): boolean {
    return this.closed;
  }

  async close(): Promise<void> {
    this.socket.close();
    this.shutdown("the extension connection was closed by pure-browser");
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    { tabId, sessionId, timeoutMs = this.callMs }: { tabId?: number; sessionId?: string; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(new TransportError("closed", "the extension is not connected"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const what = method === "cdp" ? String(params.method) : method;
      this.pending.set(id, { ...limited({ resolve, reject }, what, timeoutMs, () => this.pending.delete(id)), tabId, sessionId });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  private onMessage(text: string): void {
    let message: ExtensionReply | ExtensionEvent;
    try {
      message = JSON.parse(text) as ExtensionReply | ExtensionEvent;
    } catch {
      return;
    }
    if ("id" in message) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if ("error" in message) {
        const reason = message.error.code === "detached" || message.error.code === "no_tab" ? "closed" : "protocol";
        pending.reject(new TransportError(reason, message.error.message));
      } else pending.resolve(message.result ?? {});
      return;
    }
    switch (message.type) {
      case "cdp_event": {
        const sessionId = message.sessionId ?? rootSession(message.tabId);
        if (message.method === "Target.attachedToTarget") {
          const child = String(message.params.sessionId ?? "");
          if (child) this.routes.set(child, { tabId: message.tabId, cdpSessionId: child });
        } else if (message.method === "Target.detachedFromTarget") {
          this.dropSession(String(message.params.sessionId ?? ""), "the frame session ended");
        }
        for (const listener of this.events) listener({ sessionId, method: message.method, params: message.params });
        break;
      }
      case "detached":
        this.dropTab(message.tabId, `the debugger detached (${message.reason})`);
        break;
      case "tab_removed":
        this.dropTab(message.tabId, "the tab was closed");
        break;
      case "tab_opened":
        for (const listener of this.opened)
          listener({ targetId: rootSession(message.tabId), openerTargetId: rootSession(message.openerTabId), url: message.url });
        break;
      default:
        break;
    }
  }

  private dropSession(sessionId: string, reason: string): void {
    this.routes.delete(sessionId);
    for (const [id, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue;
      this.pending.delete(id);
      pending.reject(new TransportError("closed", reason));
    }
  }

  private dropTab(tabId: number, reason: string): void {
    const root = rootSession(tabId);
    const wasAttached = this.routes.has(root);
    for (const [sessionId, route] of this.routes) if (route.tabId === tabId) this.dropSession(sessionId, reason);
    for (const [id, pending] of this.pending) {
      if (pending.tabId !== tabId) continue;
      this.pending.delete(id);
      pending.reject(new TransportError("closed", reason));
    }
    if (wasAttached) for (const listener of this.gone) listener(root, reason);
  }

  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) pending.reject(new TransportError("closed", reason));
    this.pending.clear();
    const roots = [...this.routes.keys()].filter((sessionId) => sessionId.startsWith("tab-"));
    this.routes.clear();
    for (const root of roots) for (const listener of this.gone) listener(root, reason);
    this.onClose();
  }
}

/** Options for listenForExtension. */
export interface ListenOptions {
  /** The pairing token, also in the extension's folder. Only an extension that holds it is accepted, and the other way round. */
  token: string;
  /** Ports to try, in order. Default EXTENSION_PORTS. */
  ports?: readonly number[];
  /** Accepted extension ids. Default [EXTENSION_ID] plus PURE_BROWSER_EXTENSION_ID when set. */
  extensionIds?: string[];
  /** The limit of each call to the browser. Default CALL_MS. */
  callMs?: number;
}

/** A listening host. `connection` resolves with the first extension that connects. */
export interface ExtensionListener {
  port: number;
  /** Resolves with the next extension connection. */
  next(timeoutMs: number): Promise<ExtensionTransport>;
  close(): Promise<void>;
}

const parse = <T>(data: unknown): Partial<T> => {
  try {
    return (JSON.parse(String(data)) ?? {}) as Partial<T>;
  } catch {
    return {};
  }
};

/** Starts listening for the extension on the first free loopback port of the list. */
export async function listenForExtension(options: ListenOptions): Promise<ExtensionListener> {
  const prove = (...what: Parameters<typeof proofText>) =>
    createHmac("sha256", options.token)
      .update(proofText(...what))
      .digest();
  /** Why the last extension that came was turned away, for the error when none is accepted. */
  let turnedAway = "";
  const ids = options.extensionIds ?? [EXTENSION_ID, ...(process.env.PURE_BROWSER_EXTENSION_ID ? [process.env.PURE_BROWSER_EXTENSION_ID] : [])];
  const origins = new Set(ids.map((id) => `chrome-extension://${id}`));
  const waiting: ((transport: ExtensionTransport) => void)[] = [];
  const ready: ExtensionTransport[] = [];
  let lastError: unknown;
  for (const port of options.ports ?? EXTENSION_PORTS) {
    const server = new WebSocketServer({
      host: "127.0.0.1",
      port,
      path: EXTENSION_PATH,
      maxPayload: 64 * 1024 * 1024,
      verifyClient: (info: { origin: string }) => origins.has(info.origin),
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
    } catch (error) {
      lastError = error;
      server.close();
      continue;
    }
    const address = server.address() as AddressInfo;
    server.on("connection", (socket) => {
      socket.on("error", () => socket.terminate());
      const reject = (reason: string) => {
        turnedAway = reason;
        const rejected: WelcomeMessage = { type: "rejected", reason };
        socket.send(JSON.stringify(rejected));
        socket.close(1008, "rejected");
      };
      socket.once("message", (data) => {
        const hello = parse<HelloMessage>(data);
        if (hello.type !== "hello" || hello.protocol !== WIRE_PROTOCOL || typeof hello.nonce !== "string")
          return reject(`it speaks protocol ${String(hello.protocol)}, this pure-browser speaks ${WIRE_PROTOCOL}`);
        const theirs = hello.nonce;
        const ours = randomBytes(16).toString("hex");
        const welcome: WelcomeMessage = { type: "welcome", nonce: ours, proof: prove("host", address.port, theirs, ours).toString("hex") };
        // An extension with another token hangs up here without a word: to it, this host is the impostor.
        turnedAway = "it is paired with another pure-browser home, or with an older pairing";
        socket.send(JSON.stringify(welcome));
        socket.once("message", (answer) => {
          const given = Buffer.from(String(parse<ProofMessage>(answer).proof), "hex");
          const expected = prove("extension", address.port, theirs, ours);
          if (given.length !== expected.length || !timingSafeEqual(given, expected)) return reject("it does not hold the pairing token");
          const transport = new ExtensionTransport(socket, hello as HelloMessage, undefined, options.callMs);
          const waiter = waiting.shift();
          if (waiter) waiter(transport);
          else ready.push(transport);
        });
      });
    });
    return {
      port: address.port,
      next: (timeoutMs) =>
        new Promise((resolve, reject) => {
          const queued = ready.shift();
          if (queued) return resolve(queued);
          const timer = setTimeout(() => {
            waiting.splice(waiting.indexOf(onReady), 1);
            reject(
              new PureBrowserError(
                "NOT_CONNECTED",
                turnedAway
                  ? `A pure-browser extension came but was not accepted: ${turnedAway}. Run \`pure-browser extension\`, then load the folder it prints in chrome://extensions, or press Reload there.`
                  : `The pure-browser extension did not connect within ${timeoutMs} ms. Run \`pure-browser extension\`, load the folder it prints in chrome://extensions, and keep Chrome open.`,
              ),
            );
          }, timeoutMs);
          const onReady = (transport: ExtensionTransport) => {
            clearTimeout(timer);
            resolve(transport);
          };
          waiting.push(onReady);
        }),
      close: () =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) client.terminate();
          server.close(() => resolve());
        }),
    };
  }
  throw new PureBrowserError(
    "NOT_CONNECTED",
    `No free port for the extension: ${lastError instanceof Error ? lastError.message : String(lastError)}.`,
  );
}
