// CdpTransport: the Transport over a browser-level DevTools WebSocket, with flat sessions. Used for a Chrome that
// pure-browser launches itself (CI, automated evaluation, a dedicated profile) and for any --remote-debugging-port
// endpoint.
import { Link } from "./link.js";
import { CALL_MS, type PageTarget, type Transport, TransportError, limited } from "./transport.js";

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  openerId?: string;
}

/** A Transport over a DevTools WebSocket. Create it with connectCdp. Its calls belong to a session. */
export class CdpTransport extends Link<string> implements Transport {
  /** Page sessions we own: sessionId -> targetId. */
  private readonly pageSessions = new Map<string, string>();

  constructor(
    private readonly socket: WebSocket,
    /** The limit of a call that names none. */
    private readonly callMs = CALL_MS,
  ) {
    super();
    socket.addEventListener("message", (event) => this.onMessage(String(event.data)));
    socket.addEventListener("close", () => this.shutdown("the browser connection closed"));
    socket.addEventListener("error", () => this.shutdown("the browser connection failed"));
  }

  async openPage(_group: string): Promise<PageTarget> {
    const { targetId } = await this.send<{ targetId: string }>("", "Target.createTarget", { url: "about:blank" });
    return this.adoptPage(targetId);
  }

  async adoptPage(targetId: string): Promise<PageTarget> {
    const { sessionId } = await this.send<{ sessionId: string }>("", "Target.attachToTarget", { targetId, flatten: true });
    this.pageSessions.set(sessionId, targetId);
    return { targetId, sessionId };
  }

  async closePage(targetId: string): Promise<void> {
    await this.send("", "Target.closeTarget", { targetId });
  }

  async releasePage(targetId: string): Promise<void> {
    const sessionId = [...this.pageSessions].find(([, owned]) => owned === targetId)?.[0];
    if (sessionId) await this.send("", "Target.detachFromTarget", { sessionId });
  }

  send<T = unknown>(sessionId: string, method: string, params: Record<string, unknown> = {}, timeoutMs = this.callMs): Promise<T> {
    if (this.isClosed()) return Promise.reject(new TransportError("closed", "the browser connection is closed"));
    const message = sessionId ? { method, params, sessionId } : { method, params };
    return this.ask(sessionId, method, timeoutMs, (id) => this.socket.send(JSON.stringify({ id, ...message }))) as Promise<T>;
  }

  async close(): Promise<void> {
    this.socket.close();
    this.shutdown("the browser connection was closed by pure-browser");
  }

  /** Starts target discovery, so popups and closed tabs are reported. Called once by connectCdp. */
  async start(): Promise<void> {
    await this.send("", "Target.setDiscoverTargets", { discover: true });
  }

  private onMessage(text: string): void {
    const message = JSON.parse(text) as {
      id?: number;
      result?: unknown;
      error?: { code: number; message: string };
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
    };
    if (message.id !== undefined) {
      const { error, result } = message;
      this.answer(message.id, error ? new TransportError("protocol", error.message, error.code) : { result });
      return;
    }
    if (!message.method) return;
    const params = message.params ?? {};
    const sessionId = message.sessionId ?? "";
    if (!sessionId) this.onBrowserEvent(message.method, params);
    if (message.method === "Target.detachedFromTarget") this.onDetached(String(params.sessionId ?? ""));
    this.tellEvent({ sessionId, method: message.method, params });
  }

  private onBrowserEvent(method: string, params: Record<string, unknown>): void {
    if (method === "Target.targetCreated") {
      const info = params.targetInfo as TargetInfo;
      if (info.type === "page" && info.openerId) this.tellOpened({ targetId: info.targetId, openerTargetId: info.openerId, url: info.url });
    } else if (method === "Target.targetDestroyed") {
      const targetId = String(params.targetId);
      for (const [sessionId, owned] of this.pageSessions) if (owned === targetId) this.pageSessions.delete(sessionId);
      this.tellGone(targetId, "the tab was closed");
    }
  }

  private onDetached(sessionId: string): void {
    this.drop((session) => session === sessionId, "the page session ended");
    const targetId = this.pageSessions.get(sessionId);
    if (targetId === undefined) return;
    this.pageSessions.delete(sessionId);
    this.tellGone(targetId, "the debugger detached");
  }

  protected takePages(): string[] {
    const pages = [...this.pageSessions.values()];
    this.pageSessions.clear();
    return pages;
  }
}

/** Connects to a browser-level DevTools WebSocket URL (ws://127.0.0.1:PORT/devtools/browser/ID). `callMs` limits each call. */
export async function connectCdp(webSocketUrl: string, callMs = CALL_MS): Promise<CdpTransport> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    const ends = limited({ resolve: () => resolve(), reject }, "the connection", callMs, () => socket.close());
    socket.addEventListener("open", () => ends.resolve(undefined), { once: true });
    socket.addEventListener("error", () => ends.reject(new TransportError("closed", `cannot connect to ${webSocketUrl}`)), { once: true });
  });
  const transport = new CdpTransport(socket, callMs);
  await transport.start();
  return transport;
}
