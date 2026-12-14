// The Transport port: the only way the driver reaches a browser. Two adapters implement it: CdpTransport (a direct
// DevTools WebSocket, for a Chrome that webhand launched or any --remote-debugging-port endpoint) and
// ExtensionTransport (the webhand extension relaying chrome.debugger inside the user's own Chrome). Everything above
// this file is written once and runs on both.

/** A DevTools protocol event, tagged with the session it came from. */
export interface CdpEvent {
  sessionId: string;
  method: string;
  params: Record<string, unknown>;
}

/** A page target the transport opened or adopted, with the flat session attached to it. */
export interface PageTarget {
  targetId: string;
  /** Root session of the page. Child sessions (out-of-process iframes) arrive as Target.attachedToTarget events. */
  sessionId: string;
}

/** A page some other page opened (window.open, target=_blank), reported before anyone attaches to it. */
export interface OpenedTarget {
  targetId: string;
  openerTargetId: string;
  url: string;
}

/** A connection to one browser. Implementations own their socket and must reject pending calls when it closes. */
export interface Transport {
  /** "cdp" or "extension", for diagnostics. */
  readonly kind: "cdp" | "extension";
  /** Opens a tab at about:blank in the given task group and attaches a session to it. */
  openPage(group: string): Promise<PageTarget>;
  /** Attaches to a page that exists already (a popup reported by onPageOpened). */
  adoptPage(targetId: string): Promise<PageTarget>;
  /** Closes a tab this transport opened or adopted. */
  closePage(targetId: string): Promise<void>;
  /**
   * Sends one protocol command on a session and resolves with its result. Rejects with TransportError when the
   * browser answers with an error ("protocol") or the connection or session goes away first ("closed").
   */
  send<T = unknown>(sessionId: string, method: string, params?: Record<string, unknown>): Promise<T>;
  /** Subscribes to every event on every session. Returns the unsubscribe function. */
  onEvent(listener: (event: CdpEvent) => void): () => void;
  /** Subscribes to pages opened by other pages. */
  onPageOpened(listener: (target: OpenedTarget) => void): () => void;
  /** Subscribes to pages that went away (tab closed, debugger detached, browser gone). */
  onPageGone(listener: (targetId: string, reason: string) => void): () => void;
  /** True once the connection has ended, from either side. */
  isClosed(): boolean;
  /** Closes the connection. Pending calls reject with a "closed" TransportError. */
  close(): Promise<void>;
}

/**
 * Why a transport call failed. "protocol": the browser rejected the command, so it did not run.
 * "closed": the connection or the session ended before an answer came, so the command may or may not have run.
 */
export class TransportError extends Error {
  constructor(
    readonly reason: "protocol" | "closed",
    message: string,
    /** The DevTools error code, for "protocol" errors. */
    readonly protocolCode?: number,
  ) {
    super(message);
    this.name = "TransportError";
  }
}
