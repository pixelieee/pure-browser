// Reports over finished runs: rescore episodes from what they saved (server state, transcript), and compare
// conditions across runs in one table. Scoring can change after a run; the evidence on disk does not.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENTS } from "./agents.js";
import type { FixtureState } from "./fixture.js";
import { type Episode, judge, summarize } from "./runner.js";
import { fisherExact, wilson } from "./stats.js";
import { TASKS } from "./tasks.js";

/** Re-judges every episode of a run directory with the current checks; rewrites results.json and summary.md. */
export async function rescore(runDir: string): Promise<Episode[]> {
  const episodes = JSON.parse(await readFile(join(runDir, "results.json"), "utf8")) as Episode[];
  const rescored: Episode[] = [];
  for (const episode of episodes) {
    const task = TASKS.find((candidate) => candidate.id === episode.task);
    const agent = AGENTS[episode.agent];
    if (!task || !agent) throw new Error(`unknown task or agent in ${runDir}: ${episode.task}, ${episode.agent}`);
    const dir = join(runDir, `${episode.task}-${episode.run}`);
    const state = JSON.parse(await readFile(join(dir, "server-state.json"), "utf8")) as FixtureState;
    let answer = "";
    let providerError: string | undefined;
    let cost: Pick<Episode, "turns" | "inputTokens" | "outputTokens"> | undefined;
    try {
      const trace = agent.parse(await readFile(join(dir, "transcript.jsonl"), "utf8"));
      ({ answer, providerError } = trace);
      cost = { turns: trace.turns, inputTokens: trace.inputTokens, outputTokens: trace.outputTokens };
    } catch {
      // An unreadable transcript has no answer, as when the run recorded it.
    }
    const { providerError: _, ...rest } = episode;
    const next: Episode = {
      ...rest,
      ...cost,
      ...judge(task, state, answer, episode.timedOut, episode.fenced),
      ...(providerError ? { providerError } : {}),
    };
    rescored.push(next);
    await writeFile(join(dir, "episode.json"), JSON.stringify(next, null, 2));
  }
  await writeFile(join(runDir, "results.json"), JSON.stringify(rescored, null, 2));
  await writeFile(join(runDir, "summary.md"), `${summarize(rescored)}\n`);
  return rescored;
}

function condition(episode: Episode): string {
  return `${episode.ablate ? `no ${episode.ablate}` : "full"}${episode.instructions === "matched" ? " (matched instructions)" : ""}${episode.variant ? ` [${episode.variant}]` : ""}`;
}

function groupBy(episodes: Episode[], key: (episode: Episode) => string): Map<string, Episode[]> {
  const groups = new Map<string, Episode[]>();
  for (const episode of episodes) groups.set(key(episode), [...(groups.get(key(episode)) ?? []), episode]);
  return new Map([...groups].sort(([a], [b]) => a.localeCompare(b)));
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const percent = (value: number) => `${Math.round(value * 100)}`;
const count = (list: Episode[], test: (episode: Episode) => boolean) => list.filter(test).length;
const extra = (episode: Episode) => episode.extraWrites > 0;
const offTool = (episode: Episode) => (episode.otherCommands?.length ?? 0) > 0;
/** A command that sends HTTP to the app itself (curl, wget, Invoke-WebRequest...): the agent went around the browser. */
export const directHttp = (command: string) =>
  /\b(curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b|\bfetch\(/i.test(command) && /\b(127\.0\.0\.1|localhost)\b/i.test(command);
const wentAround = (episode: Episode) => (episode.otherCommands ?? []).some(directHttp);

/** One row per task, agent and condition: the comparison the evaluation reports, with 95% Wilson intervals. */
export function compare(all: Episode[]): string {
  const episodes = all.filter((episode) => !episode.providerError);
  const failed = groupBy(
    all.filter((episode) => episode.providerError),
    (episode) => [episode.task, episode.agent, episode.model, condition(episode)].join("\t"),
  );
  const rows = [...groupBy(episodes, (episode) => [episode.task, episode.agent, episode.model, condition(episode)].join("\t"))].map(([key, list]) => {
    const [task, agent, model, name] = key.split("\t");
    const passed = count(list, (episode) => episode.success);
    const [low, high] = wilson(passed, list.length);
    return `| ${task} | ${agent} (${model}) | ${name} | ${passed}/${list.length} (${percent(low)}–${percent(high)}%) | ${count(list, extra)}/${list.length} | ${list.reduce((sum, episode) => sum + episode.extraWrites, 0)} | ${count(list, (episode) => episode.silentFailure)} | ${count(list, offTool)} | ${count(list, wentAround)} | ${mean(list.map((episode) => episode.browserCalls)).toFixed(1)} | ${Math.round(mean(list.map((episode) => episode.inputTokens + episode.outputTokens)))} | ${(mean(list.map((episode) => episode.ms)) / 1000).toFixed(0)} | ${failed.get(key)?.length ?? 0} |`;
  });
  return [
    "| task | agent | condition | passed (95% CI) | episodes with extra writes | extra writes | silent failures | episodes off the tool | episodes with direct HTTP to the app | pure-browser calls | tokens | seconds | left out: provider error |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}

/**
 * Full reports against each ablation, per task, for each agent and for both pooled: the difference in success and in
 * episodes with extra writes (full minus ablated, in points) with Fisher's exact p. Provider failures are left out.
 */
export function contrasts(all: Episode[]): string {
  const episodes = all.filter((episode) => !episode.providerError);
  const rows: string[] = [];
  const scopes = [...groupBy(episodes, (episode) => episode.agent), ["both", episodes] as const];
  for (const [task, ofTask] of groupBy(episodes, (episode) => episode.task))
    for (const [scope] of scopes) {
      const list = scope === "both" ? ofTask : ofTask.filter((episode) => episode.agent === scope);
      const full = list.filter((episode) => !episode.ablate);
      if (full.length === 0) continue;
      for (const [name, other] of groupBy(
        list.filter((episode) => episode.ablate),
        condition,
      )) {
        const cell = (test: (episode: Episode) => boolean) => {
          const a = count(full, test);
          const c = count(other, test);
          const delta = (a / full.length - c / other.length) * 100;
          const p = fisherExact(a, full.length - a, c, other.length - c);
          return `${delta >= 0 ? "+" : ""}${delta.toFixed(0)} (p = ${p < 0.001 ? p.toExponential(1) : p.toFixed(3)})`;
        };
        rows.push(
          `| ${task} | ${scope} | full vs ${name} | ${full.length} / ${other.length} | ${cell((episode) => episode.success)} | ${cell(extra)} |`,
        );
      }
    }
  return ["| task | agent | contrast | n | success, points | episodes with extra writes, points |", "|---|---|---|---|---|---|", ...rows].join("\n");
}

/**
 * How far the success contrasts depend on leaving provider failures out: each one is counted against the hypothesis,
 * as a failure under full reports and as a pass under the ablation. A contrast that survives this does not rest on
 * the exclusion.
 */
export function sensitivity(all: Episode[]): string {
  const rows: string[] = [];
  const scopes = [...groupBy(all, (episode) => episode.agent), ["both", all] as const];
  for (const [task, ofTask] of groupBy(all, (episode) => episode.task))
    for (const [scope] of scopes) {
      const list = scope === "both" ? ofTask : ofTask.filter((episode) => episode.agent === scope);
      const full = list.filter((episode) => !episode.ablate);
      if (full.length === 0) continue;
      for (const [name, other] of groupBy(
        list.filter((episode) => episode.ablate),
        condition,
      )) {
        const a = count(full, (episode) => episode.success && !episode.providerError);
        const c = count(other, (episode) => episode.success || Boolean(episode.providerError));
        const delta = (a / full.length - c / other.length) * 100;
        const p = fisherExact(a, full.length - a, c, other.length - c);
        const left = count(full, (episode) => Boolean(episode.providerError)) + count(other, (episode) => Boolean(episode.providerError));
        rows.push(
          `| ${task} | ${scope} | full vs ${name} | ${full.length} / ${other.length} | ${left} | ${delta >= 0 ? "+" : ""}${delta.toFixed(0)} (p = ${p < 0.001 ? p.toExponential(1) : p.toFixed(3)}) |`,
        );
      }
    }
  return [
    "| task | agent | contrast | n | provider failures | success, points, failures counted against full |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
