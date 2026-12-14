// The command layer without a browser: argument parsing, report text, and the daemon's request checks.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  COMMANDS,
  ablated,
  errorText,
  findCommand,
  formatEffects,
  formatError,
  formatReport,
  jsonSchema,
  parseArgv,
  runDaemon,
  usage,
} from "../dist/index.js";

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
    assert.match(text, /write: POST https:\/\/shop.test\/api\/orders -> no response yet; the server may be applying it/);
  });

  test("a gateway status on a write says the server may still have applied it", () => {
    const effects = {
      opened: [],
      reads: 0,
      writes: [{ method: "POST", url: "https://shop.test/api/orders", state: "finished", status: 504, requestId: "9" }],
    };
    assert.match(formatEffects(effects).join("\n"), /-> 504; a gateway gave up, the server may still have applied it/);
    const ok = { ...effects, writes: [{ ...effects.writes[0], status: 201 }] };
    assert.match(formatEffects(ok).join("\n"), /-> 201 \[9\]$/);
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

describe("mcp", () => {
  test("answers initialize and lists every command as a tool", async () => {
    const home = await mkdtemp(join(tmpdir(), "webhand-mcp-"));
    const child = spawn(process.execPath, [fileURLToPath(new URL("../dist/main.js", import.meta.url)), "mcp"], {
      env: { ...process.env, WEBHAND_HOME: home },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const replies = [];
    let buffer = "";
    const got = new Promise((resolve) => {
      child.stdout.on("data", (chunk) => {
        buffer += chunk;
        for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
          replies.push(JSON.parse(buffer.slice(0, index)));
          buffer = buffer.slice(index + 1);
          if (replies.length === 2) resolve();
        }
      });
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await got;
    child.stdin.end();
    await new Promise((resolve) => child.on("close", resolve));
    await rm(home, { recursive: true, force: true });
    assert.equal(replies[0].result.protocolVersion, "2025-06-18");
    assert.equal(replies[0].result.serverInfo.name, "webhand");
    assert.deepEqual(
      replies[1].result.tools.map((tool) => tool.name),
      COMMANDS.map((command) => command.name),
    );
  });
});

describe("daemon start", () => {
  test("a caller that waits for the CLI's output pipe to close is not held by the daemon it started", async () => {
    // Agents' shell tools wait for stdout to close. Through PowerShell the pipe handles are inheritable, and a daemon
    // started with child_process inherited them and kept the caller waiting for the daemon's whole life.
    const home = await mkdtemp(join(tmpdir(), "webhand-start-"));
    const main = fileURLToPath(new URL("../dist/main.js", import.meta.url));
    const env = { ...process.env, WEBHAND_HOME: home, WEBHAND_SESSION: "pipe" };
    try {
      const output = await new Promise((resolve, reject) => {
        const [shell, args] =
          process.platform === "win32"
            ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `& '${process.execPath}' '${main}' status`]]
            : ["/bin/sh", ["-c", `'${process.execPath}' '${main}' status`]];
        const child = spawn(shell, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        let text = "";
        child.stdout.on("data", (chunk) => {
          text += chunk;
        });
        const timer = setTimeout(() => reject(new Error("the output pipe stayed open")), 20_000);
        child.on("close", () => {
          clearTimeout(timer);
          resolve(text);
        });
      });
      assert.match(output, /session: pipe/);
    } finally {
      await new Promise((resolve) => spawn(process.execPath, [main, "stop"], { env, stdio: "ignore" }).on("close", resolve));
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});

describe("ablation", () => {
  const error = {
    code: "INPUT_LOST",
    message: "Input was dispatched, then the connection ended.",
    outcome: "unknown",
    retrySafety: "verify_first",
    recovery: "inspect",
    effects: { opened: [], writes: [{ method: "POST", url: "https://shop.test/api/orders", state: "pending", requestId: "4" }], reads: 0 },
  };
  const withAblation = (value, run) => {
    const before = process.env.WEBHAND_ABLATE;
    process.env.WEBHAND_ABLATE = value;
    try {
      return run();
    } finally {
      if (before === undefined) delete process.env.WEBHAND_ABLATE;
      else process.env.WEBHAND_ABLATE = before;
    }
  };

  test("parts are listed by name, comma separated", () => {
    assert.equal(ablated("writes", { WEBHAND_ABLATE: "effects,writes" }), true);
    assert.equal(ablated("effects", { WEBHAND_ABLATE: "" }), false);
  });

  test("writes ablation keeps the outcome and drops only the writes", () => {
    const text = withAblation("writes", () => errorText(error));
    assert.match(text, /outcome: unknown/);
    assert.doesNotMatch(text, /write:/);
  });

  test("advice ablation keeps the write and its status but not what to make of it", () => {
    const gateway = {
      ...error,
      effects: {
        ...error.effects,
        writes: [{ method: "POST", url: "https://shop.test/api/orders", state: "finished", status: 504, requestId: "4" }],
      },
    };
    assert.match(errorText(gateway), /-> 504; a gateway gave up, the server may still have applied it, check before retrying \[4\]/);
    const text = withAblation("advice", () => errorText(gateway));
    assert.match(text, /write: POST https:\/\/shop\.test\/api\/orders -> 504 \[4\]/);
    assert.doesNotMatch(text, /gateway|applied it|check before/);
    assert.match(
      withAblation("advice", () => errorText(error)),
      /-> no response yet \[4\]/,
    );
  });

  test("effects ablation leaves only the error line", () => {
    assert.equal(
      withAblation("effects", () => errorText(error)),
      "error INPUT_LOST: Input was dispatched, then the connection ended.",
    );
  });
});
