// What a routine learns from its runs, and the way back: first the rules alone, then in a real headless Chrome with a
// throwaway profile (skipped when no Chrome is installed), judged by what the site was sent.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, describe, test } from "node:test";
import { findChrome } from "@pure-browser/driver";
import { learn, restore, versionToRun } from "../dist/routine/improve.js";
import { startHarness } from "./routine-harness.mjs";

const chrome = findChrome();

describe("learning from runs", () => {
  const step = () => ({
    kind: "act",
    do: "click",
    page: 0,
    origin: "https://a.test",
    target: { role: "button", name: { kind: "text", text: "Go" }, id: "id=r1", path: [], origin: "https://a.test" },
  });
  const make = () => ({
    format: 1,
    name: "x",
    current: { number: 1, changes: [], plan: { parameters: [], steps: [step(), step()] } },
    before: [],
    refuted: [],
    runs: [],
  });
  /** One run of the version that is next; `seen` are the facts of its first step. */
  const run = (routine, done, seen = {}) => {
    const facts = { sameId: true, quiet: false, early: false };
    const steps = [
      { step: 1, ...facts, ...seen },
      { step: 2, ...facts },
    ];
    return learn(routine, { at: "", version: versionToRun(routine).number, done, looks: 2, ms: 1, steps });
  };

  test("two runs that agree make a trial, and a run to the end keeps it", () => {
    const routine = make();
    assert.deepEqual(run(routine, true, { quiet: true }), {});
    assert.equal(run(routine, true, { quiet: true }).next.changes[0].key, "look:1");
    assert.equal(routine.current.number, 1);
    assert.equal(run(routine, true).kept.number, 2);
    assert.deepEqual([routine.current.plan.steps[0].noLookAfter, routine.before.length, routine.trial], [true, 1, undefined]);
  });

  test("a trial that fails is dropped at once, tried once more, and then never again", () => {
    const routine = make();
    const agree = () => [run(routine, true, { sameId: false }), run(routine, true, { sameId: false })][1].next;
    assert.equal(agree().changes[0].key, "id:1");
    assert.equal(run(routine, false).dropped.number, 2);
    assert.equal(routine.current.plan.steps[0].target.id, "id=r1");
    assert.ok(agree());
    run(routine, false);
    assert.equal(agree(), undefined);
  });

  test("what is taken back is not tried again", () => {
    const routine = make();
    for (let i = 0; i < 3; i++) run(routine, true, { quiet: true });
    assert.equal(restore(routine).number, 1);
    for (let i = 0; i < 3; i++) assert.equal(run(routine, true, { quiet: true }).next, undefined);
    assert.throws(() => restore(routine), /no older version/);
  });
});

describe("routines that get better", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let close;
  let site;
  let ok;
  let refused;
  let agent;
  let run;
  let file;
  before(async () => {
    ({ close, site, ok, refused, agent, run, file } = await startHarness());
  });
  after(() => close?.());
  beforeEach(() => Object.assign(site, { sent: [], label: "Save", fails: false, asked: undefined }));

  test("a form is read fewer times, and is filled in as before", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/form` }],
      ["fill", '"Name"', { text: "Ada" }],
      ["scroll", undefined, { direction: "down" }],
      ["fill", '"Mail"', { text: "a@example.test" }],
      ["select", '"Colour"', { value: "Blue" }],
      ["check", '"News"', {}],
      ["click", 'button "Save"', {}],
    );
    await ok("routine", { do: "save", name: "person", steps, parameters: { who: "Ada", mail: "a@example.test" } });
    site.take();
    const looks = [];
    for (const who of ["A", "B", "C", "D", "E"]) {
      const { text, data, failed } = await run("person", { who, mail: `${who}@example.test` });
      assert.equal(failed, undefined, text);
      looks.push(data.looks);
      if (who === "B") assert.match(text, /The next run tries:\n {3}step 2: not waited and not looked at the page again after it/);
      if (who === "C") assert.match(text, /3\. scroll "down" \(only if needed\): not needed[\s\S]*This run confirmed version 2, which is kept/);
      assert.deepEqual(site.take(), [{ path: "/people", name: who, mail: `${who}@example.test`, colour: "Blue", news: "yes" }]);
    }
    assert.deepEqual(looks, [6, 6, 1, 1, 1]);
  });

  test("ids that are new every time are forgotten", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/app` }],
      ["click", '"New contact"', {}],
      ["fill", '"Full name"', { text: "Ada" }],
      ["click", 'button "Save"', {}],
    );
    await ok("routine", { do: "save", name: "contact", steps, parameters: { who: "Ada" } });
    assert.match(await readFile(file("contact"), "utf8"), /"id=r/);
    for (const who of ["A", "B", "C"]) assert.equal((await run("contact", { who })).failed, undefined);
    assert.doesNotMatch(JSON.stringify(JSON.parse(await readFile(file("contact"), "utf8")).current), /"id=r/);
  });

  test("a changed label is mended with what was done by hand, and `restore` goes back", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/form` }],
      ["fill", '"Name"', { text: "Ada" }],
      ["click", 'button "Save"', {}],
    );
    await ok("routine", { do: "save", name: "short", steps, parameters: { who: "Ada" } });
    site.label = "Store";
    const { text } = await run("short", { who: "Bo" });
    assert.match(text, /teach the routine with `mend` \(name short, step 3, action: its number in `history`\), and run it again with `from: 4`/);
    const [number] = await agent(["click", 'button "Store"', {}]);
    await refused({ do: "mend", name: "short", step: 2, action: number }, /Step 2 is "fill", but action \d+ is "click"/);
    assert.match(
      (await ok("routine", { do: "mend", name: "short", step: 3, action: number })).text,
      /The next run from the beginning tries it: step 3: goes to the element of action/,
    );
    site.take();
    const mended = await run("short", { who: "Cleo" });
    assert.match(mended.text, /3\. click on button "Store": done[\s\S]*This run confirmed version 2/);
    assert.equal(site.take()[0].name, "Cleo");
    assert.match(
      (await ok("routine", { do: "restore", name: "short" })).text,
      /^Back to the version before\. short: 3 steps .* version 1\n[\s\S]*3\. click on button "Save"/,
    );
  });

  test("a version that is brought back during a run stays, and the run still tells what it did", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/form` }],
      ["fill", '"Name"', { text: "Ada" }],
      ["click", 'button "Save"', {}],
    );
    const save = () => ok("routine", { do: "save", name: "twice", steps, parameters: { who: "Ada" } });
    await save();
    assert.equal((await save()).data.current.number, 2);
    site.take();
    let restored;
    site.asked = async () => {
      restored ??= (await ok("routine", { do: "restore", name: "twice" })).data;
    };
    const { text } = await run("twice", { who: "Bo" });
    assert.equal(restored.current.number, 1);
    assert.match(text, /^twice: done, 3 steps[\s\S]*Nothing was learned from this run: The routine was changed during the run\.$/);
    assert.equal(site.take()[0].name, "Bo");
    assert.deepEqual(JSON.parse(await readFile(file("twice"), "utf8")), restored);
  });
});
