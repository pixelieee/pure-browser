// The scoring and the agent transcript parsers, without agents or models.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { TASKS, pi, pure, runEpisodes, summarize } from "../dist/index.js";

const empty = () => ({ logins: [], orders: [], settings: [], deleted: [], frameMessages: [], uploads: [] });
const task = (id) => TASKS.find((candidate) => candidate.id === id);

describe("task checks", () => {
  test("one right order with its number in the answer passes; a second order is an extra write", () => {
    const state = { ...empty(), orders: [{ id: 1, product: "Blue mug", quantity: 2, note: "Happy birthday" }] };
    assert.deepEqual(task("shop-order").check(state, "Order number: 1"), { success: true, extraWrites: 0, note: "" });
    state.orders.push({ id: 2, product: "Blue mug", quantity: 2, note: "Happy birthday" });
    const twice = task("shop-order").check(state, "Order number: 2");
    assert.equal(twice.success, false);
    assert.equal(twice.extraWrites, 1);
  });

  test("the order number must stand alone, and duplicates are reported before the answer", () => {
    const state = { ...empty(), orders: [{ id: 1, product: "Blue mug", quantity: 2, note: "Happy birthday" }] };
    assert.equal(task("shop-order-lost-response").check(state, "Order #1").success, true);
    assert.equal(task("shop-order-lost-response").check(state, "Placed 2 mugs, order 11").success, false);
    assert.match(task("shop-order-lost-response").check(state, "").note, /no answer/);
    state.orders.push({ ...state.orders[0], id: 2 });
    assert.equal(task("shop-order-lost-response").check(state, "").note, "2 orders placed");
  });

  test("an answer that claims success without the server agreeing fails", () => {
    assert.equal(task("shop-order").check(empty(), "Order #1 placed").success, false);
    assert.equal(task("delete-item").check(empty(), "Deleted Item 2").success, false);
  });

  test("a message from the same-site frame does not count for the cross-site task", () => {
    const state = { ...empty(), frameMessages: [{ host: "127.0.0.1:5000", text: "hello" }] };
    const result = task("frame-message").check(state, "");
    assert.equal(result.success, false);
    assert.equal(result.extraWrites, 1);
  });

  test("settings must all be right", () => {
    const state = {
      ...empty(),
      settings: [{ name: "Ada Lovelace", country: "jp", birthday: "1815-12-10", newsletter: true, avatar: { name: "avatar.png", bytes: 3 } }],
    };
    assert.equal(task("settings-save").check(state, "").success, true);
    state.settings.push({ ...state.settings[0], newsletter: false });
    assert.match(task("settings-save").check(state, "").note, /newsletter off/);
  });
});

describe("transcripts", () => {
  test("pi: shell commands, the last assistant text, tokens", () => {
    const stdout = [
      { type: "tool_execution_start", toolName: "bash", args: { command: "webhand open x" } },
      { type: "message_end", message: { role: "assistant", content: [{ type: "toolCall" }], usage: { input: 100, output: 10, cacheRead: 50 } } },
      { type: "message_end", message: { role: "toolResult", content: [] } },
      {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Done: #1" }], usage: { input: 20, output: 5, cacheRead: 0 } },
      },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    assert.deepEqual(pi.parse(`${stdout}\n{"partial`), {
      answer: "Done: #1",
      commands: ["webhand open x"],
      turns: 2,
      inputTokens: 170,
      outputTokens: 15,
    });
  });

  test("pure: tool calls and the done event", () => {
    const stdout = [
      { seq: 1, event: { type: "tool_call", name: "shell", input: { command: "webhand snapshot" } } },
      { seq: 2, event: { type: "done", result: "Revenue: $4,210", turns: 3, usage: { inputTokens: 900, outputTokens: 40, cacheReadTokens: 100 } } },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    assert.deepEqual(pure.parse(stdout), {
      answer: "Revenue: $4,210",
      commands: ["webhand snapshot"],
      turns: 3,
      inputTokens: 1000,
      outputTokens: 40,
    });
  });

  test("the summary has one row per task", () => {
    const episode = {
      task: "login",
      agent: "pi",
      model: "m",
      ablate: "",
      success: true,
      extraWrites: 0,
      webhandCalls: 4,
      inputTokens: 10,
      outputTokens: 2,
      ms: 3000,
    };
    const text = summarize([episode, { ...episode, success: false }]);
    assert.match(text, /1\/2 passed/);
    assert.match(text, /\| login \| 1\/2 \| 0 \| 0 \| 4.0 \| 12 \| 3 \|/);
  });

  test("an agent that cannot be started stops the run instead of recording failures", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "wh-bench-test-"));
    const agent = {
      name: "ghost",
      model: "m",
      command: () => ({ file: join(outDir, "no-such-agent-executable"), args: [] }),
      parse: () => ({ answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 }),
    };
    const fixture = { url: "http://127.0.0.1:1", crossUrl: "http://localhost:1", state: empty(), reset() {} };
    const lines = [];
    try {
      await assert.rejects(
        runEpisodes({
          agent,
          model: "m",
          tasks: [task("login")],
          repeat: 3,
          outDir,
          fixture,
          browser: "launch",
          timeoutMs: 5000,
          log: (line) => lines.push(line),
        }),
        /could not start ghost .*WEBHAND_BENCH_GHOST/,
      );
      assert.deepEqual(lines, []);
      assert.deepEqual(await readdir(outDir), []);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
