// Page over a fake transport: what it does with events that are hard to produce on purpose in a real browser.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Page, act, actions } from "../dist/index.js";

/** A transport that answers every command at once, and lets the test emit events. */
function fakeTransport() {
  const listeners = new Set();
  return {
    kind: "cdp",
    send: async (_session, method) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F", url: "https://a.test/", loaderId: "L" } } };
      return method === "Runtime.evaluate" ? { result: { value: "Title" } } : {};
    },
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

  test("a page is not quiet while a popup it asked for is on its way", async (t) => {
    const transport = fakeTransport();
    const page = await Page.attach("p1", transport, { targetId: "T", sessionId: "S" });
    const popup = await Page.attach("p2", transport, { targetId: "T2", sessionId: "S2" });
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    transport.emit("S", "Page.windowOpen", { url: "https://a.test/help", userGesture: true });
    let done = false;
    const settling = page.settle(3000).then((quiet) => {
      done = true;
      return quiet;
    });
    t.mock.timers.tick(1500);
    await null;
    assert.equal(done, false);
    page.recordOpened(popup);
    t.mock.timers.tick(400);
    assert.equal(await settling, true);
  });

  test("a click does not wait for a mouse move that the page is slow to take, and keeps the order", async () => {
    const transport = fakeTransport();
    const page = await Page.attach("p1", transport, { targetId: "T", sessionId: "S" });
    const answer = transport.send;
    const sent = [];
    let takeMove;
    transport.send = async (session, method, params) => {
      if (method === "Runtime.evaluate" && params.expression.includes("querySelector")) return { result: { objectId: "O" } };
      if (method === "DOM.describeNode") return { node: { backendNodeId: 1 } };
      if (method === "DOM.resolveNode") return { object: { objectId: "O" } };
      if (method === "Runtime.callFunctionOn") return { result: { value: params.functionDeclaration.includes("OPTION") ? false : { x: 1, y: 2 } } };
      if (method !== "Input.dispatchMouseEvent") return answer(session, method);
      sent.push(params.type);
      // As Chrome does for a tab that is not drawn: the move is answered only once the press is there.
      if (params.type === "mouseMoved") return new Promise((resolve) => (takeMove = resolve));
      takeMove({});
      return {};
    };
    await actions.click(page, { target: "#go" }, { settleMs: 1 });
    assert.deepEqual(sent, ["mouseMoved", "mousePressed", "mouseReleased"]);
  });

  test("a cancelled command stops before its input, or completes the input it has begun", async () => {
    const transport = fakeTransport();
    const page = await Page.attach("p1", transport, { targetId: "T", sessionId: "S" });
    const isCancelled = (error) => error.code === "CANCELLED" && error.outcome === "not_applied" && error.retrySafety === "safe";
    const sent = [];
    const stuck = new AbortController();
    const answer = transport.send;
    transport.send = (session, method) => {
      sent.push(method);
      if (method !== "DOM.getBoxModel") return answer(session, method);
      stuck.abort();
      return new Promise(() => undefined);
    };
    const click = (prepare, onDown = () => undefined) => ({
      prepare,
      dispatch: async (_, markDispatched) => {
        markDispatched();
        await page.send("S", "down");
        onDown();
        await page.send("S", "up");
      },
    });

    // While it waits for a call that never answers.
    const waiting = page.exclusive(
      () =>
        act(
          page,
          click(() => page.send("S", "DOM.getBoxModel")),
        ),
      stuck.signal,
    );
    // Queued behind it, and cancelled before its turn.
    const queued = page.exclusive(() => page.send("S", "queued"), AbortSignal.abort());
    await assert.rejects(waiting, isCancelled);
    await assert.rejects(queued, isCancelled);
    assert.deepEqual(sent, ["DOM.getBoxModel"]);

    // Between the two halves of a click: the button must not stay down, and the report says what was done.
    const late = new AbortController();
    const report = await page.exclusive(
      () =>
        act(
          page,
          click(
            async () => undefined,
            () => late.abort(),
          ),
          { settleMs: 60_000 },
        ),
      late.signal,
    );
    assert.deepEqual(sent.slice(1, 3), ["down", "up"]);
    assert.ok(report.ms < 10_000);

    // A write that shows up just after the cancellation is in the report.
    const midway = new AbortController();
    const writing = page.exclusive(
      () =>
        act(
          page,
          click(
            async () => undefined,
            () => midway.abort(),
          ),
          { settleMs: 60_000 },
        ),
      midway.signal,
    );
    midway.signal.addEventListener("abort", () =>
      setImmediate(() =>
        transport.emit("S", "Network.requestWillBeSent", {
          requestId: "1",
          type: "Fetch",
          request: { method: "POST", url: "https://a.test/api" },
        }),
      ),
    );
    assert.equal((await writing).effects.writes.length, 1);
    // The next command is not affected.
    await page.exclusive(() => page.send("S", "next"));
  });
});
