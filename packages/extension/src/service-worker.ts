// The webhand relay. It connects out to a webhand host on loopback, opens tabs in a named tab group when asked,
// attaches chrome.debugger only to those tabs (and popups they open), and forwards protocol commands and events.
// It holds no browser logic. When the host goes away it detaches from every tab, so nothing stays under control.
import type { ExtensionEvent, ExtensionReply, ExtensionTab, HelloMessage, HostRequest } from "@webhand/protocol";
import { EXTENSION_PATH, EXTENSION_PORTS, WIRE_PROTOCOL } from "./wire.js";

let socket: WebSocket | undefined;
let connecting = false;
let keepAlive: ReturnType<typeof setInterval> | undefined;
/** Tabs this relay has attached the debugger to on behalf of the connected host. */
const attached = new Set<number>();

function emit(event: ExtensionEvent): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
}

async function setStatus(connected: boolean): Promise<void> {
  await chrome.action.setBadgeText({ text: connected ? "on" : "" });
  await chrome.action.setBadgeBackgroundColor({ color: "#1a73e8" });
  await chrome.action.setTitle({ title: connected ? `Webhand: connected, ${attached.size} tab(s) under control` : "Webhand: not connected" });
}

/** Tries each host port once. Resolves when a host accepted the hello, or when none did. */
async function connect(): Promise<void> {
  if (connecting || socket) return;
  connecting = true;
  try {
    for (const port of EXTENSION_PORTS) {
      const accepted = await tryPort(port);
      if (accepted) return;
    }
    // No host yet. Retry soon while the worker is awake; the alarm covers the time after it sleeps.
    setTimeout(() => void connect(), 2000);
  } finally {
    connecting = false;
  }
}

function tryPort(port: number): Promise<boolean> {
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
    candidate.onopen = () => {
      const hello: HelloMessage = {
        type: "hello",
        protocol: WIRE_PROTOCOL,
        extensionVersion: chrome.runtime.getManifest().version,
        userAgent: navigator.userAgent,
      };
      candidate.send(JSON.stringify(hello));
    };
    candidate.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { type?: string };
      if (message.type === "welcome") {
        clearTimeout(timer);
        adopt(candidate);
        done(true);
      } else if (message.type === "rejected") {
        clearTimeout(timer);
        candidate.close();
        done(false);
      }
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

async function handle(request: HostRequest): Promise<unknown> {
  switch (request.method) {
    case "tab.create": {
      const tab = await chrome.tabs.create({ url: request.params.url, active: request.params.active });
      if (tab.id === undefined) throw new Error("Chrome did not return a tab id");
      const existing = await groupFor(request.params.group, tab.windowId);
      const groupId = await chrome.tabs.group({ tabIds: [tab.id], ...(existing === undefined ? {} : { groupId: existing }) });
      if (existing === undefined) await chrome.tabGroups.update(groupId, { title: request.params.group, color: "blue" });
      return { tabId: tab.id };
    }
    case "tab.close":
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
      if (!attached.has(request.params.tabId)) {
        await chrome.debugger.attach({ tabId: request.params.tabId }, "1.3");
        attached.add(request.params.tabId);
        void setStatus(true);
      }
      return {};
    case "tab.detach":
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
  emit({ type: "cdp_event", tabId: source.tabId, ...(source.sessionId ? { sessionId: source.sessionId } : {}), method, params: params ?? {} });
});

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined || !attached.delete(source.tabId)) return;
  emit({ type: "detached", tabId: source.tabId, reason });
  void setStatus(socket !== undefined);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (!attached.delete(tabId)) return;
  emit({ type: "tab_removed", tabId });
  void setStatus(socket !== undefined);
});

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.id === undefined || tab.openerTabId === undefined || !attached.has(tab.openerTabId)) return;
  const tabId = tab.id;
  void chrome.tabs
    .get(tab.openerTabId)
    .then((opener) => (opener.groupId >= 0 ? chrome.tabs.group({ tabIds: [tabId], groupId: opener.groupId }) : undefined))
    .catch(() => undefined);
  emit({ type: "tab_opened", tabId, openerTabId: tab.openerTabId, url: tab.pendingUrl ?? tab.url ?? "" });
});

// Retry the host every 30 seconds (the shortest alarm period), plus once at start-up.
void chrome.alarms.create("webhand-connect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "webhand-connect") void connect();
});
void setStatus(false);
void connect();
