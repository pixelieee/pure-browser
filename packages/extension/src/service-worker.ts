// The pure-browser relay. It connects out to the pure-browser host on loopback that holds its pairing token, opens
// tabs in a named tab group when asked, attaches chrome.debugger only to those tabs (and popups they open), and
// forwards protocol commands and events. It holds no browser logic. When the host goes away it detaches from every
// tab, so nothing stays under control.
import type { ExtensionEvent, ExtensionReply, ExtensionTab, HelloMessage, HostRequest, ProofMessage, WelcomeMessage } from "@pure-browser/protocol";
import { EXTENSION_PATH, EXTENSION_PORTS, WIRE_PROTOCOL, proofText } from "./wire.js";

let socket: WebSocket | undefined;
let connecting = false;
let keepAlive: ReturnType<typeof setInterval> | undefined;
/** Tabs the connected host may control: those it created, and popups opened by one of them. The relay refuses any other. */
const given = new Set<number>();
/** The given tabs that have the debugger attached. */
const attached = new Set<number>();

function emit(event: ExtensionEvent): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
}

/** The key made from the pairing token, or undefined when this copy of the extension was not made by `pure-browser extension`. */
async function pairingKey(): Promise<CryptoKey | undefined> {
  try {
    const { token } = (await (await fetch(chrome.runtime.getURL("pairing.json"))).json()) as { token?: unknown };
    if (typeof token !== "string" || token.length < 32) return undefined;
    const algorithm = { name: "HMAC", hash: "SHA-256" };
    return await crypto.subtle.importKey("raw", new TextEncoder().encode(token), algorithm, false, ["sign", "verify"]);
  } catch {
    return undefined;
  }
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string) => Uint8Array.from(text.match(/[0-9a-f]{2}/g) ?? [], (pair) => Number.parseInt(pair, 16));

async function setStatus(connected: boolean): Promise<void> {
  await chrome.action.setBadgeText({ text: connected ? "on" : "" });
  await chrome.action.setBadgeBackgroundColor({ color: "#1a73e8" });
  await chrome.action.setTitle({
    title: connected ? `Pure Browser: connected, ${attached.size} tab(s) under control` : "Pure Browser: not connected",
  });
}

/** Tries each host port once. Resolves when a host accepted the hello, or when none did. */
async function connect(): Promise<void> {
  if (connecting || socket) return;
  connecting = true;
  try {
    const key = await pairingKey();
    if (!key) {
      await chrome.action.setTitle({ title: "Pure Browser: not paired. Run `pure-browser extension` and load the folder it prints." });
      return;
    }
    for (const port of EXTENSION_PORTS) {
      const accepted = await tryPort(port, key);
      if (accepted) return;
    }
    // No host yet. Retry soon while the worker is awake; the alarm covers the time after it sleeps.
    setTimeout(() => void connect(), 2000);
  } finally {
    connecting = false;
  }
}

/** Offers the relay to whoever listens on a port. Only a host that proves it holds the pairing token gets it. */
function tryPort(port: number, key: CryptoKey): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let candidate: WebSocket;
    try {
      candidate = new WebSocket(`ws://127.0.0.1:${port}${EXTENSION_PATH}`);
    } catch {
      return done(false);
    }
    const timer = setTimeout(() => {
      candidate.close();
      done(false);
    }, 1500);
    candidate.onerror = () => {
      clearTimeout(timer);
      done(false);
    };
    candidate.onclose = () => {
      clearTimeout(timer);
      done(false);
    };
    const nonce = toHex(crypto.getRandomValues(new Uint8Array(16)));
    candidate.onopen = () => {
      const hello: HelloMessage = {
        type: "hello",
        protocol: WIRE_PROTOCOL,
        extensionVersion: chrome.runtime.getManifest().version,
        userAgent: navigator.userAgent,
        nonce,
      };
      candidate.send(JSON.stringify(hello));
    };
    const answer = async (message: WelcomeMessage): Promise<boolean> => {
      if (message.type !== "welcome") return false;
      const text = (side: "host" | "extension") => new TextEncoder().encode(proofText(side, port, nonce, String(message.nonce)));
      if (!(await crypto.subtle.verify("HMAC", key, fromHex(String(message.proof)), text("host")))) return false;
      const proof: ProofMessage = { type: "proof", proof: toHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, text("extension")))) };
      if (settled || candidate.readyState !== WebSocket.OPEN) return false;
      candidate.send(JSON.stringify(proof));
      return true;
    };
    candidate.onmessage = (event) => {
      candidate.onmessage = null; // One answer. The next message is a request, and adopt() listens for those.
      Promise.resolve()
        .then(() => answer(JSON.parse(String(event.data)) as WelcomeMessage))
        .catch(() => false)
        .then((proven) => {
          clearTimeout(timer);
          if (proven) adopt(candidate);
          else candidate.close();
          done(proven);
        });
    };
  });
}

function adopt(connected: WebSocket): void {
  socket = connected;
  void setStatus(true);
  // Socket traffic keeps the service worker alive while a host is connected.
  keepAlive = setInterval(() => emit({ type: "ping" }), 20_000);
  connected.onmessage = (event) => void onRequest(JSON.parse(String(event.data)) as HostRequest);
  connected.onclose = () => void onHostGone();
  connected.onerror = () => connected.close();
}

async function onHostGone(): Promise<void> {
  socket = undefined;
  clearInterval(keepAlive);
  given.clear();
  asked = [];
  for (const tabId of [...attached]) await chrome.debugger.detach({ tabId }).catch(() => undefined);
  attached.clear();
  await setStatus(false);
}

async function onRequest(request: HostRequest): Promise<void> {
  let reply: ExtensionReply;
  try {
    reply = { id: request.id, result: await handle(request) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = /no tab with id|no tab with given id/i.test(message) ? "no_tab" : /not attached|detached/i.test(message) ? "detached" : undefined;
    reply = { id: request.id, error: { message, ...(code ? { code } : {}) } };
  }
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(reply));
}

async function groupFor(title: string, windowId: number): Promise<number | undefined> {
  const [group] = await chrome.tabGroups.query({ title, windowId });
  return group?.id;
}

/** Throws unless the host was given the tab. The user's other tabs are none of its business. */
function requireGiven(tabId: number): void {
  if (!given.has(tabId)) throw new Error(`tab ${tabId} was not opened by pure-browser`);
}

async function handle(request: HostRequest): Promise<unknown> {
  switch (request.method) {
    case "tab.create": {
      const tab = await chrome.tabs.create({ url: request.params.url, active: request.params.active });
      if (tab.id === undefined) throw new Error("Chrome did not return a tab id");
      given.add(tab.id);
      const existing = await groupFor(request.params.group, tab.windowId);
      const groupId = await chrome.tabs.group({ tabIds: [tab.id], ...(existing === undefined ? {} : { groupId: existing }) });
      if (existing === undefined) await chrome.tabGroups.update(groupId, { title: request.params.group, color: "blue" });
      return { tabId: tab.id };
    }
    case "tab.close":
      requireGiven(request.params.tabId);
      attached.delete(request.params.tabId);
      await chrome.tabs.remove(request.params.tabId);
      return {};
    case "tab.list": {
      const tabs: ExtensionTab[] = [];
      for (const tabId of attached) {
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        if (tab) tabs.push({ tabId, url: tab.url ?? "", title: tab.title ?? "", active: tab.active });
      }
      return tabs;
    }
    case "tab.attach":
      requireGiven(request.params.tabId);
      if (!attached.has(request.params.tabId)) {
        await chrome.debugger.attach({ tabId: request.params.tabId }, "1.3");
        attached.add(request.params.tabId);
        void setStatus(true);
      }
      return {};
    case "tab.detach":
      requireGiven(request.params.tabId);
      attached.delete(request.params.tabId);
      await chrome.debugger.detach({ tabId: request.params.tabId }).catch(() => undefined);
      return {};
    case "cdp": {
      const { tabId, sessionId, method, params } = request.params;
      if (!attached.has(tabId)) throw new Error(`tab ${tabId} is not attached`);
      return await chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : { tabId }, method, params ?? {});
    }
    default:
      throw new Error(`unknown method ${(request as { method: string }).method}`);
  }
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined || !attached.has(source.tabId)) return;
  noteAsk(source.tabId, method, params);
  emit({ type: "cdp_event", tabId: source.tabId, ...(source.sessionId ? { sessionId: source.sessionId } : {}), method, params: params ?? {} });
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined || !attached.delete(source.tabId)) return;
  // The user pressed Cancel on Chrome's debugging bar: the tab is theirs now, and stays theirs.
  if (reason === "canceled_by_user") given.delete(source.tabId);
  emit({ type: "detached", tabId: source.tabId, reason });
  void setStatus(socket !== undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  given.delete(tabId);
  if (!attached.delete(tabId)) return;
  emit({ type: "tab_removed", tabId });
  void setStatus(socket !== undefined);
});

/** A new tab or window that the page of an attached tab has just asked for. */
interface Ask {
  openerTabId: number;
  url: string;
  /** window.open and target=_blank: Chrome creates the tab first, without an address, and loads the page into it. */
  blank: boolean;
  at: number;
}
let asked: Ask[] = [];
/** Chrome creates the tab some milliseconds after the page asked, up to a few hundred on a busy machine. */
const ASK_MS = 1000;

/** Notes from the DevTools events of an attached tab that its page opens another one. */
function noteAsk(openerTabId: number, method: string, params: Record<string, unknown> = {}): void {
  // Without a user gesture Chrome's popup blocker steps in, and no tab follows.
  const blank = method === "Page.windowOpen" && params.userGesture === true;
  const link = method === "Page.frameRequestedNavigation" && /^new/.test(String(params.disposition));
  if (blank || link) asked.push({ openerTabId, url: String(params.url), blank, at: Date.now() });
}

chrome.tabs.onCreated.addListener((tab) => {
  // openerTabId does not say which page opened a tab: Chrome sets it to the tab in front, also for a tab that the user
  // opens beside an agent's tab, and an agent's tab is seldom in front. So the page must have asked for this one.
  const address = tab.pendingUrl || tab.url || "";
  asked = asked.filter((ask) => Date.now() - ask.at <= ASK_MS);
  const ask = asked.find((one) => one.url === address || (one.blank && address === ""));
  if (tab.id === undefined || !ask) return;
  asked = asked.filter((one) => one !== ask);
  const tabId = tab.id;
  given.add(tabId);
  void chrome.tabs
    .get(ask.openerTabId)
    .then((opener) => (opener.groupId >= 0 ? chrome.tabs.group({ tabIds: [tabId], groupId: opener.groupId }) : undefined))
    .catch(() => undefined);
  emit({ type: "tab_opened", tabId, openerTabId: ask.openerTabId, url: address || ask.url });
});

// Retry the host every 30 seconds (the shortest alarm period), plus once at start-up.
void chrome.alarms.create("pure-browser-connect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "pure-browser-connect") void connect();
});
void setStatus(false);
void connect();
