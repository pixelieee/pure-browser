// The wire format between the host (daemon) and the browser extension. The extension is a thin relay: it attaches
// chrome.debugger to the tabs a host owns, forwards protocol commands and events, and manages tabs and tab groups.
// All browser logic lives on the host. Messages are JSON text frames on one WebSocket.
//
// Any program on the machine can listen on these ports or connect to them, so both ends prove that they hold the
// pairing token before anything else is said: hello (nonce), welcome (nonce, proof), proof. The token never travels.

/** Bump on any incompatible change. The host refuses an extension with another major version. */
export const WIRE_PROTOCOL = 3;

/** Ports the host may listen on for the extension, tried in order. The extension probes the same list. */
export const EXTENSION_PORTS: readonly number[] = Object.freeze([47290, 47291, 47292, 47293, 47294, 47295, 47296, 47297]);

/** The WebSocket path the extension connects to. */
export const EXTENSION_PATH = "/pure-browser/extension";

/** First message from the extension after the socket opens. */
export interface HelloMessage {
  type: "hello";
  protocol: number;
  extensionVersion: string;
  userAgent: string;
  /** Random, new for every connection. */
  nonce: string;
}

/** The host's answer to `hello`: its own nonce and its proof (see proofText), or why it will not talk. */
export type WelcomeMessage = { type: "welcome"; nonce: string; proof: string } | { type: "rejected"; reason: string };

/** The extension's proof, once the host's held. Requests may follow. */
export interface ProofMessage {
  type: "proof";
  proof: string;
}

/**
 * What a side signs to prove that it holds the pairing token: hex(HMAC-SHA-256(token, proofText(...))). The side keeps a
 * proof from being sent back to its maker. The port, the one the host listens on and the one the extension dialled,
 * keeps a program on another port from passing the messages on to the real host and taking its place.
 */
export function proofText(side: "host" | "extension", port: number, extensionNonce: string, hostNonce: string): string {
  return `pure-browser ${WIRE_PROTOCOL} ${side} ${port} ${extensionNonce} ${hostNonce}`;
}

/** A request from the host. `id` is unique per connection. */
export type HostRequest = { id: number } & (
  | { method: "tab.create"; params: { url: string; group: string; active: boolean } }
  | { method: "tab.close"; params: { tabId: number } }
  | { method: "tab.list"; params: { group: string } }
  | { method: "tab.attach"; params: { tabId: number } }
  | { method: "tab.detach"; params: { tabId: number } }
  | { method: "cdp"; params: { tabId: number; sessionId?: string; method: string; params?: Record<string, unknown> } }
);

/** The extension's reply to a host request. */
export type ExtensionReply = { id: number; result: unknown } | { id: number; error: { message: string; code?: string } };

/** A tab as the extension reports it. */
export interface ExtensionTab {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
}

/** An unsolicited message from the extension. */
export type ExtensionEvent =
  | { type: "cdp_event"; tabId: number; sessionId?: string; method: string; params: Record<string, unknown> }
  | { type: "detached"; tabId: number; reason: string }
  | { type: "tab_removed"; tabId: number }
  /** A tab opened by an attached tab (window.open, target=_blank). */
  | { type: "tab_opened"; tabId: number; openerTabId: number; url: string }
  /** Keep-alive from the extension service worker; the host ignores it. */
  | { type: "ping" };
