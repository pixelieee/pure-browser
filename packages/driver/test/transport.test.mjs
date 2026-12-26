// CdpTransport over a fake socket: replies, protocol errors, detach and close.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CALL_MS, CdpTransport, TransportError } from "../dist/index.js";

class FakeSocket extends EventTarget {
  sent = [];
  send(text) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.dispatchEvent(new Event("close"));
  }
  receive(message) {
    const event = new Event("message");
    event.data = JSON.stringify(message);
    this.dispatchEvent(event);
  }
}

describe("CdpTransport", () => {
  test("resolves a reply and routes the session id", async () => {
    const socket = new FakeSocket();
    const transport = new CdpTransport(socket);
    const pending = transport.send("S1", "Runtime.evaluate", { expression: "1" });
    assert.deepEqual(socket.sent[0], { id: 1, method: "Runtime.evaluate", params: { expression: "1" }, sessionId: "S1" });
    socket.receive({ id: 1, result: { value: 1 } });
    assert.deepEqual(await pending, { value: 1 });
  });

  test("a protocol error is a protocol TransportError with its code", async () => {
    const socket = new FakeSocket();
    const transport = new CdpTransport(socket);
    const pending = transport.send("", "DOM.resolveNode", {});
    socket.receive({ id: 1, error: { code: -32000, message: "No node" } });
    await assert.rejects(pending, (error) => error instanceof TransportError && error.reason === "protocol" && error.protocolCode === -32000);
  });

  test("a detached session rejects only its own calls, as closed", async () => {
    const socket = new FakeSocket();
    const transport = new CdpTransport(socket);
    const gone = [];
    transport.onPageGone((targetId, reason) => gone.push([targetId, reason]));
    const adopted = transport.adoptPage("T1");
    socket.receive({ id: 1, result: { sessionId: "S1" } });
    await adopted;
    const onPage = transport.send("S1", "Page.reload");
    const other = transport.send("S2", "Page.reload");
    socket.receive({ method: "Target.detachedFromTarget", params: { sessionId: "S1" } });
    await assert.rejects(onPage, (error) => error.reason === "closed");
    assert.deepEqual(gone, [["T1", "the debugger detached"]]);
    socket.receive({ id: 3, result: {} });
    assert.deepEqual(await other, {});
  });

  test("popups are reported with their opener", () => {
    const socket = new FakeSocket();
    const transport = new CdpTransport(socket);
    const opened = [];
    transport.onPageOpened((target) => opened.push(target));
    socket.receive({
      method: "Target.targetCreated",
      params: { targetInfo: { targetId: "T2", type: "page", url: "https://a.test/help", openerId: "T1" } },
    });
    socket.receive({ method: "Target.targetCreated", params: { targetInfo: { targetId: "T3", type: "page", url: "about:blank" } } });
    assert.deepEqual(opened, [{ targetId: "T2", openerTargetId: "T1", url: "https://a.test/help" }]);
  });

  test("a call without an answer times out, is sent once, and a late answer is ignored", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const socket = new FakeSocket();
    const transport = new CdpTransport(socket);
    const slow = transport.send("S1", "Input.dispatchMouseEvent");
    const slower = transport.send("S1", "Page.navigate", {}, CALL_MS + 5000);
    t.mock.timers.tick(CALL_MS);
    await assert.rejects(slow, (error) => error.reason === "timeout" && /Input\.dispatchMouseEvent within 15 s/.test(error.message));
    socket.receive({ id: 1, result: {} });
    socket.receive({ id: 2, result: { frameId: "F" } });
    assert.deepEqual(await slower, { frameId: "F" });
    t.mock.timers.tick(CALL_MS);
    assert.equal(socket.sent.length, 2);
  });

  test("closing rejects everything pending and refuses new calls", async () => {
    const socket = new FakeSocket();
    const transport = new CdpTransport(socket);
    const pending = transport.send("", "Browser.getVersion");
    await transport.close();
    await assert.rejects(pending, (error) => error.reason === "closed");
    await assert.rejects(transport.send("", "Browser.getVersion"), (error) => error.reason === "closed");
    assert.equal(transport.isClosed(), true);
  });
});
