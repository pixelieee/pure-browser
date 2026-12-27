// CdpTransport: the Transport over a browser-level DevTools WebSocket, with flat sessions. Used for a Chrome that
// pure-browser launches itself (CI, automated evaluation, a dedicated profile) and for any --remote-debugging-port
// endpoint.
import { CALL_MS, type CdpEvent, type OpenedTarget, type PageTarget, type Settlers, type Transport, TransportError, limited } from "./transport.js";

interface Pending extends Settlers {
  sessionId: string;
}

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
  openerId?: string;
}

/** A Transport over a DevTools WebSocket. Create it with connectCdp. */
export class CdpTransport implements Transport {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly events = new Set<(event: CdpEvent) => void>();
  private readonly opened = new Set<(target: OpenedTarget) => void>();
  private readonly gone = new Set<(targetId: string, reason: string) => void>();
  /** Page sessions we own: sessionId -> targetId. */
  private readonly pageSessions = new Map<string, string>();
  private closed = false;

  constructor(
    private readonly socket: WebSocket,
    /** The limit of a call that names none. */
    private readonly callMs = CALL_MS,
  ) {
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
    if (this.closed) return Promise.reject(new TransportError("closed", "the browser connection is closed"));
    const id = this.nextId++;
    const message = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise<T>((resolve, reject) => {
      const ends = { resolve: resolve as (value: unknown) => void, reject };
      this.pending.set(id, { ...limited(ends, method, timeoutMs, () => this.pending.delete(id)), sessionId });
      this.socket.send(JSON.stringify(message));
    });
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
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new TransportError("protocol", message.error.message, message.error.code));
      else pending.resolve(message.result ?? {});
      return;
    }
    if (!message.method) return;
    const params = message.params ?? {};
    const sessionId = message.sessionId ?? "";
    if (!sessionId) this.onBrowserEvent(message.method, params);
    if (message.method === "Target.detachedFromTarget") this.onDetached(String(params.sessionId ?? ""));
    for (const listener of this.events) listener({ sessionId, method: message.method, params });
  }

  private onBrowserEvent(method: string, params: Record<string, unknown>): void {
    if (method === "Target.targetCreated") {
      const info = params.targetInfo as TargetInfo;
      if (info.type === "page" && info.openerId) {
        for (const listener of this.opened) listener({ targetId: info.targetId, openerTargetId: info.openerId, url: info.url });
      }
    } else if (method === "Target.targetDestroyed") {
      const targetId = String(params.targetId);
      for (const [sessionId, owned] of this.pageSessions) if (owned === targetId) this.pageSessions.delete(sessionId);
      for (const listener of this.gone) listener(targetId, "the tab was closed");
    }
  }

  private onDetached(sessionId: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue;
      this.pending.delete(id);
      pending.reject(new TransportError("closed", "the page session ended"));
    }
    const targetId = this.pageSessions.get(sessionId);
    if (targetId === undefined) return;
    this.pageSessions.delete(sessionId);
    for (const listener of this.gone) listener(targetId, "the debugger detached");
  }

  private shutdown(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) pending.reject(new TransportError("closed", reason));
    this.pending.clear();
    for (const targetId of this.pageSessions.values()) for (const listener of this.gone) listener(targetId, reason);
    this.pageSessions.clear();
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
