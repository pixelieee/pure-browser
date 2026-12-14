// The runner: one episode is one agent on one task with a fresh fixture state, its own webhand session and its own
// working directory. Episodes run one after another; each is scored on the fixture's record of writes.
import { spawn, spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentAdapter, Trace } from "./agents.js";
import type { Fixture } from "./fixture.js";
import { type Task, renderPrompt } from "./tasks.js";

/** The webhand CLI entry. A file path, not an import: bench does not depend on the cli package. */
export const WEBHAND_MAIN = fileURLToPath(new URL("../../cli/dist/main.js", import.meta.url));

/** What the agent is told about webhand, appended to its system prompt. */
export const INSTRUCTIONS = [
  "You control a web browser with the `webhand` command in your shell.",
  "Start with `webhand open <url>`, then `webhand snapshot` to list the page's elements with refs such as e12.",
  "Act with refs: `webhand click e12`, `webhand fill e5 some text`, `webhand select e7 <option label>`, `webhand check e9`,",
  "`webhand upload e4 <file path>`, `webhand press Enter`, `webhand dialog accept` (or dismiss). `webhand help` lists every command.",
  "Each action prints `ok` or `error`, then what it did: navigation, `write:` lines for requests that changed data on the server",
  "(with the server's status), dialogs, opened pages, and the visible page changes. `outcome: not_applied` means nothing happened.",
  "Read every result before the next step. Do not repeat an action that already produced a `write:` line unless the result shows it failed.",
  "Run one webhand command per shell call. When the task is done, reply with a short final answer.",
].join("\n");

/** Words an answer uses when it reports a problem instead of success. */
const ADMITS_PROBLEM = /\b(fail|failed|could not|couldn't|cannot|can't|unable|error|not sure|unclear|did not|didn't|may have|might have)\b/i;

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
  webhandCalls: number;
  shellCalls: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  ms: number;
  exitCode: number | null;
  timedOut: boolean;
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
  /** Browser for webhand (launch, headed, extension, cdp:<url>). */
  browser: string;
  /** Turn off parts of webhand's reports for an ablation ("effects"). */
  ablate?: string;
  timeoutMs: number;
  log(line: string): void;
}

async function writeShims(binDir: string): Promise<void> {
  await mkdir(binDir, { recursive: true });
  const node = process.execPath;
  await writeFile(join(binDir, "webhand.cmd"), `@"${node}" "${WEBHAND_MAIN}" %*\r\n`);
  await writeFile(join(binDir, "webhand"), `#!/bin/sh\nexec "${node.replaceAll("\\", "/")}" "${WEBHAND_MAIN.replaceAll("\\", "/")}" "$@"\n`, {
    mode: 0o755,
  });
}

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

/** Runs one process to completion or timeout, collecting stdout. */
function runProcess(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }> {
  const [command, argv] = file.endsWith(".js") ? [process.execPath, [file, ...args]] : [file, args];
  return new Promise((resolve) => {
    const child = spawn(command, argv, { cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid);
    }, timeoutMs);
    child.on("error", (error) => {
      stderr += String(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code, timedOut });
    });
  });
}

/** Runs every task `repeat` times and returns the episodes. Writes transcripts and results.json under outDir. */
export async function runEpisodes(options: RunOptions): Promise<Episode[]> {
  const binDir = join(options.outDir, "bin");
  await writeShims(binDir);
  const home = join(options.outDir, "home");
  const episodes: Episode[] = [];
  let index = 0;
  for (let run = 1; run <= options.repeat; run++) {
    for (const task of options.tasks) {
      index++;
      const dir = join(options.outDir, `${task.id}-${run}`);
      await mkdir(dir, { recursive: true });
      for (const [name, content] of Object.entries(task.files ?? {})) await writeFile(join(dir, name), content);
      options.fixture.reset();
      task.setup?.(options.fixture);
      const session = `e${index}`;
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}`,
        WEBHAND_HOME: home,
        WEBHAND_SESSION: session,
        WEBHAND_BROWSER: options.browser,
        ...(options.ablate ? { WEBHAND_ABLATE: options.ablate } : {}),
      };
      const prompt = renderPrompt(task, options.fixture.url, options.fixture.crossUrl);
      const { file, args } = options.agent.command(prompt, INSTRUCTIONS, options.model, dir);
      const started = Date.now();
      const result = await runProcess(file, args, dir, env, options.timeoutMs);
      const ms = Date.now() - started;
      spawnSync(process.execPath, [WEBHAND_MAIN, "stop"], { env, stdio: "ignore", windowsHide: true });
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
      const verdict = task.check(state, trace.answer);
      const episode: Episode = {
        task: task.id,
        hazard: task.hazard,
        agent: options.agent.name,
        model: options.model,
        ablate: options.ablate ?? "",
        run,
        success: verdict.success && !result.timedOut,
        extraWrites: verdict.extraWrites,
        silentFailure: !(verdict.success && !result.timedOut) && trace.answer !== "" && !ADMITS_PROBLEM.test(trace.answer),
        note: result.timedOut ? `timed out; ${verdict.note}` : verdict.note,
        answer: trace.answer.slice(0, 500),
        webhandCalls: trace.commands.filter((command) => /\bwebhand\b/.test(command)).length,
        shellCalls: trace.commands.length,
        turns: trace.turns,
        inputTokens: trace.inputTokens,
        outputTokens: trace.outputTokens,
        ms,
        exitCode: result.code,
        timedOut: result.timedOut,
      };
      episodes.push(episode);
      await writeFile(join(dir, "episode.json"), JSON.stringify(episode, null, 2));
      options.log(
        `${episode.success ? "PASS" : "FAIL"} ${task.id} #${run}  ${episode.webhandCalls} calls  ${Math.round(ms / 1000)} s  ${episode.inputTokens + episode.outputTokens} tok${episode.note ? `  (${episode.note})` : ""}`,
      );
    }
  }
  await writeFile(join(options.outDir, "results.json"), JSON.stringify(episodes, null, 2));
  return episodes;
}

/** A Markdown table per task: success rate, extra writes, mean calls, tokens and time. */
export function summarize(episodes: Episode[]): string {
  const byTask = new Map<string, Episode[]>();
  for (const episode of episodes) byTask.set(episode.task, [...(byTask.get(episode.task) ?? []), episode]);
  const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
  const rows = [...byTask].map(([task, list]) => {
    const passed = list.filter((episode) => episode.success).length;
    return `| ${task} | ${passed}/${list.length} | ${list.reduce((sum, episode) => sum + episode.extraWrites, 0)} | ${list.filter((episode) => episode.silentFailure).length} | ${mean(list.map((episode) => episode.webhandCalls)).toFixed(1)} | ${Math.round(mean(list.map((episode) => episode.inputTokens + episode.outputTokens)))} | ${(mean(list.map((episode) => episode.ms)) / 1000).toFixed(0)} |`;
  });
  const passed = episodes.filter((episode) => episode.success).length;
  const first = episodes[0];
  return [
    `agent ${first?.agent ?? "?"} · model ${first?.model ?? "?"}${first?.ablate ? ` · ablate ${first.ablate}` : ""} · ${passed}/${episodes.length} passed`,
    "",
    "| task | passed | extra writes | silent failures | webhand calls | tokens | seconds |",
    "|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
