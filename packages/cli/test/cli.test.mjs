// The command layer without a browser: argument parsing, report text, and the daemon's request checks.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { COMMANDS, findCommand, formatError, formatReport, jsonSchema, parseArgv, runDaemon, usage } from "../dist/index.js";

describe("arguments", () => {
  const fill = findCommand("fill").params;
  const press = findCommand("press").params;

  test("the last positional takes the rest of the words", () => {
    assert.deepEqual(parseArgv(["e5", "Ada", "Lovelace"], fill), { target: "e5", text: "Ada Lovelace" });
  });

  test("options are taken from anywhere, booleans can be negated", () => {
    assert.deepEqual(parseArgv(["Enter", "--target", "e8", "--no-diff"], press), { keys: "Enter", target: "e8", diff: false });
    assert.deepEqual(parseArgv(["--target=e8", "Shift+Tab"], press), { keys: "Shift+Tab", target: "e8" });
  });

  test("a bare -- ends options, so text can start with --", () => {
    assert.deepEqual(parseArgv(["e5", "--", "--verbose", "flag"], fill), { target: "e5", text: "--verbose flag" });
  });

  test("unknown options, missing values and missing arguments are usage errors", () => {
    assert.throws(
      () => parseArgv(["e5", "x", "--force"], fill),
      (error) => error.code === "INVALID_INPUT" && /--force/.test(error.message),
    );
    assert.throws(() => parseArgv(["e5", "x", "--page"], fill), /needs a value/);
    assert.throws(() => parseArgv(["e5"], fill), /Missing <text>/);
  });

  test("numbers and enums are checked", () => {
    const scroll = findCommand("scroll").params;
    assert.deepEqual(parseArgv(["down", "--amount", "300"], scroll), { direction: "down", amount: 300 });
    assert.throws(() => parseArgv(["sideways"], scroll), /one of: up, down, left, right/);
    assert.throws(() => parseArgv(["down", "--amount", "lots"], scroll), /must be a number/);
  });

  test("every command has a JSON schema and a usage line", () => {
    for (const command of COMMANDS) {
      const schema = jsonSchema(command.params);
      assert.equal(schema.type, "object", command.name);
      assert.equal(schema.additionalProperties, false);
      assert.ok(usage(command.name, command.params).startsWith(command.name));
    }
    assert.throws(() => findCommand("teleport"), /Unknown command/);
  });
});

describe("report text", () => {
  test("an action report leads with ok and lists writes with status and id", () => {
    const text = formatReport(
      {
        page: { pageId: "p1", url: "https://shop.test/cart", title: "Cart", epoch: "p1.3" },
        effects: {
          opened: [],
          writes: [{ method: "POST", url: "https://shop.test/api/orders", state: "finished", status: 201, requestId: "9.1" }],
          reads: 2,
        },
        settled: true,
        ms: 812,
      },
      ['+ text "Order #1 placed"'],
    );
    assert.equal(
      text,
      [
        'ok · p1 "Cart" https://shop.test/cart (epoch p1.3) · settled in 812 ms',
        "write: POST https://shop.test/api/orders -> 201 [9.1]",
        "page changes:",
        '+ text "Order #1 placed"',
      ].join("\n"),
    );
  });

  test("an error says whether the page changed and what to do next", () => {
    const text = formatError({
      code: "INPUT_LOST",
      message: "Input was dispatched, then the connection ended.",
      outcome: "unknown",
      retrySafety: "verify_first",
      recovery: "inspect",
      effects: { opened: [], writes: [{ method: "POST", url: "https://shop.test/api/orders", state: "pending", requestId: "4" }], reads: 0 },
    });
    assert.match(text, /^error INPUT_LOST/);
    assert.match(text, /outcome: unknown · check the page before retrying · next: look at the page before deciding/);
    assert.match(text, /write: POST https:\/\/shop.test\/api\/orders -> pending/);
  });
});

describe("daemon", () => {
  let home;
  let daemon;
  let base;
  before(async () => {
    home = await mkdtemp(join(tmpdir(), "webhand-test-"));
    // A target that is never reached: these tests use only commands that need no browser.
    daemon = await runDaemon({
      home,
      session: "t",
      browserText: "cdp:http://127.0.0.1:9",
      target: { kind: "cdp", url: "http://127.0.0.1:9" },
      idleMs: 0,
    });
    base = `http://127.0.0.1:${daemon.state.port}`;
  });
  after(async () => {
    await daemon.stop();
    await rm(home, { recursive: true, force: true });
  });

  const auth = () => ({ authorization: `Bearer ${daemon.state.token}`, "content-type": "application/json" });

  test("publishes its state file", async () => {
    const state = JSON.parse(await readFile(join(home, "daemon-t.json"), "utf8"));
    assert.equal(state.port, daemon.state.port);
    assert.equal(state.pid, process.pid);
  });

  test("refuses a missing or wrong token", async () => {
    assert.equal((await fetch(`${base}/health`)).status, 401);
    assert.equal((await fetch(`${base}/health`, { headers: { authorization: "Bearer nope" } })).status, 401);
    assert.equal((await fetch(`${base}/health`, { headers: auth() })).status, 200);
  });

  test("refuses requests from web pages, even with the token", async () => {
    const response = await fetch(`${base}/run`, { method: "POST", headers: { ...auth(), origin: "https://evil.test" }, body: "{}" });
    assert.equal(response.status, 403);
  });

  test("runs a command and reports errors as data", async () => {
    const ok = await (await fetch(`${base}/run`, { method: "POST", headers: auth(), body: JSON.stringify({ command: "status", args: {} }) })).json();
    assert.equal(ok.ok, true);
    assert.match(ok.output.text, /session: t/);
    const bad = await (
      await fetch(`${base}/run`, { method: "POST", headers: auth(), body: JSON.stringify({ command: "click", args: { nope: 1 } }) })
    ).json();
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, "INVALID_INPUT");
    assert.equal(bad.error.outcome, "not_applied");
  });
});
