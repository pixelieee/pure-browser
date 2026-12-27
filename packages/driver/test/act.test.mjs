// The outcome contract of act(), with a fake page: what a failure at each point reports.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NetworkLog, TransportError, PureBrowserError, act } from "../dist/index.js";

function fakePage(overrides = {}) {
  const network = new NetworkLog();
  return {
    network,
    url: "https://a.test/",
    epoch: "p1.1",
    closed: undefined,
    dialog: undefined,
    commit: () => undefined,
    openedMark: () => 0,
    openedSince: () => [],
    settle: async () => true,
    state: async () => ({ pageId: "p1", url: "https://a.test/", title: "A", epoch: "p1.1" }),
    ...overrides,
  };
}

const write = (page, requestId) =>
  page.network.observe({
    sessionId: "s",
    method: "Network.requestWillBeSent",
    params: { requestId, request: { method: "POST", url: "https://a.test/api" }, type: "Fetch" },
  });

const rejects = async (promise, check) => {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof PureBrowserError, `expected a PureBrowserError, got ${error}`);
    check(error);
    return true;
  });
};

describe("act", () => {
  test("a returned dispatch is applied, with the writes it caused", async () => {
    const page = fakePage();
    const report = await act(page, {
      prepare: async () => 1,
      dispatch: async (_, mark) => {
        mark();
        write(page, "w1");
        return { value: "x" };
      },
    });
    assert.equal(report.effects.writes.length, 1);
    assert.equal(report.effects.writes[0].method, "POST");
    assert.deepEqual(report.result, { value: "x" });
    assert.equal(report.settled, true);
  });

  test("a read-back that differs is a warning on an applied action, and so is one that fails", async () => {
    const steps = { prepare: async () => 0, dispatch: async (_, mark) => mark() };
    const differs = await act(fakePage(), { ...steps, verify: async () => ({ result: { value: "y" }, warning: "It holds y." }) });
    assert.deepEqual([differs.result, differs.warning], [{ value: "y" }, "It holds y."]);
    const fails = await act(fakePage(), {
      ...steps,
      verify: async () => {
        throw new Error("the field is gone");
      },
    });
    assert.match(fails.warning, /input was sent, but its result could not be read back: the field is gone/);
  });

  test("any failure in prepare is not_applied and safe, even an unexpected one", async () => {
    await rejects(
      act(fakePage(), {
        prepare: async () => {
          throw new TypeError("boom");
        },
        dispatch: async () => undefined,
      }),
      (error) => {
        assert.equal(error.code, "INTERNAL");
        assert.equal(error.outcome, "not_applied");
        assert.equal(error.retrySafety, "safe");
      },
    );
  });

  test("a lost connection after dispatch is unknown and carries the effects", async () => {
    const page = fakePage();
    await rejects(
      act(page, {
        prepare: async () => 1,
        dispatch: async (_, mark) => {
          mark();
          write(page, "w1");
          throw new TransportError("closed", "socket gone");
        },
      }),
      (error) => {
        assert.equal(error.code, "INPUT_LOST");
        assert.equal(error.outcome, "unknown");
        assert.equal(error.retrySafety, "verify_first");
        assert.equal(error.effects.writes.length, 1);
      },
    );
  });

  test("a browser that stops answering is a timeout: not_applied before input, unknown after it", async () => {
    const silent = () => Promise.reject(new TransportError("timeout", "the browser did not answer X within 15 s"));
    const check = (outcome, retrySafety) => (error) => {
      assert.equal(error.code, "TIMEOUT");
      assert.equal(error.outcome, outcome);
      assert.equal(error.retrySafety, retrySafety);
    };
    await rejects(act(fakePage(), { prepare: silent, dispatch: async () => undefined }), check("not_applied", "safe"));
    const page = fakePage();
    let dispatches = 0;
    const dispatch = async (_, mark) => {
      dispatches++;
      mark();
      write(page, "1");
      await silent();
    };
    await rejects(act(page, { prepare: async () => 0, dispatch }), (error) => {
      check("unknown", "verify_first")(error);
      assert.equal(error.effects.writes.length, 1);
    });
    assert.equal(dispatches, 1);
  });

  test("a failure in dispatch before the mark is still not_applied", async () => {
    await rejects(
      act(fakePage(), {
        prepare: async () => 1,
        dispatch: async () => {
          throw new TransportError("protocol", "No node with given id found");
        },
      }),
      (error) => {
        assert.equal(error.code, "CDP_ERROR");
        assert.equal(error.outcome, "not_applied");
      },
    );
  });

  test("a page script that refuses before mutating stays not_applied after the mark", async () => {
    await rejects(
      act(fakePage(), {
        prepare: async () => 1,
        dispatch: async (_, mark) => {
          mark();
          throw new PureBrowserError("OPTION_NOT_FOUND", 'No option "XL".');
        },
      }),
      (error) => assert.equal(error.outcome, "not_applied"),
    );
  });

  test("an open dialog blocks every action except the one that handles it", async () => {
    const page = fakePage({ dialog: { type: "confirm", message: "Sure?" } });
    const steps = { prepare: async () => 1, dispatch: async (_, mark) => mark() };
    await rejects(act(page, steps), (error) => assert.equal(error.code, "DIALOG_OPEN"));
    const report = await act(page, steps, { allowDialog: true });
    assert.equal(report.effects.dialog.type, "confirm");
  });

  test("a closed page refuses before anything runs", async () => {
    let prepared = false;
    await rejects(
      act(fakePage({ closed: "the tab was closed" }), {
        prepare: async () => {
          prepared = true;
        },
        dispatch: async () => undefined,
      }),
      (error) => assert.equal(error.code, "PAGE_CLOSED"),
    );
    assert.equal(prepared, false);
  });

  test("a navigation to a new document is reported as such", async () => {
    const page = fakePage();
    const report = await act(page, {
      prepare: async () => 1,
      dispatch: async (_, mark) => {
        mark();
        page.url = "https://a.test/next";
        page.epoch = "p1.2";
      },
    });
    assert.deepEqual(report.effects.navigation, { from: "https://a.test/", to: "https://a.test/next", kind: "new_document" });
  });
});
