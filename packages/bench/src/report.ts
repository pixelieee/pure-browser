// Reports over finished runs: rescore episodes from what they saved (server state, transcript), and compare
// conditions across runs in one table. Scoring can change after a run; the evidence on disk does not.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENTS } from "./agents.js";
import type { FixtureState } from "./fixture.js";
import { type Episode, judge, summarize } from "./runner.js";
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
    try {
      answer = agent.parse(await readFile(join(dir, "transcript.jsonl"), "utf8")).answer;
    } catch {
      // An unreadable transcript has no answer, as when the run recorded it.
    }
    const next = { ...episode, ...judge(task, state, answer, episode.timedOut) };
    rescored.push(next);
    await writeFile(join(dir, "episode.json"), JSON.stringify(next, null, 2));
  }
  await writeFile(join(runDir, "results.json"), JSON.stringify(rescored, null, 2));
  await writeFile(join(runDir, "summary.md"), `${summarize(rescored)}\n`);
  return rescored;
}

/** One row per task, agent and condition: the comparison the evaluation reports. */
export function compare(episodes: Episode[]): string {
  const groups = new Map<string, Episode[]>();
  for (const episode of episodes) {
    const key = [episode.task, episode.agent, episode.model, episode.ablate ? `no ${episode.ablate}` : "full"].join("\t");
    groups.set(key, [...(groups.get(key) ?? []), episode]);
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const rows = [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, list]) => {
      const [task, agent, model, condition] = key.split("\t");
      const passed = list.filter((episode) => episode.success).length;
      const duplicated = list.filter((episode) => episode.extraWrites > 0).length;
      return `| ${task} | ${agent} (${model}) | ${condition} | ${passed}/${list.length} | ${duplicated}/${list.length} | ${list.reduce((sum, episode) => sum + episode.extraWrites, 0)} | ${mean(list.map((episode) => episode.webhandCalls)).toFixed(1)} | ${Math.round(mean(list.map((episode) => episode.inputTokens + episode.outputTokens)))} | ${(mean(list.map((episode) => episode.ms)) / 1000).toFixed(0)} |`;
    });
  return [
    "| task | agent | condition | passed | episodes with extra writes | extra writes | webhand calls | tokens | seconds |",
    "|---|---|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
