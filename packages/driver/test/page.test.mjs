// Page over a fake transport: what it does with events that are hard to produce on purpose in a real browser.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Page } from "../dist/index.js";

/** A transport that answers every command at once, and lets the test emit events. */
function fakeTransport() {
  const listeners = new Set();
  return {
    kind: "cdp",
    send: async (_session, method) =>
      method === "Page.getFrameTree" ? { frameTree: { frame: { id: "F", url: "https://a.test/", loaderId: "L" } } } : {},
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (sessionId, method, params) => {
      for (const listener of listeners) listener({ sessionId, method, params });
    },
  };
}

describe("Page", () => {
  test("a new document in an out-of-process frame makes the frame's refs stale, and no others", async () => {
    const transport = fakeTransport();
    const page = await Page.attach("p1", transport, { targetId: "T", sessionId: "S" });
    transport.emit("S", "Target.attachedToTarget", { sessionId: "CHILD", targetInfo: { targetId: "C", type: "iframe" } });
    const main = page.refs.refFor("S", 5);
    const framed = page.refs.refFor("CHILD", 5);
    transport.emit("CHILD", "Page.frameNavigated", { frame: { id: "C", url: "https://b.test/2", loaderId: "L2" } });
    assert.deepEqual(page.refs.resolve(main), { sessionId: "S", backendNodeId: 5 });
    assert.throws(
      () => page.refs.resolve(framed),
      (error) => error.code === "STALE_REF",
    );
    assert.notEqual(page.refs.refFor("CHILD", 5), framed);
  });
});
