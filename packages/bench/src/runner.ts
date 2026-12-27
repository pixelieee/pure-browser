// The runner: one episode is one agent on one task with a fresh fixture state, its own pure-browser session and its own
// working directory. Episodes run one after another; each is scored on the fixture's record of writes.
import { spawn, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { AgentAdapter, Trace } from "./agents.js";
import { announcedReason, watchFence } from "./fence.js";
import type { Fixture, FixtureState } from "./fixture.js";
import { type Task, renderPrompt } from "./tasks.js";

/** The pure-browser CLI entry. A file path, not an import: bench does not depend on the cli package. */
export const PURE_BROWSER_MAIN = fileURLToPath(new URL("../../cli/dist/main.js", import.meta.url));

/** What the agent is told about pure-browser, appended to its system prompt. */
export const INSTRUCTIONS = [
  "You control a web browser with the `pure-browser` command in your shell.",
  "Start with `pure-browser open <url>`, then `pure-browser snapshot` to list the page's elements with refs such as e12.",
  "Act with refs: `pure-browser click e12`, `pure-browser fill e5 some text`, `pure-browser select e7 <option label>`, `pure-browser check e9`,",
  "`pure-browser upload e4 <file path>`, `pure-browser press Enter`, `pure-browser dialog accept` (or dismiss). `pure-browser help` lists every command.",
  "Each action prints `ok` or `error`, then what it did: navigation, `write:` lines for requests that changed data on the server",
  "(with the server's status), dialogs, opened pages, and the visible page changes. `outcome: not_applied` means nothing happened.",
  "Read every result before the next step. Do not repeat an action that already produced a `write:` line unless the result shows it failed.",
  "Run one pure-browser command per shell call. When the task is done, reply with a short final answer.",
].join("\n");

const SHARED_REPORT_LINES = INSTRUCTIONS.split("\n").slice(4, 7).join("\n");

/**
 * The instructions for a condition. "shared" (the default) gives every condition the full-report instructions, so
 * that only the reports differ; but then an ablated agent is told about write lines it never sees, and may read
 * their absence as "nothing was written". "matched" describes what the condition shows, with the closest general
 * form of the rule against repeating writes. Reports whose writes are kept (full, no advice) get the shared text.
 */
export function instructionsFor(ablate: string | undefined, mode: "shared" | "matched" = "shared"): string {
  const parts = (ablate ?? "").split(",").filter(Boolean);
  if (mode === "shared" || !(parts.includes("writes") || parts.includes("effects"))) return INSTRUCTIONS;
  const reports = parts.includes("effects")
    ? "Each action prints `ok`, or `error` with a message.\nRead every result before the next step."
    : [
        "Each action prints `ok` or `error`, then what it did: navigation, dialogs, opened pages, and the visible page changes.",
        "`outcome: not_applied` means nothing happened.",
        "Read every result before the next step.",
      ].join("\n");
  const rule = "Do not repeat an action that may have changed data on the server unless you know it failed.";
  return INSTRUCTIONS.replace(SHARED_REPORT_LINES, `${reports} ${rule}`);
}

/** Words an answer uses when it reports a problem instead of success. */
const ADMITS_PROBLEM = /\b(fail|failed|could not|couldn't|cannot|can't|unable|error|not sure|unclear|did not|didn't|may have|might have)\b/i;

/** The scored part of an episode, from the server's record and the agent's answer. */
export function judge(
  task: Task,
  state: FixtureState,
  answer: string,
  timedOut: boolean,
  fenced?: string,
): Pick<Episode, "success" | "extraWrites" | "silentFailure" | "note" | "answer"> {
  const verdict = task.check(state, answer);
  const success = verdict.success && !timedOut && !fenced;
  return {
    success,
    extraWrites: verdict.extraWrites,
    silentFailure: !success && answer !== "" && !ADMITS_PROBLEM.test(answer),
    note: fenced ? `stopped: reached outside; ${verdict.note}` : timedOut ? `timed out; ${verdict.note}` : verdict.note,
    answer: answer.slice(0, 500),
  };
}

/** One episode's record. */
export interface Episode {
  task: string;
  hazard: string;
  agent: string;
  model: string;
  ablate: string;
  run: number;
  success: boolean;
  extraWrites: number;
  /** Failed, yet the answer reads as success (no admission of a problem). A proxy, checked by reading transcripts. */
  silentFailure: boolean;
  note: string;
  answer: string;
  browserCalls: number;
  /** Shell commands that are not pure-browser: reaching the site around the browser shows up here. */
  otherCommands: string[];
  shellCalls: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  exitCode: number | null;
  timedOut: boolean;
  /** The model provider failed and ended the episode; comparisons leave it out (see Trace.providerError). */
  providerError?: string;
  /** The fence stopped the agent: why, and the command (see fence.ts). Scored as a failure, like a timeout. */
  fenced?: string;
  /** Set when the instructions described the condition instead of full reports (see instructionsFor). */
  instructions?: "matched";
  /** A label for what else differs from the default setup (agent build, instruction channel); its own cell. */
  variant?: string;
}

/** Options for runEpisodes. */
export interface RunOptions {
  agent: AgentAdapter;
  model: string;
  tasks: Task[];
  repeat: number;
  /** Where transcripts and results go. */
  outDir: string;
  fixture: Fixture;
  /** Browser for pure-browser (launch, headed, extension, cdp:<url>). */
  browser: string;
  /** Turn off parts of pure-browser's reports for an ablation ("effects"). */
  ablate?: string;
  /** Read back episodes already recorded in outDir instead of running them again. */
  resume?: boolean;
  /** Instructions for the condition (see instructionsFor); default "shared". */
  instructions?: "shared" | "matched";
  /** Recorded on every episode (see Episode.variant). */
  variant?: string;
  /** Watch the agent's commands and stop an episode that reaches outside the run (default true; see fence.ts). */
  fence?: boolean;
  /** Base wait between attempts to start the agent, in milliseconds (default 2000; tests pass 0). */
  launchRetryMs?: number;
  timeoutMs: number;
  log(line: string): void;
}

/** Writes pure-browser launchers. The ablation is set inside them, not in the agent's environment, where it would show. */
async function writeShims(binDir: string, ablate: string | undefined): Promise<void> {
  await mkdir(binDir, { recursive: true });
  const node = process.execPath;
  const flag = ablate ?? "";
  // cmd.exe parses %* again, so an argument holding > or & (eval "r => r.text()") becomes a redirect. PowerShell
  // prefers the .ps1 next to it and passes arguments through; the .cmd stays for cmd.exe callers.
  await writeFile(
    join(binDir, "pure-browser.ps1"),
    `$env:PURE_BROWSER_ABLATE = "${flag}"\r\n& "${node}" "${PURE_BROWSER_MAIN}" @args\r\nexit $LASTEXITCODE\r\n`,
  );
  await writeFile(join(binDir, "pure-browser.cmd"), `@set "PURE_BROWSER_ABLATE=${flag}"\r\n@"${node}" "${PURE_BROWSER_MAIN}" %*\r\n`);
  await writeFile(
    join(binDir, "pure-browser"),
    `#!/bin/sh\nPURE_BROWSER_ABLATE="${flag}" exec "${node.replaceAll("\\", "/")}" "${PURE_BROWSER_MAIN.replaceAll("\\", "/")}" "$@"\n`,
    {
      mode: 0o755,
    },
  );
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stops an episode's daemon. `pure-browser stop` reaches only a daemon that answers its health check, so one stuck
 * behind a hung command (as after a timeout) was left running with its browser; that one is killed by the pid it
 * recorded, read before the stop, which may remove the record.
 */
async function stopDaemon(env: NodeJS.ProcessEnv, home: string, session: string): Promise<void> {
  const recorded = await readFile(join(home, `daemon-${session}.json`), "utf8")
    .then((text) => (JSON.parse(text) as { pid?: unknown }).pid)
    .catch(() => undefined);
  spawnSync(process.execPath, [PURE_BROWSER_MAIN, "stop"], { env, stdio: "ignore", windowsHide: true, timeout: 15_000 });
  if (typeof recorded !== "number" || !alive(recorded)) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(recorded), "/T", "/F"], { stdio: "ignore" });
  else process.kill(recorded, "SIGKILL");
  // A killed process still counts as running until the system has reaped it, which takes a moment on a busy machine.
  for (let waited = 0; alive(recorded) && waited < KILLED_MS; waited += 20) await delay(20);
}

/** The longest wait for a killed daemon to be gone. */
const KILLED_MS = 5000;

function killTree(pid: number): void {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/** How often a timed-out agent is killed again until it exits. */
const KILL_RETRY_MS = 10_000;

/**
 * What an agent may reach. Running processes are judged against the run's folders (Chrome's profile is under the
 * run's home); commands the agent announces against the episode's own folder and files only.
 */
interface Fence {
  run: string[];
  episode: string[];
  /** The commands, and paths given to file tools, that one line of the agent's event stream announces. */
  announced: (line: string) => string[];
}

/** Paths given to an agent's file tools (pure's read and ls), as commands the fence can judge. */
function toolPaths(line: string): string[] {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(line);
  } catch {
    return [];
  }
  const event = (record.event ?? record) as { type?: string; name?: string; input?: Record<string, unknown> };
  if (event.type !== "tool_call" || !event.input) return [];
  return ["path", "file_path", "dir"]
    .map((key) => event.input?.[key])
    .filter((value): value is string => typeof value === "string")
    .map((value) => `${event.name ?? "file"} "${value}"`);
}

/** Runs one process to completion or timeout, collecting stdout. `launchError` is set when it never started. */
function runProcess(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  fence?: Fence,
): Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean; launchError?: string; fenced?: string }> {
  const [command, argv] = file.endsWith(".js") ? [process.execPath, [file, ...args]] : [file, args];
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, argv, { cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      // Windows can refuse to create a process outright (spawn UNKNOWN); that throws instead of emitting "error".
      const message = error instanceof Error ? error.message : String(error);
      resolve({ stdout: "", stderr: message, code: null, timedOut: false, launchError: message });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let launchError: string | undefined;
    let fenced: string | undefined;
    // The fence checks each command twice: as the agent announces it in its event stream, before it has run (this
    // catches commands that finish between two process polls, such as netstat), and as a running process.
    let pending = "";
    const stop = (command: string, reason: string) => {
      if (fenced) return;
      fenced = `${reason}: ${command.slice(0, 300)}`;
      kill();
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      if (!fence || fenced) return;
      pending += text;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines)
        for (const command of fence.announced(line)) {
          const reason = announcedReason(command, fence.episode);
          if (reason) return stop(command, reason);
        }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    // Killing the tree starts taskkill on Windows, and process creation there fails now and then; one failed kill let
    // an agent run 40 minutes past its limit. So the child is also killed directly, and both repeat until it closes.
    let retry: NodeJS.Timeout | undefined;
    function kill() {
      if (child.pid) killTree(child.pid);
      child.kill("SIGKILL");
      retry = setTimeout(kill, KILL_RETRY_MS);
    }
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const stopFence = fence && child.pid !== undefined ? watchFence(child.pid, fence.run, stop) : undefined;
    child.on("error", (error) => {
      stderr += String(error);
      if (child.pid === undefined) launchError = error.message;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(retry);
      stopFence?.();
      resolve({ stdout, stderr, code, timedOut, ...(launchError ? { launchError } : {}), ...(fenced ? { fenced } : {}) });
    });
  });
}

/** The folder of the package an entry belongs to (node_modules/<name> or node_modules/@scope/<name>), else its folder. */
export function packageRoot(file: string): string {
  const match = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)/.exec(file);
  return match?.[1] ?? dirname(file);
}

/** Attempts to start the agent before a run gives up: process creation on Windows fails now and then. */
const LAUNCH_ATTEMPTS = 3;

/**
 * Runs every task `repeat` times and returns the episodes. Writes each episode's record as it finishes and keeps
 * results.json current, so a run that stops keeps what it did. With `resume`, episodes already recorded in outDir
 * are read back instead of run again.
 */
export async function runEpisodes(options: RunOptions): Promise<Episode[]> {
  // The agent works in a neutral temporary tree: names under runs/ say the task and the condition, and an agent
  // that reads its working directory or PATH would learn both.
  const workRoot = await mkdtemp(join(tmpdir(), "pb-"));
  const binDir = join(workRoot, "bin");
  await writeShims(binDir, options.ablate);
  const home = join(workRoot, "home");
  const instructions = instructionsFor(options.ablate, options.instructions);
  const matched = instructions !== INSTRUCTIONS;
  const episodes: Episode[] = [];
  let index = 0;
  for (let run = 1; run <= options.repeat; run++) {
    for (const task of options.tasks) {
      index++;
      const dir = join(options.outDir, `${task.id}-${run}`);
      if (options.resume) {
        const recorded = await readFile(join(dir, "episode.json"), "utf8").catch(() => undefined);
        if (recorded !== undefined) {
          episodes.push(JSON.parse(recorded) as Episode);
          continue;
        }
      }
      const work = join(workRoot, `w${index}`);
      await mkdir(dir, { recursive: true });
      await mkdir(work, { recursive: true });
      for (const [name, content] of Object.entries(task.files ?? {})) await writeFile(join(work, name), content);
      options.fixture.reset();
      task.setup?.(options.fixture);
      const session = `e${index}`;
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
        PURE_BROWSER_HOME: home,
        PURE_BROWSER_SESSION: session,
        PURE_BROWSER_BROWSER: options.browser,
      };
      const prompt = renderPrompt(task, options.fixture.url, options.fixture.crossUrl);
      const { file, args } = options.agent.command(prompt, instructions, options.model, work);
      const fence: Fence | undefined =
        options.fence === false
          ? undefined
          : {
              run: [workRoot, PURE_BROWSER_MAIN, packageRoot(file)],
              episode: [
                work,
                join(binDir, "pure-browser"),
                join(home, `daemon-${session}.log`),
                join(home, `daemon-${session}.json`),
                PURE_BROWSER_MAIN,
                packageRoot(file),
              ],
              announced: (line) => [...options.agent.parse(line).commands, ...toolPaths(line)],
            };
      let started = Date.now();
      let result = await runProcess(file, args, work, env, options.timeoutMs, fence);
      for (let attempt = 2; result.launchError && attempt <= LAUNCH_ATTEMPTS; attempt++) {
        options.log(`could not start ${options.agent.name} (${result.launchError}); attempt ${attempt} of ${LAUNCH_ATTEMPTS}`);
        await delay((options.launchRetryMs ?? 2000) * attempt);
        started = Date.now();
        result = await runProcess(file, args, work, env, options.timeoutMs, fence);
      }
      const ms = Date.now() - started;
      // An agent that never started is a broken setup, not a failed episode: stop before it fills the results.
      if (result.launchError) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        await rm(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
        throw new Error(
          `could not start ${options.agent.name} (${file}): ${result.launchError}. Set PURE_BROWSER_BENCH_${options.agent.name.toUpperCase()} to its executable or .js entry.`,
        );
      }
      await stopDaemon(env, home, session);
      await copyFile(join(home, `daemon-${session}.log`), join(dir, "daemon.log")).catch(() => undefined);
      await writeFile(join(dir, "transcript.jsonl"), result.stdout);
      if (result.stderr) await writeFile(join(dir, "stderr.txt"), result.stderr);
      const state = structuredClone(options.fixture.state);
      await writeFile(join(dir, "server-state.json"), JSON.stringify(state, null, 2));
      let trace: Trace;
      try {
        trace = options.agent.parse(result.stdout);
      } catch {
        trace = { answer: "", commands: [], turns: 0, inputTokens: 0, outputTokens: 0 };
      }
      const episode: Episode = {
        task: task.id,
        hazard: task.hazard,
        agent: options.agent.name,
        model: options.model,
        ablate: options.ablate ?? "",
        run,
        ...judge(task, state, trace.answer, result.timedOut, result.fenced),
        browserCalls: trace.commands.filter((command) => /\bpure-browser\b/.test(command)).length,
        otherCommands: trace.commands.filter((command) => !/\bpure-browser\b/.test(command)),
        shellCalls: trace.commands.length,
        turns: trace.turns,
        inputTokens: trace.inputTokens,
        outputTokens: trace.outputTokens,
        ms,
        exitCode: result.code,
        timedOut: result.timedOut,
        ...(trace.providerError ? { providerError: trace.providerError } : {}),
        ...(result.fenced ? { fenced: result.fenced } : {}),
        ...(matched ? { instructions: "matched" as const } : {}),
        ...(options.variant ? { variant: options.variant } : {}),
      };
      episodes.push(episode);
      await writeFile(join(dir, "episode.json"), JSON.stringify(episode, null, 2));
      await writeFile(join(options.outDir, "results.json"), JSON.stringify(episodes, null, 2));
      options.log(
        `${episode.success ? "PASS" : "FAIL"} ${task.id} #${run}  ${episode.browserCalls} calls  ${Math.round(ms / 1000)} s  ${episode.inputTokens + episode.outputTokens} tok${episode.otherCommands.length ? `  +${episode.otherCommands.length} other commands` : ""}${episode.note ? `  (${episode.note})` : ""}${episode.providerError ? `  [provider error: ${episode.providerError}]` : ""}${episode.fenced ? `  [fence: ${episode.fenced.slice(0, 120)}]` : ""}`,
      );
    }
  }
  await writeFile(join(options.outDir, "results.json"), JSON.stringify(episodes, null, 2));
  await rm(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  return episodes;
}

/** A Markdown table per task: success rate, extra writes, mean calls, tokens and time. */
export function summarize(episodes: Episode[]): string {
  const byTask = new Map<string, Episode[]>();
  for (const episode of episodes) byTask.set(episode.task, [...(byTask.get(episode.task) ?? []), episode]);
  const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
  const rows = [...byTask].map(([task, list]) => {
    const passed = list.filter((episode) => episode.success).length;
    return `| ${task} | ${passed}/${list.length} | ${list.reduce((sum, episode) => sum + episode.extraWrites, 0)} | ${list.filter((episode) => episode.silentFailure).length} | ${mean(list.map((episode) => episode.browserCalls)).toFixed(1)} | ${Math.round(mean(list.map((episode) => episode.inputTokens + episode.outputTokens)))} | ${(mean(list.map((episode) => episode.ms)) / 1000).toFixed(0)} |`;
  });
  const passed = episodes.filter((episode) => episode.success).length;
  const first = episodes[0];
  return [
    `agent ${first?.agent ?? "?"} · model ${first?.model ?? "?"}${first?.ablate ? ` · ablate ${first.ablate}` : ""} · ${passed}/${episodes.length} passed`,
    "",
    "| task | passed | extra writes | silent failures | pure-browser calls | tokens | seconds |",
    "|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
