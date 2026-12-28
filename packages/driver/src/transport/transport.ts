// The Transport port: the only way the driver reaches a browser. Two adapters here implement it: CdpTransport (a direct
// DevTools WebSocket, for a Chrome that pure-browser launched or any --remote-debugging-port endpoint) and
// ExtensionTransport (the pure-browser extension relaying chrome.debugger inside the user's own Chrome). A program with
// a browser of its own can bring another one (`kind: "transport"` in connect.ts). Everything above this file is written
// once and runs on all of them, so it takes the ids of targets and sessions as they are.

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
  /** Opens a tab at about:blank in the given task group and attaches a session to it. */
  openPage(group: string): Promise<PageTarget>;
  /** Attaches to a page that exists already: a popup reported by onPageOpened, or a tab that is lent to the session. */
  adoptPage(targetId: string): Promise<PageTarget>;
  /** Closes a tab this transport opened or adopted. */
  closePage(targetId: string): Promise<void>;
  /** Ends the session on a tab and leaves the tab open. */
  releasePage(targetId: string): Promise<void>;
  /**
   * Sends one protocol command on a session, once, and resolves with its result. Rejects with TransportError when the
   * browser answers with an error ("protocol"), the connection or session goes away first ("closed"), or no answer
   * comes within `timeoutMs` ("timeout", default CALL_MS).
   */
  send<T = unknown>(sessionId: string, method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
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

/** How long a call may take unless it says otherwise. A page answers in milliseconds, unless a script holds it. */
export const CALL_MS = 15_000;

/** The two ends of a call's promise. */
export interface Settlers {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** Puts a time limit on a call. `forget` drops the call, so that a late answer finds nothing to settle. */
export function limited(ends: Settlers, what: string, ms: number, forget: () => void): Settlers {
  const timer = setTimeout(() => {
    forget();
    ends.reject(new TransportError("timeout", `the browser did not answer ${what} within ${ms / 1000} s`));
  }, ms);
  return {
    resolve: (value) => {
      clearTimeout(timer);
      ends.resolve(value);
    },
    reject: (error) => {
      clearTimeout(timer);
      ends.reject(error);
    },
  };
}

/**
 * Why a transport call failed. "protocol": the browser rejected the command, so it did not run.
 * "closed": the connection or the session ended before an answer came, so the command may or may not have run.
 * "timeout": no answer came in time; the command may still run.
 */
export class TransportError extends Error {
  constructor(
    readonly reason: "protocol" | "closed" | "timeout",
    message: string,
    /** The DevTools error code, for "protocol" errors. */
    readonly protocolCode?: number,
  ) {
    super(message);
    this.name = "TransportError";
  }
}
