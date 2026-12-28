// The host side of the extension transport, with a fake extension: origin check, hello, request routing, events.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, test } from "node:test";
import { WebSocket } from "ws";
import { WIRE_PROTOCOL, proofText } from "@pure-browser/protocol";
import { EXTENSION_ID, listenForExtension } from "../dist/index.js";

const PORT = 47391;
const TOKEN = "a pairing token of at least 32 characters";
const listen = (options = {}) => listenForExtension({ ports: [PORT], token: TOKEN, ...options });
const prove = (token, ...what) =>
  createHmac("sha256", token)
    .update(proofText(...what))
    .digest("hex");

/** Connects as the extension would, and proves that it holds `token`. Resolves with the socket and the host's answer to hello. */
function fakeExtension({ origin = `chrome-extension://${EXTENSION_ID}`, protocol = WIRE_PROTOCOL, token = TOKEN } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${PORT}/pure-browser/extension`, { origin });
    socket.once("error", reject);
    socket.once("unexpected-response", (_, response) => reject(new Error(`HTTP ${response.statusCode}`)));
    socket.once("open", () => socket.send(JSON.stringify({ type: "hello", protocol, extensionVersion: "0.1.0", userAgent: "test", nonce: "e" })));
    socket.once("message", (data) => {
      const answer = JSON.parse(String(data));
      if (answer.type === "welcome") socket.send(JSON.stringify({ type: "proof", proof: prove(token, "extension", PORT, "e", answer.nonce) }));
      resolve({ socket, answer });
    });
  });
}

/** Answers host requests with `handler(request)`. */
function serve(socket, handler) {
  const requests = [];
  socket.on("message", (data) => {
    const request = JSON.parse(String(data));
    requests.push(request);
    socket.send(JSON.stringify({ id: request.id, ...handler(request) }));
  });
  return requests;
}

describe("ExtensionTransport", () => {
  test("refuses a socket from any other origin", async () => {
    const listener = await listen();
    try {
      await assert.rejects(fakeExtension({ origin: "https://evil.test" }), /HTTP 401/);
    } finally {
      await listener.close();
    }
  });

  test("rejects another wire protocol version", async () => {
    const listener = await listen();
    try {
      const { answer } = await fakeExtension({ protocol: 1 });
      assert.equal(answer.type, "rejected");
      await assert.rejects(listener.next(1), /was not accepted: it speaks protocol 1.*pure-browser extension/);
    } finally {
      await listener.close();
    }
  });

  test("proves that it holds the pairing token, and accepts nobody who does not", async () => {
    const listener = await listen();
    try {
      const { socket, answer } = await fakeExtension({ token: "another token" });
      assert.equal(answer.proof, prove(TOKEN, "host", PORT, "e", answer.nonce));
      const next = await new Promise((resolve) => socket.once("message", (data) => resolve(JSON.parse(String(data)))));
      assert.equal(next.type, "rejected");
      await assert.rejects(listener.next(1), (error) => error.code === "NOT_CONNECTED" && /does not hold the pairing token/.test(error.message));
    } finally {
      await listener.close();
    }
  });

  test("opens a tab, routes commands to it and reports its removal", async () => {
    const listener = await listen();
    try {
      const connecting = listener.next(2000);
      const { socket, answer } = await fakeExtension();
      assert.equal(answer.type, "welcome");
      const transport = await connecting;
      const requests = serve(socket, (request) => {
        if (request.method === "tab.create") return { result: { tabId: 7 } };
        if (request.method === "cdp" && request.params.method === "Runtime.evaluate") return { result: { result: { value: 2 } } };
        if (request.method === "cdp") return { error: { message: "tab 7 is not attached", code: "detached" } };
        return { result: {} };
      });
      const page = await transport.openPage("agent tabs");
      assert.deepEqual(page, { targetId: "tab-7", sessionId: "tab-7" });
      assert.deepEqual(await transport.send("tab-7", "Runtime.evaluate", { expression: "1+1" }), { result: { value: 2 } });
      assert.deepEqual(
        requests.map((request) => request.method),
        ["tab.create", "tab.attach", "cdp"],
      );
      assert.deepEqual(requests[0].params, { url: "about:blank", group: "agent tabs", active: false });

      await transport.releasePage("tab-7");
      assert.equal(requests.at(-1).method, "tab.detach");
      await assert.rejects(transport.send("tab-7", "Page.reload"), (error) => error.reason === "closed");
      await transport.adoptPage("tab-7");

      const gone = new Promise((resolve) => transport.onPageGone((targetId, reason) => resolve([targetId, reason])));
      socket.send(JSON.stringify({ type: "tab_removed", tabId: 7 }));
      assert.deepEqual(await gone, ["tab-7", "the tab was closed"]);
      await assert.rejects(transport.send("tab-7", "Page.reload"), (error) => error.reason === "closed");
      await transport.close();
    } finally {
      await listener.close();
    }
  });

  test("a call the extension never answers times out", async () => {
    const listener = await listen({ callMs: 50 });
    try {
      const connecting = listener.next(2000);
      const { socket } = await fakeExtension();
      const transport = await connecting;
      const heard = [];
      socket.on("message", (data) => heard.push(JSON.parse(String(data)).method));
      await assert.rejects(transport.openPage("g"), (error) => error.reason === "timeout" && /tab\.create/.test(error.message));
      assert.deepEqual(heard, ["tab.create"]);
      await transport.close();
    } finally {
      await listener.close();
    }
  });

  test("child sessions are routed to their tab, and their events carry their session id", async () => {
    const listener = await listen();
    try {
      const connecting = listener.next(2000);
      const { socket } = await fakeExtension();
      const transport = await connecting;
      const requests = serve(socket, (request) => (request.method === "tab.create" ? { result: { tabId: 3 } } : { result: {} }));
      await transport.openPage("g");
      const events = [];
      transport.onEvent((event) => events.push(event));
      socket.send(
        JSON.stringify({
          type: "cdp_event",
          tabId: 3,
          method: "Target.attachedToTarget",
          params: { sessionId: "CHILD", targetInfo: { type: "iframe" } },
        }),
      );
      socket.send(JSON.stringify({ type: "cdp_event", tabId: 3, sessionId: "CHILD", method: "Network.requestWillBeSent", params: {} }));
      // Events cross a real socket: wait for both before using the child session they announce.
      for (let tries = 0; events.length < 2 && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 10));
      await transport.send("CHILD", "DOM.enable");
      assert.deepEqual(requests.at(-1).params, { tabId: 3, sessionId: "CHILD", method: "DOM.enable", params: {} });
      assert.deepEqual(
        events.map((event) => [event.sessionId, event.method]),
        [
          ["tab-3", "Target.attachedToTarget"],
          ["CHILD", "Network.requestWillBeSent"],
        ],
      );
      await transport.close();
    } finally {
      await listener.close();
    }
  });
});
