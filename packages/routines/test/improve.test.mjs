// The rules by which a routine learns from its runs, and the way back.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { learn, restore, versionToRun } from "../dist/improve.js";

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
