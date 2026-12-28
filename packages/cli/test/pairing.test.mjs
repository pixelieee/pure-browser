// The extension's real service worker, installed and paired as `pure-browser extension` does it, against the real
// host over loopback sockets. Only the Chrome API is faked. The copy under test looks for hosts on ports of its own,
// so that no real pure-browser and no real extension on this machine can meet the test.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { pathToFileURL } from "node:url";
import { EXTENSION_ID, listenForExtension } from "@pure-browser/driver";
import { WebSocket, WebSocketServer } from "ws";
import { installExtension, pairingToken } from "../dist/index.js";

const PORTS = [47401, 47402];
const listeners = {};
const event = (name) => ({ addListener: (listener) => (listeners[name] = listener) });
/** What the worker did to tabs, in order. */
let calls = [];
let nextTab = 100;
let onDisconnected = () => undefined;

/** The part of the Chrome API the worker uses, over tabs that exist only here. Tab 1 is the user's. */
function fakeChrome(folder) {
  const did =
    (name, result = {}) =>
    async (...args) => {
      calls.push([name, ...args]);
      return result;
    };
  return {
    runtime: {
      getManifest: () => ({ version: "0.1.0" }),
      getURL: (path) => pathToFileURL(join(folder, path)).href,
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
      setTitle: async ({ title }) => (title === "Pure Browser: not connected" ? onDisconnected() : undefined),
    },
    alarms: { create: async () => {}, onAlarm: event("alarm") },
    tabGroups: { query: async () => [], update: async () => ({}) },
    tabs: {
      create: async () => ({ id: nextTab++, windowId: 1, active: false, groupId: -1 }),
      get: async (tabId) => ({ id: tabId, windowId: 1, active: false, groupId: -1 }),
      group: async () => 1,
      remove: did("remove"),
      onRemoved: event("removed"),
      onCreated: event("created"),
    },
    debugger: { attach: did("attach"), detach: did("detach"), sendCommand: did("send"), onEvent: event("event"), onDetach: event("detach") },
  };
}

describe("the paired extension", () => {
  let home;
  let token;
  const listen = (options) => listenForExtension({ ports: [PORTS[1]], token, ...options });
  /** Makes the worker look for a host now, as its alarm does. */
  const look = () => listeners.alarm({ name: "pure-browser-connect" });

  /** Ends a connection and waits until the worker has noticed; it looks for a new host only after that. */
  const disconnect = async (transport) => {
    const noticed = new Promise((resolve) => (onDisconnected = resolve));
    await transport.close();
    await noticed;
  };

  before(async () => {
    home = await mkdtemp(join(tmpdir(), "pure-browser-pair-"));
    const folder = await installExtension(home);
    token = await pairingToken(home);
    const wire = join(folder, "dist", "wire.js");
    const text = await readFile(wire, "utf8");
    const moved = text.replace(/EXTENSION_PORTS = \[.*\]/, `EXTENSION_PORTS = ${JSON.stringify(PORTS)}`);
    assert.notEqual(moved, text);
    await writeFile(wire, moved);
    globalThis.chrome = fakeChrome(folder);
    globalThis.fetch = async (url) => ({ json: async () => JSON.parse(await readFile(new URL(url), "utf8")) });
    globalThis.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url, { origin: `chrome-extension://${EXTENSION_ID}` });
      }
    };
    // The worker's own timers (retry, keep-alive) must not run by themselves.
    mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    await import(pathToFileURL(join(folder, "dist", "service-worker.js")).href);
  });
  after(async () => {
    mock.timers.reset();
    await rm(home, { recursive: true, force: true });
  });

  test("installing again keeps the token", async () => {
    assert.match(token, /^[0-9a-f]{64}$/);
    await installExtension(join(home, "other"));
    const other = await pairingToken(join(home, "other"));
    assert.notEqual(other, token);
    await installExtension(join(home, "other"));
    assert.equal(await pairingToken(join(home, "other")), other);
  });

  test("it does not say a word more to a program that cannot prove it holds the token, and finds the real host", async () => {
    // One impostor answers as pure-browser did before pairing. The other passes everything on to the real host.
    for (const impostor of ["welcome", "relay"]) {
      const listener = await listen();
      const heard = [];
      const server = new WebSocketServer({ host: "127.0.0.1", port: PORTS[0] });
      await new Promise((resolve) => server.once("listening", resolve));
      const hungUp = new Promise((resolve) =>
        server.on("connection", (socket) => {
          const upstream = new WebSocket(`ws://127.0.0.1:${PORTS[1]}/pure-browser/extension`, { origin: `chrome-extension://${EXTENSION_ID}` });
          socket.on("message", (data) => {
            heard.push(JSON.parse(String(data)).type);
            if (impostor === "welcome") return socket.send(JSON.stringify({ type: "welcome", token: "" }));
            const pass = () => upstream.send(String(data));
            if (upstream.readyState === WebSocket.OPEN) pass();
            else upstream.once("open", pass);
          });
          upstream.on("message", (data) => {
            if (impostor === "relay") socket.send(String(data));
          });
          socket.on("close", () => {
            upstream.terminate();
            resolve();
          });
        }),
      );
      const connecting = listener.next(5000);
      look();
      await hungUp;
      assert.deepEqual(heard, ["hello"], impostor);
      const transport = await connecting;
      const { targetId } = await transport.openPage("g");
      assert.match(targetId, /^tab-\d+$/);
      await disconnect(transport);
      await listener.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("it controls the tabs it opened and their popups, and refuses every other tab", async () => {
    const listener = await listen();
    const connecting = listener.next(5000);
    look();
    const transport = await connecting;
    calls = [];
    try {
      for (const attempt of [() => transport.adoptPage("tab-1"), () => transport.closePage("tab-1")])
        await assert.rejects(attempt(), /tab 1 was not opened by pure-browser/);
      assert.deepEqual(calls, []);

      const page = await transport.openPage("g");
      const tabId = Number(page.targetId.slice(4));
      const opened = [];
      transport.onPageOpened((target) => opened.push(target.targetId));
      // The events and tabs are as Chrome sends them. The user opens a tab, and follows a link from another program,
      // while the agent's tab is in front: Chrome names that as the opener.
      listeners.created({ id: 2, openerTabId: tabId, pendingUrl: "chrome://newtab/", url: "" });
      listeners.created({ id: 3, openerTabId: tabId, pendingUrl: "https://a.test/", url: "" });
      // The page of the agent's tab calls window.open while the user's tab 1 is in front; then a Ctrl+click on a link.
      listeners.event({ tabId }, "Page.windowOpen", { url: "https://a.test/pop", userGesture: true });
      listeners.created({ id: 5, openerTabId: tabId, pendingUrl: "chrome://newtab/", url: "" });
      listeners.created({ id: 4, openerTabId: 1, url: "" });
      listeners.event({ tabId }, "Page.frameRequestedNavigation", { url: "https://a.test/link", disposition: "newTab" });
      listeners.created({ id: 6, openerTabId: 1, pendingUrl: "https://a.test/link", url: "" });
      // Each request stands for one tab, and one in the same tab for none.
      listeners.event({ tabId }, "Page.frameRequestedNavigation", { url: "https://a.test/here", disposition: "currentTab" });
      listeners.created({ id: 7, openerTabId: tabId, pendingUrl: "https://a.test/here", url: "" });
      listeners.created({ id: 8, openerTabId: tabId, url: "" });
      for (const id of [2, 3, 5, 7, 8]) await assert.rejects(transport.adoptPage(`tab-${id}`), /was not opened by pure-browser/);
      await transport.adoptPage("tab-4");
      assert.deepEqual(opened, ["tab-4", "tab-6"]);

      // Cancel on Chrome's debugging bar takes the tab back for good.
      listeners.detach({ tabId: 4 }, "canceled_by_user");
      await assert.rejects(transport.adoptPage("tab-4"), /was not opened by pure-browser/);
      await transport.closePage(page.targetId);
      assert.deepEqual(
        calls.map(([name, target]) => [name, target.tabId ?? target]),
        [
          ["attach", tabId],
          ["attach", 4],
          ["remove", tabId],
        ],
      );
    } finally {
      await disconnect(transport);
      await listener.close();
    }
  });
});
