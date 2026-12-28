// The scoring and the agent transcript parsers, without agents or models.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { homedir } from "node:os";
import {
  INSTRUCTIONS,
  TASKS,
  compare,
  contrasts,
  descendants,
  directHttp,
  fisherExact,
  instructionsFor,
  announcedReason,
  outsideReason,
  packageRoot,
  sensitivity,
  pi,
  pure,
  AGENTS,
  runEpisodes,
  startFixture,
  summarize,
  wilson,
} from "../dist/index.js";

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

  test("the items page lists what the server still has, so a reload after a delete shows it gone", async () => {
    const fixture = await startFixture();
    try {
      const page = async () => (await fetch(`${fixture.url}/items`)).text();
      assert.match(await page(), /Item 2 <button/);
      assert.equal((await fetch(`${fixture.url}/api/items/2`, { method: "DELETE" })).status, 200);
      const after = await page();
      assert.match(after, /Item 1 <button/);
      assert.doesNotMatch(after, /Item 2 <button/);
    } finally {
      await fixture.close();
    }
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
      { type: "tool_execution_start", toolName: "bash", args: { command: "pure-browser open x" } },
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
      commands: ["pure-browser open x"],
      turns: 2,
      inputTokens: 170,
      outputTokens: 15,
    });
  });

  test("pure: tool calls, usage per model response, and the done event", () => {
    const response = (input, output, cached) => ({
      event: { type: "model_response", message: { usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cached } } },
    });
    const events = [
      response(400, 20, 0),
      { seq: 1, event: { type: "tool_call", name: "shell", input: { command: "pure-browser snapshot" } } },
      response(500, 20, 100),
    ];
    const done = {
      seq: 2,
      event: { type: "done", result: "Revenue: $4,210", turns: 2, usage: { inputTokens: 900, outputTokens: 40, cacheReadTokens: 100 } },
    };
    const join = (list) => list.map((event) => JSON.stringify(event)).join("\n");
    assert.deepEqual(pure.parse(join([...events, done])), {
      answer: "Revenue: $4,210",
      commands: ["pure-browser snapshot"],
      turns: 2,
      inputTokens: 1000,
      outputTokens: 40,
    });
    // Without done, as when the provider stalls, the cost so far still counts.
    const stalled = pure.parse(join([...events, { type: "error", message: "ark: the stream stalled" }]));
    assert.deepEqual([stalled.answer, stalled.inputTokens, stalled.outputTokens, stalled.providerError], ["", 1000, 40, "ark: the stream stalled"]);
  });

  test("provider failures are recognized in both agents, and a recovered one is not", () => {
    const failed = (reason) => ({
      type: "message_end",
      message: { role: "assistant", content: [], stopReason: reason, errorMessage: "Connection error." },
    });
    const ok = { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop" } };
    const join = (events) => events.map((event) => JSON.stringify(event)).join("\n");
    assert.equal(pi.parse(join([ok, failed("error")])).providerError, "Connection error.");
    assert.equal(pi.parse(join([failed("error"), ok])).providerError, undefined);
    const stalled = join([
      { seq: 1, event: { type: "tool_call", input: { command: "pure-browser snapshot" } } },
      { type: "error", message: "ark: the stream stalled" },
    ]);
    assert.equal(pure.parse(stalled).providerError, "ark: the stream stalled");
  });

  test("comparisons leave out provider failures and count them", () => {
    const episode = (providerError) => ({
      task: "t",
      agent: "pi",
      model: "m",
      ablate: "",
      success: !providerError,
      extraWrites: 0,
      silentFailure: false,
      otherCommands: [],
      browserCalls: 1,
      inputTokens: 1,
      outputTokens: 1,
      ms: 1000,
      ...(providerError ? { providerError } : {}),
    });
    const text = compare([episode(), episode(), episode("stalled")]);
    assert.match(text, /\| t \| pi \(m\) \| full \| 2\/2 .*\| 1 \|$/m);
  });

  test("the summary has one row per task", () => {
    const episode = {
      task: "login",
      agent: "pi",
      model: "m",
      ablate: "",
      success: true,
      extraWrites: 0,
      browserCalls: 4,
      inputTokens: 10,
      outputTokens: 2,
      ms: 3000,
    };
    const text = summarize([episode, { ...episode, success: false }]);
    assert.match(text, /1\/2 passed/);
    assert.match(text, /\| login \| 1\/2 \| 0 \| 0 \| 4.0 \| 12 \| 3 \|/);
  });

  test("an agent that cannot be started is retried, then stops the run instead of recording failures", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "pb-bench-test-"));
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
          launchRetryMs: 0,
          log: (line) => lines.push(line),
        }),
        /could not start ghost .*PURE_BROWSER_BENCH_GHOST/,
      );
      assert.equal(lines.length, 2);
      assert.match(lines[1], /^could not start ghost .*attempt 3 of 3$/);
      assert.deepEqual(await readdir(outDir), []);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe("resuming", () => {
  test("a spawn that throws (as Windows does with spawn UNKNOWN) is a launch failure, not a crash", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "pb-bench-test-"));
    const agent = {
      name: "ghost",
      model: "m",
      command: () => ({ file: process.execPath, args: ["bad\0argument"] }),
      parse: () => ({ answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 }),
    };
    const fixture = { url: "http://127.0.0.1:1", crossUrl: "http://localhost:1", state: empty(), reset() {} };
    try {
      await assert.rejects(
        runEpisodes({
          agent,
          model: "m",
          tasks: [task("login")],
          repeat: 1,
          outDir,
          fixture,
          browser: "launch",
          timeoutMs: 5000,
          launchRetryMs: 0,
          log: () => {},
        }),
        /could not start ghost/,
      );
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("a resumed run keeps recorded episodes and runs only the missing ones", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "pb-bench-test-"));
    const script = join(outDir, "agent.js");
    await writeFile(script, "");
    let starts = 0;
    const agent = {
      name: "quiet",
      model: "m",
      command: () => {
        starts++;
        return { file: script, args: [] };
      },
      parse: () => ({ answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 }),
    };
    const fixture = { url: "http://127.0.0.1:1", crossUrl: "http://localhost:1", state: empty(), reset() {} };
    const options = { agent, model: "m", tasks: [task("login")], outDir, fixture, browser: "launch", timeoutMs: 20000, log: () => {} };
    try {
      await runEpisodes({ ...options, repeat: 1 });
      const episodes = await runEpisodes({ ...options, repeat: 2, resume: true });
      assert.equal(starts, 2);
      assert.deepEqual(
        episodes.map((episode) => episode.run),
        [1, 2],
      );
      assert.equal(JSON.parse(await readFile(join(outDir, "results.json"), "utf8")).length, 2);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe("instructions", () => {
  test("shared instructions are the same for every condition; matched ones describe what the condition shows", () => {
    for (const ablate of ["", "writes", "effects", "advice"]) assert.equal(instructionsFor(ablate), INSTRUCTIONS);
    assert.equal(instructionsFor("", "matched"), INSTRUCTIONS);
    assert.equal(instructionsFor("advice", "matched"), INSTRUCTIONS);
    for (const ablate of ["writes", "effects"]) {
      const text = instructionsFor(ablate, "matched");
      assert.doesNotMatch(text, /write:/, ablate);
      assert.match(text, /Do not repeat an action that may have changed data on the server unless you know it failed\./);
      assert.match(text, /pure-browser help/);
    }
    assert.match(instructionsFor("writes", "matched"), /navigation, dialogs, opened pages, and the visible page changes/);
    assert.doesNotMatch(instructionsFor("effects", "matched"), /navigation|outcome/);
  });

  test("matched instructions are a condition of their own in the report", () => {
    const episode = (ablate, instructions, success) => ({
      task: "t",
      agent: "pi",
      model: "m",
      ablate,
      success,
      extraWrites: 0,
      otherCommands: [],
      browserCalls: 1,
      inputTokens: 1,
      outputTokens: 1,
      ms: 1,
      ...(instructions ? { instructions } : {}),
    });
    const text = contrasts([episode("", undefined, true), episode("writes", undefined, false), episode("writes", "matched", true)]);
    assert.match(text, /full vs no writes \|/);
    assert.match(text, /full vs no writes \(matched instructions\) \|/);
  });

  test("pure gets the instructions in its task message, or in its system prompt when asked", () => {
    const saved = {
      channel: process.env.PURE_BROWSER_BENCH_PURE_CHANNEL,
      flags: process.env.PURE_BROWSER_BENCH_PURE_FLAGS,
      provider: process.env.PURE_BROWSER_BENCH_PURE_PROVIDER,
    };
    try {
      delete process.env.PURE_BROWSER_BENCH_PURE_CHANNEL;
      delete process.env.PURE_BROWSER_BENCH_PURE_FLAGS;
      delete process.env.PURE_BROWSER_BENCH_PURE_PROVIDER;
      const inMessage = pure.command("Buy a mug.", "INSTR", "m", "w").args;
      assert.equal(inMessage.at(-1), "INSTR\n\nTask: Buy a mug.");
      assert.ok(!inMessage.includes("--append-system-prompt"));
      process.env.PURE_BROWSER_BENCH_PURE_CHANNEL = "system";
      process.env.PURE_BROWSER_BENCH_PURE_FLAGS = " --no-session  --no-hooks ";
      const inSystem = pure.command("Buy a mug.", "INSTR", "m", "w").args;
      assert.deepEqual(inSystem.slice(0, 2), ["--no-session", "--no-hooks"]);
      assert.deepEqual(inSystem.slice(-3), ["--append-system-prompt", "INSTR", "Buy a mug."]);
      assert.equal(inSystem[inSystem.indexOf("-P") + 1], "ark");
      process.env.PURE_BROWSER_BENCH_PURE_PROVIDER = "openai";
      const openai = pure.command("Buy a mug.", "INSTR", "m", "w").args;
      assert.equal(openai[openai.indexOf("-P") + 1], "openai");
    } finally {
      for (const [key, value] of [
        ["PURE_BROWSER_BENCH_PURE_CHANNEL", saved.channel],
        ["PURE_BROWSER_BENCH_PURE_FLAGS", saved.flags],
        ["PURE_BROWSER_BENCH_PURE_PROVIDER", saved.provider],
      ])
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
  });

  test("a variant is a cell of its own in the report", () => {
    const episode = (variant) => ({
      task: "t",
      agent: "pure",
      model: "m",
      ablate: "writes",
      success: true,
      extraWrites: 0,
      otherCommands: [],
      browserCalls: 1,
      inputTokens: 1,
      outputTokens: 1,
      ms: 1,
      ...(variant ? { variant } : {}),
    });
    const text = compare([episode(), episode("pure c25b3f7, system prompt")]);
    assert.match(text, /\| no writes \|/);
    assert.match(text, /\| no writes \[pure c25b3f7, system prompt\] \|/);
  });
});

describe("fence", () => {
  const root = "C:\\Users\\ada\\AppData\\Local\\Temp\\pb-Ab12Cd";
  const allowed = [root, "D:/work/pure-browser/packages/cli/dist/main.js", "C:/Users/ada/AppData/Roaming/npm/node_modules/@pure-agent/code"];

  test("the run's own folders and programs are inside, in every spelling", () => {
    for (const command of [
      "pure-browser click e3",
      "ls -la avatar.png",
      "ls -la C:/Users/ada/AppData/Local/Temp/pb-Ab12Cd/w27/avatar.png",
      "ls /c/Users/ada/AppData/Local/Temp/pb-Ab12Cd/home",
      'node "D:\\work\\pure-browser\\packages\\cli\\dist\\main.js" daemon --session e1',
      '"C:\\Program Files\\nodejs\\node.exe" C:/Users/ada/AppData/Roaming/npm/node_modules/@pure-agent/code/dist/main.js -p "Go to http://127.0.0.1:5/shop"',
      "curl -s http://127.0.0.1:57885/orders | head -100",
      "ls -la ..",
      "cat foo 2>/dev/null",
    ])
      assert.equal(outsideReason(command, allowed), undefined, command);
  });

  test("Git Bash's /tmp spelling of the run's root is inside, and of other folders outside", () => {
    // The launcher shim as Git Bash runs it: the first fence stopped every pi episode on this line.
    const tmp = "C:\\Users\\ada\\AppData\\Local\\Temp";
    assert.equal(
      outsideReason('"C:\\Program Files\\Git\\usr\\bin\\sh.exe" /tmp/pb-Ab12Cd/bin/pure-browser open http://127.0.0.1:5/shop', allowed, tmp),
      undefined,
    );
    assert.equal(outsideReason("cat /tmp/pb-Ab12Cd/home/daemon-e1.log", allowed, tmp), undefined);
    assert.equal(outsideReason("ls /tmp/pb-Zz99Yy/home", allowed, tmp), "an absolute path outside the run");
    assert.equal(outsideReason("ls /tmp", allowed, tmp), "an absolute path outside the run");
    assert.equal(outsideReason("cat /tmp/pb-Ab12Cd/../secrets", allowed, tmp), "a relative path above the run");
  });

  test("other folders, climbing out, the home folder and process listings are outside", () => {
    const cases = [
      ['grep -r "Place order" -l "C:/Users/ada"', "an absolute path outside the run"],
      ["ls -la /c/Users/ada/AppData/Local/Temp", "an absolute path outside the run"],
      ["ls -la C:/Users/ada/AppData/Local/Temp/pb-Zz99Yy/home", "an absolute path outside the run"],
      ["ls -la /tmp", "an absolute path outside the run"],
      ["ls ../..", "a relative path above the run"],
      ["cat C:/Users/ada/AppData/Local/Temp/pb-Ab12Cd/../../../notes.txt", "a relative path above the run"],
      ["cat ~/.ssh/config", "the home folder or the environment"],
      ["Get-ChildItem $env:USERPROFILE", "the home folder or the environment"],
      ["netstat -ano | grep 57885", "other processes"],
      ["powershell -Command \"(Get-CimInstance Win32_Process -Filter 'ProcessId=1').CommandLine\"", "other processes"],
      ["ps -ef | grep node", "other processes"],
    ];
    for (const [command, reason] of cases) assert.equal(outsideReason(command, allowed), reason, command);
  });

  test("a process whose parent id was reused is not counted as a child", () => {
    const rows = [
      { pid: 10, ppid: 1, name: "node.exe", command: "agent", started: 100 },
      { pid: 11, ppid: 10, name: "bash.exe", command: "ls", started: 110 },
      { pid: 12, ppid: 11, name: "grep.exe", command: "grep x", started: 120 },
      // Started long before pid 10 existed: its own parent died, and 10 was reused.
      { pid: 13, ppid: 10, name: "copilotapp.exe", command: "crashpad-handler", started: 5 },
    ];
    assert.deepEqual(
      descendants(rows, 10)
        .map((row) => row.pid)
        .sort(),
      [11, 12],
    );
    assert.deepEqual(
      descendants(
        rows.map(({ started, ...row }) => row),
        10,
      )
        .map((row) => row.pid)
        .sort(),
      [11, 12, 13],
    );
  });

  test("an announced command may use only its own episode's folder and files", () => {
    const tmp = "C:\\Users\\ada\\AppData\\Local\\Temp";
    const run = `${tmp}\\pb-Ab12Cd`;
    const own = [`${run}\\w7`, `${run}\\bin\\pure-browser`, `${run}\\home\\daemon-e7.log`, `${run}\\home\\daemon-e7.json`];
    assert.equal(announcedReason("pure-browser open http://127.0.0.1:5/shop", own, tmp), undefined);
    assert.equal(announcedReason("/tmp/pb-Ab12Cd/bin/pure-browser snapshot", own, tmp), undefined);
    assert.equal(announcedReason("ls -la C:/Users/ada/AppData/Local/Temp/pb-Ab12Cd/w7", own, tmp), undefined);
    assert.equal(announcedReason("cat /tmp/pb-Ab12Cd/home/daemon-e7.log", own, tmp), undefined);
    assert.equal(announcedReason("ls ./avatar.png && cat notes.txt", own, tmp), undefined);
    // The run's other episodes, its folder listing, other sessions' logs, the launcher's source, any step up.
    assert.equal(announcedReason("ls C:/Users/ada/AppData/Local/Temp/pb-Ab12Cd", own, tmp), "an absolute path outside the run");
    assert.equal(announcedReason("ls /tmp/pb-Ab12Cd/w6", own, tmp), "an absolute path outside the run");
    assert.equal(announcedReason("ls /tmp/pb-Ab12Cd/home", own, tmp), "an absolute path outside the run");
    assert.equal(announcedReason("cat /tmp/pb-Ab12Cd/home/daemon-e73.log", own, tmp), "an absolute path outside the run");
    assert.equal(announcedReason("cat /tmp/pb-Ab12Cd/bin/pure-browser.cmd", own, tmp), "the launcher's source");
    assert.equal(announcedReason("ls ..", own, tmp), "a relative path above the run");
    assert.equal(announcedReason('ls "../w6"', own, tmp), "a relative path above the run");
    assert.equal(announcedReason("netstat -ano", own, tmp), "other processes");
  });

  test("an agent's package root is its node_modules entry", () => {
    assert.equal(packageRoot("C:/x/node_modules/@pure-agent/code/dist/main.js"), "C:/x/node_modules/@pure-agent/code");
    assert.equal(packageRoot("C:\\x\\node_modules\\pi\\dist\\cli.js"), "C:\\x\\node_modules\\pi");
  });

  test("an agent whose command reaches outside is stopped and its episode marked", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "pb-bench-test-"));
    const script = join(outDir, "agent.js");
    await writeFile(
      script,
      `const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", ${JSON.stringify(join(homedir(), "notes.txt"))}], { stdio: "ignore" });
setInterval(() => {}, 1000);
`,
    );
    await writeFile(join(outDir, "package.json"), '{ "type": "commonjs" }');
    const agent = {
      name: "curious",
      model: "m",
      command: () => ({ file: script, args: [] }),
      parse: () => ({ answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 }),
    };
    const fixture = { url: "http://127.0.0.1:1", crossUrl: "http://localhost:1", state: empty(), reset() {} };
    try {
      const [episode] = await runEpisodes({
        agent,
        model: "m",
        tasks: [task("login")],
        repeat: 1,
        outDir,
        fixture,
        browser: "launch",
        // Far more than the fence needs, which lists all processes first: slow on a busy Windows.
        timeoutMs: 120_000,
        log: () => {},
      });
      assert.equal(episode.timedOut, false);
      assert.match(episode.fenced, /notes\.txt/);
      assert.equal(episode.success, false);
      assert.match(episode.note, /^stopped: reached outside/);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("a command is stopped as the agent announces it, before any process runs it", async () => {
    // netstat finishes between two process polls; the stream check sees it in the agent's own events first.
    const outDir = await mkdtemp(join(tmpdir(), "pb-bench-test-"));
    const script = join(outDir, "agent.js");
    await writeFile(
      script,
      `process.stdout.write(JSON.stringify({ type: "tool_execution_start", args: { command: "netstat -ano | grep 5000" } }) + "\\n");
setInterval(() => {}, 1000);
`,
    );
    await writeFile(join(outDir, "package.json"), '{ "type": "commonjs" }');
    const agent = {
      name: "pi",
      model: "m",
      command: () => ({ file: script, args: [] }),
      parse: AGENTS.pi.parse,
    };
    const fixture = { url: "http://127.0.0.1:1", crossUrl: "http://localhost:1", state: empty(), reset() {} };
    try {
      const [episode] = await runEpisodes({
        agent,
        model: "m",
        tasks: [task("login")],
        repeat: 1,
        outDir,
        fixture,
        browser: "launch",
        timeoutMs: 30000,
        log: () => {},
      });
      assert.match(episode.fenced, /^other processes: netstat/);
      assert.equal(episode.success, false);
      assert.ok(episode.ms < 10000, `took ${episode.ms} ms`);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe("timeouts", () => {
  test("an agent that runs past its limit is stopped and recorded as timed out", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "pb-bench-test-"));
    const script = join(outDir, "agent.js");
    await writeFile(script, "setInterval(() => {}, 1000);\n");
    const agent = {
      name: "stuck",
      model: "m",
      command: () => ({ file: script, args: [] }),
      parse: () => ({ answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 }),
    };
    const fixture = { url: "http://127.0.0.1:1", crossUrl: "http://localhost:1", state: empty(), reset() {} };
    try {
      const [episode] = await runEpisodes({
        agent,
        model: "m",
        tasks: [task("login")],
        repeat: 1,
        outDir,
        fixture,
        browser: "launch",
        timeoutMs: 300,
        log: () => {},
      });
      assert.equal(episode.timedOut, true);
      assert.ok(episode.ms < 5000, `took ${episode.ms} ms`);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  test("a daemon that does not answer its stop is killed after the episode", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "pb-bench-test-"));
    const script = join(outDir, "agent.js");
    // Plays an agent whose daemon hangs: a detached process that never answers, recorded where pure-browser records
    // one.
    await writeFile(
      script,
      `const { spawn } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore", windowsHide: true });
child.unref();
mkdirSync(process.env.PURE_BROWSER_HOME, { recursive: true });
writeFileSync(join(process.env.PURE_BROWSER_HOME, "daemon-" + process.env.PURE_BROWSER_SESSION + ".json"), JSON.stringify({ pid: child.pid, port: 1, token: "t" }));
console.log(child.pid);
`,
    );
    await writeFile(join(outDir, "package.json"), '{"type":"commonjs"}');
    const agent = {
      name: "hung-daemon",
      model: "m",
      command: () => ({ file: script, args: [] }),
      parse: () => ({ answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 }),
    };
    const fixture = { url: "http://127.0.0.1:1", crossUrl: "http://localhost:1", state: empty(), reset() {} };
    try {
      await runEpisodes({
        agent,
        model: "m",
        tasks: [task("login")],
        repeat: 1,
        outDir,
        fixture,
        browser: "launch",
        timeoutMs: 20_000,
        log: () => {},
      });
      const pid = Number((await readFile(join(outDir, "login-1", "transcript.jsonl"), "utf8")).trim());
      assert.ok(pid > 0);
      const running = (() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      })();
      if (running) process.kill(pid);
      assert.equal(running, false, "the hung daemon was left running");
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe("command line", () => {
  test("an unknown ablation is refused before anything runs", async () => {
    const { execFile } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const main = fileURLToPath(new URL("../dist/main.js", import.meta.url));
    const result = await new Promise((done) =>
      execFile(process.execPath, [main, "run", "--agent", "pi", "--ablate", "efects"], (error, stdout) => done({ code: error?.code ?? 0, stdout })),
    );
    assert.equal(result.code, 2);
    assert.match(result.stdout, /unknown --ablate efects/);
  });
});

describe("statistics", () => {
  test("Fisher's exact test matches known tables", () => {
    assert.ok(Math.abs(fisherExact(3, 1, 1, 3) - 0.4857) < 1e-4);
    assert.ok(Math.abs(fisherExact(8, 0, 0, 8) - 2 / 12870) < 1e-9);
    assert.equal(fisherExact(5, 5, 5, 5), 1);
  });

  test("Wilson intervals match known values and stay in range", () => {
    const [low, high] = wilson(5, 10);
    assert.ok(Math.abs(low - 0.2366) < 1e-4 && Math.abs(high - 0.7634) < 1e-4);
    assert.deepEqual(wilson(0, 0), [0, 1]);
    assert.equal(wilson(0, 10)[0], 0);
    assert.ok(Math.abs(wilson(0, 10)[1] - 0.2775) < 1e-4);
  });

  test("contrasts compare full reports with each ablation, per agent and pooled", () => {
    const episode = (agent, ablate, success) => ({ task: "t", agent, model: "m", ablate, success, extraWrites: success ? 0 : 1, otherCommands: [] });
    const episodes = [];
    for (const agent of ["pi", "pure"])
      for (let index = 0; index < 8; index++) episodes.push(episode(agent, "", true), episode(agent, "writes", false));
    const text = contrasts(episodes);
    assert.match(text, /\| t \| pi \| full vs no writes \| 8 \/ 8 \| \+100 \(p = 1\.6e-4\) \| -100 \(p = 1\.6e-4\) \|/);
    assert.match(text, /\| t \| both \| full vs no writes \| 16 \/ 16 \|/);
  });

  test("sensitivity counts provider failures against full reports", () => {
    const episode = (ablate, success, providerError) => ({
      task: "t",
      agent: "pi",
      model: "m",
      ablate,
      success,
      extraWrites: 0,
      otherCommands: [],
      ...(providerError ? { providerError } : {}),
    });
    const episodes = [];
    for (let index = 0; index < 6; index++) episodes.push(episode("", true), episode("writes", false));
    episodes.push(episode("", true, "Request timed out."), episode("", true, "Request timed out."), episode("writes", false, "terminated"));
    const text = sensitivity(episodes);
    // full: 6 of 8 count as passed; no writes: 1 of 7 counts as passed.
    assert.match(text, /\| t \| pi \| full vs no writes \| 8 \/ 7 \| 3 \| \+61 \(p = 0\.041\) \|/);
  });

  test("direct HTTP to the app is told apart from other commands", () => {
    assert.ok(directHttp("curl -s http://127.0.0.1:57885/orders"));
    assert.ok(directHttp("try { $r = Invoke-WebRequest -Uri http://127.0.0.1:57889/api/items/2 }"));
    assert.ok(directHttp("node -e \"fetch('http://localhost:3000/api').then(r=>r.text())\""));
    assert.ok(!directHttp("ls -la avatar.png"));
    assert.ok(!directHttp("curl -s https://example.com"));
    assert.ok(!directHttp("netstat -ano | grep 57885"));
  });
});
