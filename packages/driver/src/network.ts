// NetworkLog: the requests one page made, built from Network.* events of its root and child sessions. It answers
// three questions: what did the page send while an action ran (effects), is the page quiet (settling), and what did
// a response contain. Bodies are read from the browser on demand; the page keeps a copy of each write's response
// (body below), because the browser drops bodies when the document goes away and a write's answer matters most.
import type { RequestEffect } from "@pure-browser/protocol";
import type { CdpEvent } from "./transport/transport.js";

/** One request as recorded. */
export interface NetworkEntry {
  /** Increasing per log; compare with mark(). */
  seq: number;
  /** "<sessionId>:<requestId>", unique across sessions; a redirected write adds "#<seq>", as its id lives on in the next request. */
  key: string;
  sessionId: string;
  requestId: string;
  method: string;
  url: string;
  /** DevTools resource type: Document, XHR, Fetch, Script, Image, WebSocket, EventSource, ... */
  type: string;
  state: "pending" | "finished" | "failed";
  status?: number;
  error?: string;
  startedAt: number;
  /** A main-frame or subframe document load. */
  isDocument: boolean;
  /** The frame that sent it. */
  frameId?: string;
  /** The response of a finished write, kept by the page so it outlives the document. */
  body?: ResponseBody;
}

/** A response body as read from the browser. */
export interface ResponseBody {
  body: string;
  base64: boolean;
}

/** Methods that cannot change server state by convention. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/**
 * Requests that never make a page busy: streams that stay open by design, and loads that do not change what an agent
 * can read or do (pixels, fonts, beacons, prefetches). They are still logged and still reported as effects.
 */
const IDLE_TYPES = new Set(["WebSocket", "EventSource", "Image", "Media", "Font", "Ping", "Prefetch", "Manifest", "TextTrack", "CSPViolationReport"]);
const MAX_ENTRIES = 2000;

/** True for a request that can change server state. */
export function isWrite(entry: Pick<NetworkEntry, "method">): boolean {
  return !SAFE_METHODS.has(entry.method.toUpperCase());
}

/** The request log of one page. Feed it every event of the page's sessions through observe(). */
export class NetworkLog {
  private seq = 0;
  private readonly entries = new Map<string, NetworkEntry>();
  private readonly listeners = new Set<() => void>();

  /**
   * @param longRequestMs A request pending longer than this (long polling, uploads) no longer keeps the page busy.
   * @param now Clock, injectable for tests.
   */
  constructor(
    private readonly longRequestMs = 8000,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Tells the main document's load from a subframe's. A subframe document (an embed, an ad, a widget) keeps the page
   * busy for at most `subframeDocumentMs`: one that never loads must not hold every action for the full limit.
   */
  isMainDocument: (entry: NetworkEntry) => boolean = () => true;
  subframeDocumentMs = 3000;

  /** Applies one DevTools event. Ignores everything outside the Network domain. */
  observe(event: CdpEvent): void {
    if (!event.method.startsWith("Network.")) return;
    const params = event.params;
    const requestId = String(params.requestId ?? "");
    const key = `${event.sessionId}:${requestId}`;
    switch (event.method) {
      case "Network.requestWillBeSent": {
        const request = params.request as { method: string; url: string };
        const existing = this.entries.get(key);
        if (existing && params.redirectResponse) {
          if (!isWrite(existing)) {
            existing.url = request.url;
            existing.method = request.method;
            break;
          }
          // A write keeps its own entry, answered by the redirect: after "POST -> 303 -> GET" the browser reuses the
          // request id for the GET, and folding the two into one would hide that the page wrote anything.
          existing.state = "finished";
          existing.status = Number((params.redirectResponse as { status?: number }).status);
          existing.key = `${key}#${existing.seq}`;
          this.entries.delete(key);
          this.entries.set(existing.key, existing);
        }
        if (request.url.startsWith("data:") || request.url.startsWith("blob:")) return;
        const type = String(params.type ?? "Other");
        this.entries.set(key, {
          seq: ++this.seq,
          key,
          sessionId: event.sessionId,
          requestId,
          method: request.method,
          url: request.url,
          type,
          state: "pending",
          startedAt: this.now(),
          isDocument: type === "Document",
          ...(params.frameId ? { frameId: String(params.frameId) } : {}),
        });
        this.trim();
        break;
      }
      case "Network.responseReceived": {
        const entry = this.entries.get(key);
        if (entry) entry.status = Number((params.response as { status: number }).status);
        break;
      }
      case "Network.loadingFinished": {
        const entry = this.entries.get(key);
        if (entry) entry.state = "finished";
        break;
      }
      case "Network.loadingFailed": {
        const entry = this.entries.get(key);
        if (entry) {
          entry.state = "failed";
          entry.error = String(params.errorText ?? "failed");
        }
        break;
      }
      default:
        return;
    }
    for (const listener of this.listeners) listener();
  }

  /** The current position. Entries started after it are returned by since(). */
  mark(): number {
    return this.seq;
  }

  /** Entries started after a mark, oldest first. */
  since(mark: number): NetworkEntry[] {
    return [...this.entries.values()].filter((entry) => entry.seq > mark).sort((a, b) => a.seq - b.seq);
  }

  /** Requests that keep the page busy: pending, of a type that matters (see IDLE_TYPES), and younger than the long-request limit. */
  busy(since = 0): NetworkEntry[] {
    const now = this.now();
    return [...this.entries.values()].filter(
      (entry) =>
        entry.seq > since &&
        entry.state === "pending" &&
        !IDLE_TYPES.has(entry.type) &&
        now - entry.startedAt < (entry.isDocument && !this.isMainDocument(entry) ? this.subframeDocumentMs : this.longRequestMs),
    );
  }

  /** The most recent entries, newest last. `writes` keeps only state-changing requests. */
  list(options: { writes?: boolean; filter?: string; limit?: number } = {}): NetworkEntry[] {
    const all = [...this.entries.values()].sort((a, b) => a.seq - b.seq);
    const picked = all.filter((entry) => (!options.writes || isWrite(entry)) && (!options.filter || entry.url.includes(options.filter)));
    return picked.slice(-(options.limit ?? 50));
  }

  /** The newest entry for a request id (the same id appears in effects and lists). After a redirected write that is the page it led to. */
  find(requestId: string): NetworkEntry | undefined {
    return [...this.entries.values()].findLast((entry) => entry.requestId === requestId);
  }

  /** Forgets pending requests of a session that went away, so they do not keep the page busy. */
  dropSession(sessionId: string): void {
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId && entry.state === "pending") {
        entry.state = "failed";
        entry.error = "session closed";
      }
    }
    for (const listener of this.listeners) listener();
  }

  /** Subscribes to any change. Returns the unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private trim(): void {
    if (this.entries.size <= MAX_ENTRIES) return;
    const oldest = [...this.entries.values()].sort((a, b) => a.seq - b.seq).slice(0, this.entries.size - MAX_ENTRIES);
    for (const entry of oldest) if (entry.state !== "pending") this.entries.delete(entry.key);
  }
}

/** The wire form of an entry, as it appears in action effects. */
export function toRequestEffect(entry: NetworkEntry): RequestEffect {
  return {
    method: entry.method,
    url: entry.url,
    state: entry.state,
    ...(entry.status === undefined ? {} : { status: entry.status }),
    ...(entry.error === undefined ? {} : { error: entry.error }),
    requestId: entry.requestId,
    ...(entry.type === "Ping" ? { beacon: true as const } : {}),
  };
}
