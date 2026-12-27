#!/usr/bin/env node
// pure-browser-bench: `serve` runs the fixture site; `run` runs the tasks with an agent and prints a summary;
// `report` rescores finished runs with the current checks and compares their conditions.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AGENTS } from "./agents.js";
import { startFixture } from "./fixture.js";
import { compare, contrasts, rescore, sensitivity } from "./report.js";
import { runEpisodes, summarize } from "./runner.js";
import { TASKS } from "./tasks.js";

const USAGE = `usage:
  pure-browser-bench serve
  pure-browser-bench run --agent pi|pure [--model <id>] [--task <id>]... [--repeat <n>] [--ablate effects|writes|advice] [--instructions shared|matched] [--variant <label>]
                    [--browser launch|headed|extension] [--timeout <seconds>] [--out <dir> [--resume]] [--no-fence]
  pure-browser-bench report <run dir>...

Tasks: ${TASKS.map((task) => task.id).join(", ")}
Agents run models on Volcengine Ark (ARK_API_KEY). PURE_BROWSER_BENCH_PI / PURE_BROWSER_BENCH_PURE point at the agent
executables (a .js entry is run with this Node).`;

function option(words: string[], name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < words.length; index++)
    if (words[index] === `--${name}` && words[index + 1] !== undefined) values.push(words[++index] as string);
  return values;
}

async function main(words: string[]): Promise<number> {
  const [command, ...rest] = words;
  if (command === "serve") {
    const fixture = await startFixture();
    process.stdout.write(`fixture: ${fixture.url}  (cross-site frames: ${fixture.crossUrl}); state at ${fixture.url}/api/state\n`);
    await new Promise<void>((done) => process.once("SIGINT", () => done()));
    await fixture.close();
    return 0;
  }
  if (command === "report") {
    if (rest.length === 0) {
      process.stdout.write(`${USAGE}\n`);
      return 2;
    }
    const episodes = [];
    for (const dir of rest) episodes.push(...(await rescore(resolve(dir))));
    process.stdout.write(`${compare(episodes)}\n\n${contrasts(episodes)}\n\n${sensitivity(episodes)}\n`);
    return 0;
  }
  if (command !== "run") {
    process.stdout.write(`${USAGE}\n`);
    return command === undefined || command === "help" ? 0 : 2;
  }
  const agent = AGENTS[option(rest, "agent")[0] ?? ""];
  if (!agent) {
    process.stdout.write(`${USAGE}\n`);
    return 2;
  }
  const wanted = option(rest, "task");
  const tasks = wanted.length ? TASKS.filter((task) => wanted.includes(task.id)) : TASKS;
  if (tasks.length !== (wanted.length || TASKS.length)) {
    process.stdout.write(`unknown task in ${wanted.join(", ")}\n${USAGE}\n`);
    return 2;
  }
  const ablate = option(rest, "ablate")[0];
  const parts = ["effects", "writes", "advice"];
  if (ablate !== undefined && !ablate.split(",").every((part) => parts.includes(part))) {
    process.stdout.write(`unknown --ablate ${ablate}: use ${parts.join(", ")}, or several separated by commas\n${USAGE}\n`);
    return 2;
  }
  const instructions = option(rest, "instructions")[0];
  if (instructions !== undefined && instructions !== "shared" && instructions !== "matched") {
    process.stdout.write(`unknown --instructions ${instructions}: use shared or matched\n${USAGE}\n`);
    return 2;
  }
  if (!process.env.ARK_API_KEY) {
    process.stdout.write("ARK_API_KEY is not set.\n");
    return 2;
  }
  const model = option(rest, "model")[0] ?? agent.model;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(
    option(rest, "out")[0] ??
      join(
        "runs",
        `${stamp}-${agent.name}-${model.replace(/[^\w.-]/g, "_")}${ablate ? `-no-${ablate}` : ""}${instructions === "matched" ? "-matched" : ""}`,
      ),
  );
  await mkdir(outDir, { recursive: true });
  const fixture = await startFixture();
  try {
    process.stdout.write(`running ${tasks.length} task(s) x ${option(rest, "repeat")[0] ?? 1} with ${agent.name} (${model}) -> ${outDir}\n`);
    const episodes = await runEpisodes({
      agent,
      model,
      tasks,
      repeat: Number(option(rest, "repeat")[0] ?? 1),
      outDir,
      fixture,
      browser: option(rest, "browser")[0] ?? "launch",
      ...(ablate ? { ablate } : {}),
      ...(rest.includes("--resume") ? { resume: true } : {}),
      ...(rest.includes("--no-fence") ? { fence: false } : {}),
      ...(option(rest, "instructions")[0] === "matched" ? { instructions: "matched" as const } : {}),
      ...(option(rest, "variant")[0] ? { variant: option(rest, "variant")[0] } : {}),
      timeoutMs: Number(option(rest, "timeout")[0] ?? 420) * 1000,
      log: (line) => process.stdout.write(`${line}\n`),
    });
    const summary = summarize(episodes);
    await writeFile(join(outDir, "summary.md"), `${summary}\n`);
    process.stdout.write(`\n${summary}\n`);
    return 0;
  } finally {
    await fixture.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exitCode = 1;
  },
);
