// Several processes that change the same routine at the same time, and a lock that a killed one left.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { RoutineFiles } from "../dist/routine/file.js";
import { Records } from "../dist/routine/record.js";
import { Routines } from "../dist/routine/store.js";

const PLAN = { parameters: [], steps: [{ kind: "user", why: "look" }] };
const url = (file) => JSON.stringify(new URL(`../dist/routine/${file}.js`, import.meta.url).href);
/** Saves the routine `x` ten times. */
const WRITER = `import { RoutineFiles } from ${url("file")}; import { Records } from ${url("record")}; import { Routines } from ${url("store")};
const routines = new Routines(new RoutineFiles(process.argv[1]), new Records());
for (let i = 0; i < 10; i++) await routines.keep("x", ${JSON.stringify(PLAN)}, "again");`;

describe("writing a routine", () => {
  let folder;
  let routines;
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "pure-browser-writes-"));
    routines = new Routines(new RoutineFiles(folder), new Records());
  });
  after(() => rm(folder, { recursive: true, force: true }));

  test("no process undoes what another has written", async () => {
    const writer = () =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", WRITER, folder], { windowsHide: true });
        let errors = "";
        child.stderr.on("data", (chunk) => {
          errors += chunk;
        });
        child.on("error", reject).on("close", (code) => (code === 0 ? resolve() : reject(new Error(errors))));
      });
    await Promise.all([writer(), writer(), writer(), writer()]);
    assert.equal((await routines.get("x")).current.number, 40);
    assert.deepEqual(await readdir(folder), ["routine-x.json"]);
  });

  test("a lock that a killed process left does not hold for ever", async () => {
    const lock = join(folder, "routine-y.json.lock");
    await writeFile(lock, "");
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
    assert.equal((await routines.keep("y", PLAN, "")).current.number, 1);
    assert.deepEqual(
      (await readdir(folder)).filter((name) => name.endsWith(".lock")),
      [],
    );
  });
});
