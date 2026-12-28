// What the routine tests share: a daemon with a headless Chrome and a throwaway home, the test site, and an agent that
// works with refs from snapshots.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDaemon, runRemote } from "../dist/index.js";
import { startSite } from "./routine-site.mjs";

/** Starts everything. Call close() at the end. */
export async function startHarness() {
  const home = await mkdtemp(join(tmpdir(), "pure-browser-routine-"));
  const site = await startSite();
  const target = { kind: "launch", headless: true };
  const daemon = await runDaemon({ home, session: "t", browserText: "launch", target, idleMs: 0 });

  const call = (command, args, limits) => runRemote(daemon.state, command, args, limits ? { limits } : {});
  /** The output of a command that must not fail. */
  const ok = async (command, args) => {
    const result = await call(command, args);
    assert.ok(result.ok, result.error?.message);
    return result.output;
  };
  /** The error of a use of `routine` that must be refused. */
  const refused = async (args, pattern, limits) => {
    const { ok, error } = await call("routine", args, limits);
    assert.equal(ok, false);
    assert.match(error.message, pattern);
    return error;
  };
  /** The ref in the snapshot line with this text, or in a later one. */
  const refOf = async (needle, nth = 0) => {
    const { data } = await ok("snapshot", { max: 1000 });
    return /\[ref=(e\d+)\]/.exec(data.lines.filter((line) => line.includes(needle))[nth])[1];
  };
  const history = async () => (await ok("routine", { do: "history" })).data;
  /** Does steps like an agent, each on the element whose line has the text, and gives the numbers of their records. */
  const agent = async (...steps) => {
    const first = (await history()).at(-1)?.number ?? 0;
    for (const [command, on, args] of steps) await ok(command, on === undefined ? args : { target: await refOf(...[on].flat()), ...args });
    return (await history()).filter(({ number }) => number > first).map(({ number }) => number);
  };
  const run = (name, parameters, more = {}) => ok("routine", { do: "run", name, parameters, ...more });
  const file = (name) => join(home, "routines", `routine-${name}.json`);
  const close = async () => {
    await daemon.stop();
    await site.close();
    await rm(home, { recursive: true, force: true });
  };
  return { home, daemon, site, call, ok, refused, refOf, history, agent, run, file, close };
}
