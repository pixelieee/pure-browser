// Comments on the steps of a lesson. The page has its entries in another order every time and a newer one each time, so
// only the comment says which is meant. Judged by what the site was sent, in a real headless Chrome (skipped when none is
// installed).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { actions, connect, elements, findChrome } from "@pure-browser/driver";
import { Records, RoutineFiles, Routines } from "@pure-browser/routines";
import { lesson } from "../dist/routine/lesson.js";
import { startHarness } from "./routine-harness.mjs";

const chrome = findChrome();

describe("comments on steps", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let harness;
  let connection;
  const lines = [];
  before(async () => {
    harness = await startHarness();
    connection = await connect({ kind: "launch", headless: true });
  });
  after(async () => {
    await connection?.close();
    await harness?.close();
  });
  const saved = async () => JSON.parse(await readFile(harness.file("letters"), "utf8"));

  /** Opens the letter of the latest day, as an agent that has read the comment, and gives the number of its action. */
  const takeNewest = async () => {
    const { data } = await harness.ok("snapshot");
    let day;
    const refs = new Map();
    for (const line of data.lines) {
      day = /Day (\d+)/.exec(line)?.[1] ?? day;
      const ref = /button "Read" \[ref=(e\d+)\]/.exec(line)?.[1];
      if (ref) refs.set(Number(day), ref);
    }
    await harness.ok("click", { target: refs.get(Math.max(...refs.keys())) });
    return (await harness.history()).at(-1).number;
  };

  test("a comment is typed at the terminal, after the line of its step", async (t) => {
    const { site, home } = harness;
    site.letters = [3, 1, 2];
    let hear;
    let end;
    const ended = new Promise((resolve) => {
      end = resolve;
    });
    // A lesson goes on until it is ended, also when this test fails, and with it this file.
    t.after(() => end(false));
    const said = async (pattern) => {
      for (const limit = Date.now() + 30_000; !lines.some((line) => pattern.test(line)); await new Promise((resolve) => setTimeout(resolve, 30)))
        assert.ok(Date.now() < limit, `${pattern} did not come:\n${lines.join("\n")}`);
    };
    const context = {
      print: (line) => lines.push(line),
      ended: (listener) => {
        hear = listener;
        return ended;
      },
    };
    const routines = new Routines(new RoutineFiles(join(home, "routines")), new Records());
    const running = lesson(routines, connection.browser, "letters", `${site.origin}/letters`, context);
    running.catch(() => undefined);
    await said(/^1\. open/);
    const page = connection.browser.list().at(-1);
    const on = async (name, nth = 0) => {
      const found = (await elements.read(page)).elements.filter((element) => element.name === name)[nth];
      return page.refs.refFor(found.sessionId, found.backendNodeId);
    };
    await actions.click(page, { target: await on("Read") });
    await said(/^2\. click/);
    hear("my key is sk-abcdefghijklmnop1234");
    await said(/! The comment has something that looks like/);
    hear("open the newest one, whatever its day");
    await said(/comment on step 2: "open the newest one/);
    await actions.click(page, { target: await on("Title") });
    await actions.type(page, { text: "Ada" });
    await said(/^3\. fill/);
    hear("for Ada only");
    await said(/comment on step 3/);
    hear("write it in capitals: Ada");
    await said(/comment on step 3: "write it/);
    await actions.click(page, { target: await on("Keep") });
    await said(/^4\. click/);
    end(true);
    assert.equal(await running, true);
    assert.match(lines.at(-1), /2\. click on button "Read" near "Day 3"\n {3}comment: "open the newest one, whatever its day"\n3\./);
    // A text that was typed in the page is a parameter in a comment too.
    assert.match(lines.at(-1), /\n {3}comment: "write it in capitals: \{title\}"\n4\./);
    assert.doesNotMatch(await readFile(harness.file("letters"), "utf8"), /Ada|sk-/);
    site.take();
  });

  test("a run leaves the step to the agent, with the comment and what the step was", async () => {
    const { site, run, ok } = harness;
    await ok("routine", { do: "comment", name: "letters", step: 3, text: "" });
    for (const letters of [
      [1, 5, 3],
      [7, 3, 5],
      [3, 5, 7, 9],
    ]) {
      site.letters = letters;
      const values = { title: `Letter ${letters.length}` };
      const { text, data, failed } = await run("letters", values);
      assert.equal(failed, true);
      assert.deepEqual([data.stop.why, data.stop.step, site.take()], ["comment", 2, []]);
      assert.match(
        text,
        /2\. click on button "Read" near "Day 3": Not done, because its comment says how: "open the newest one, whatever its day"\nnext: do this step by hand as the comment says, then run it again with `from: 3`\./,
      );
      await takeNewest();
      const rest = await run("letters", values, { from: 3 });
      assert.equal(rest.failed, undefined, rest.text);
      const day = Math.max(...letters);
      assert.deepEqual(site.take(), [
        { path: "/api/read", day },
        { path: "/api/kept", day, title: values.title },
      ]);
    }
    // Both halves count as one run, so it still gets better.
    const { runs, current } = await saved();
    assert.deepEqual(
      runs.map(({ done, steps }) => [done, steps.map(({ step }) => step)]),
      Array(3).fill([true, [1, 3, 4]]),
    );
    assert.match(current.changes[0].text, /^step 3: not waited/);
  });

  test("the comment can be changed, taken away and brought back, and without it the run goes to the old one", async () => {
    const { site, run, ok, refused } = harness;
    const change = (text) => ok("routine", { do: "comment", name: "letters", step: 2, text });
    const { text } = await change("open the oldest one, and call it {title}");
    assert.match(
      text,
      /This version differs from the one before:\n {3}step 2: the comment is "open the oldest one, .*", it was "open the newest one/,
    );
    assert.match((await run("letters", { title: "Bo" })).data.stop.note, /call it Bo/);
    await refused({ do: "comment", name: "letters", step: 2, text: "use 4111 1111 1111 1111" }, /looks like a card number/);
    await change("");
    site.letters = [9, 3];
    site.take();
    await run("letters", { title: "Bo" });
    assert.deepEqual(site.take()[0], { path: "/api/read", day: 3 });
    assert.match((await ok("routine", { do: "restore", name: "letters" })).text, /comment: "open the oldest one, and call it \{title\}"/);
  });

  test("what only a step with a comment would enter need not be given", async () => {
    const { run, ok, refused } = harness;
    await ok("routine", { do: "comment", name: "letters", step: 3, text: "write today's date" });
    await refused({ do: "run", name: "letters" }, /Say in `parameters` what this is now: title/); // The comment on step 2 has it.
    await ok("routine", { do: "comment", name: "letters", step: 2, text: "open the newest one" });
    const { data } = await run("letters", {});
    assert.deepEqual([data.stop.why, data.stop.step], ["comment", 2]);
  });

  test("a step after a comment that is mended by hand goes to its new element", async () => {
    const { site, run, ok, agent } = harness;
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/form` }],
      ["fill", '"Name"', { text: "Ada" }],
      ["click", 'button "Save"', {}],
    );
    await ok("routine", { do: "save", name: "form", steps, parameters: { who: "Ada" } });
    await ok("routine", { do: "comment", name: "form", step: 2, text: "write the full name" });
    site.label = "Store";
    const go = async () => {
      await run("form", { who: "Bo" });
      await agent(["fill", '"Name"', { text: "Bo Lind" }]);
      return run("form", { who: "Bo" }, { from: 3 });
    };
    assert.equal((await go()).data.stop.why, "not_found");
    const [action] = await agent(["click", 'button "Store"', {}]);
    await ok("routine", { do: "mend", name: "form", step: 3, action });
    site.take();
    const { failed, text } = await go();
    assert.equal(failed, undefined, text);
    assert.match(text, /This run confirmed version 3/);
    assert.equal(site.take()[0].name, "Bo Lind");
  });
});
