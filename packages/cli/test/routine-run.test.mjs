// Routines repeated with other values, and judged by what the site was sent. In a real headless Chrome with a throwaway
// profile; skips when no Chrome is installed.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { findChrome } from "@pure-browser/driver";
import { runRemote } from "../dist/index.js";
import { startHarness } from "./routine-harness.mjs";

const chrome = findChrome();

describe("running a routine", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let close;
  let home;
  let daemon;
  let site;
  let call;
  let ok;
  let refused;
  let refOf;
  let agent;
  let run;
  let file;
  before(async () => {
    ({ close, home, daemon, site, call, ok, refused, refOf, agent, run, file } = await startHarness());
  });
  after(() => close?.());
  beforeEach(() => Object.assign(site, { sent: [], label: "Save", fails: false }));

  test("a form: values become parameters, and the server gets the new ones", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/form` }],
      ["fill", '"Name"', { text: "Ada Moss" }],
      ["fill", '"Mail"', { text: "ada@example.test" }],
      ["select", '"Colour"', { value: "Blue" }],
      ["check", '"News"', {}],
      ["click", 'button "Save"', {}],
    );
    const saved = await ok("routine", { do: "save", name: "add-person", steps, parameters: { who: "Ada Moss", mail: "ada@example.test" } });
    assert.match(
      saved.text,
      /^Saved. add-person: 6 steps on http:\/\/127\.0\.0\.1:\d+, needs who, mail, version 1\n1\. open "http:.*\/form"\n2\. fill \{who\} on textbox "Name"\n/,
    );
    const text = await readFile(file("add-person"), "utf8");
    assert.doesNotMatch(text, /Ada|example\.test/);
    site.take();
    for (const who of ["Bo", "Cleo O'Neil", "李雷", 'D "Dee" <b>', "E&F=1"]) {
      const { text: report, failed } = await run("add-person", { who, mail: "x@example.test" });
      assert.equal(failed, undefined, report);
      assert.match(report, /^add-person: done, 6 steps, .*\n[\s\S]*6\. click on button "Save": done\n {3}write: POST .*\/people -> 303/);
      assert.deepEqual(site.take(), [{ path: "/people", name: who, mail: "x@example.test", colour: "Blue", news: "yes" }]);
    }
  });

  test("an app that builds its page itself, with new ids every time and a name that holds the value", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/app` }],
      ["click", '"New contact"', {}],
      ["fill", '"Full name"', { text: "Ada" }],
      ["fill", '"City"', { text: "Rome" }],
      ["click", 'button "Save"', {}],
      ["click", '"Rename Ada"', {}],
    );
    const saved = await ok("routine", { do: "save", name: "contact", steps, parameters: { who: "Ada", city: "Rome" } });
    assert.match(saved.text, /6\. click on button "Rename \{who\}"/);
    site.take();
    const { text, failed } = await run("contact", { who: "Bo", city: "Bonn" });
    assert.equal(failed, undefined, text);
    assert.deepEqual(site.take(), [
      { path: "/api/contacts", name: "Bo", city: "Bonn" },
      { path: "/api/renamed", name: "Bo" },
    ]);
  });

  test("a frame, a page that is late, and buttons that are alike in another order", async () => {
    const opinion = await agent(
      ["open", undefined, { url: `${site.origin}/framed` }],
      ["fill", 'textbox "Opinion"', { text: "good" }],
      ["click", ['button "Save"', 1], {}],
    );
    await ok("routine", { do: "save", name: "opinion", steps: opinion, parameters: { opinion: "good" } });
    await ok("open", { url: `${site.origin}/late` });
    await ok("wait", { selector: "button:enabled" });
    const word = await agent(["fill", 'textbox "Word"', { text: "sun" }], ["click", '"Look up"', {}]);
    await ok("wait", { text: "See people" });
    word.push(...(await agent(["click", '"See people"', {}])));
    await ok("routine", { do: "save", name: "word", steps: word, parameters: { word: "sun" } });
    const add = async () => {
      await ok("open", { url: `${site.origin}/shop` });
      const { lines } = (await ok("snapshot", {})).data;
      const blue = lines.findIndex((line) => line.includes("Blue pen"));
      const [amount, button] = lines.slice(blue).flatMap((line) => /\[ref=(e\d+)\]/.exec(line)?.[1] ?? []);
      await ok("fill", { target: amount, text: "3" });
      await ok("click", { target: button });
      return (await ok("routine", { do: "history" })).data.slice(-3).map(({ number }) => number);
    };
    const saved = await ok("routine", { do: "save", name: "pens", steps: await add(), parameters: { amount: "3" } });
    assert.match(saved.text, /3\. click on button "Add" near "Blue pen"/);
    site.take();
    for (const value of ["7", "8"]) {
      await run("opinion", { opinion: value });
      await ok("open", { url: `${site.origin}/late` });
      const { text, failed } = await run("word", { word: value });
      assert.equal(failed, undefined, text);
      await run("pens", { amount: value });
      assert.deepEqual(site.take(), [
        { path: "/api/opinions", opinion: value },
        { path: "/api/words", word: value },
        { path: "/api/basket", item: "Blue pen", amount: value },
      ]);
    }
  });

  test("a page that the routine opens itself, beside others", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/out` }],
      ["click", '"Open the form"', {}],
      ["fill", '"Name"', { text: "Ada" }],
      ["click", 'button "Save"', {}],
    );
    const saved = await ok("routine", { do: "save", name: "popup", steps, parameters: { who: "Ada" } });
    assert.match(saved.text, /3\. fill \{who\} on textbox "Name" \(on page 2\)/);
    site.take();
    const { data } = await ok("tabs", {});
    const { text, failed } = await run("popup", { who: "Bo" }, { page: data.pages.at(-2).pageId });
    assert.equal(failed, undefined, text);
    assert.match(text, /2\. click on link "Open the form": done\n {3}opened: p\d+/);
    assert.deepEqual(
      site.take().map((one) => one.name),
      ["Bo"],
    );
    for (const { pageId } of (await ok("tabs", {})).data.pages.slice(1)) await ok("close", { id: pageId });
  });

  test("a changed label stops the run, and nothing after it is done", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/form` }],
      ["fill", '"Name"', { text: "Ada" }],
      ["click", 'button "Save"', {}],
    );
    await ok("routine", { do: "save", name: "short", steps, parameters: { who: "Ada" } });
    site.take();
    site.label = "Store";
    const { text, failed, data } = await call("routine", { do: "run", name: "short", parameters: { who: "Bo" } }).then(({ output }) => output);
    assert.equal(failed, true);
    assert.match(
      text,
      /^short: stopped at step 3 of 3\n1\. .*: done\n2\. .*: done\n3\. click on button "Save": There is no button "Save" on the page\.\nnext: take a snapshot/,
    );
    assert.equal(data.stop.why, "not_found");
    assert.deepEqual(site.take(), []);
    await agent(["click", 'button "Store"', {}]);
    assert.deepEqual(site.take(), [{ path: "/people", name: "Bo", mail: "", colour: "Red" }]);
  });

  test("steps that cannot be undone are asked before the first one, all at once, in every run", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/notes` }],
      ["fill", '"Title"', { text: "old" }],
      ["click", '"Delete"', {}],
      ["dialog", undefined, { choice: "accept" }],
      ["fill", '"Title"', { text: "new" }],
      ["click", '"Add note"', {}],
    );
    await ok("routine", { do: "save", name: "swap", steps, parameters: { old: "old", new: "new" } });
    site.take();
    site.gets = [];
    const parameters = { old: "b", new: "c" };
    for (const irreversible of [undefined, [3]]) {
      const { text, data } = await run("swap", parameters, irreversible ? { irreversible } : {});
      assert.deepEqual([data.done, data.stop.why, data.stop.steps], [[], "irreversible", irreversible ? [4] : [3, 4]], text);
      assert.match(text, /Nothing was done in this run\.\nnext: if the user has asked for exactly this/);
    }
    assert.deepEqual([site.gets, site.take()], [[], []]);
    const { text, failed } = await run("swap", parameters, { irreversible: [3, 4] });
    assert.equal(failed, undefined, text);
    assert.match(text, /4\. accept the confirm "Delete the note \{old\}\?" \(may not/);
    assert.deepEqual(site.take(), [
      { path: "DELETE /api/notes", title: "b" },
      { path: "/api/notes", title: "c" },
    ]);
  });

  test("a dialog that is not in the routine is not answered", async () => {
    const steps = await agent(["open", undefined, { url: `${site.origin}/notes` }], ["fill", '"Title"', { text: "a" }], ["click", '"Add note"', {}]);
    await ok("routine", { do: "save", name: "note", steps, parameters: { title: "a" } });
    await ok("fill", { target: await refOf('"Title"'), text: "keep" });
    await ok("click", { target: await refOf('"Delete"') });
    site.take();
    const { data, text } = await run("note", { title: "b" }, { from: 2 });
    assert.equal(data.stop.why, "dialog");
    assert.match(text, /The page shows a confirm that this step does not expect: "Delete the note keep\?"\. It was not answered\./);
    await ok("dialog", { choice: "dismiss" });
    assert.deepEqual(site.take(), []);
  });

  test("another origin stops the run, and a parameter cannot change the origin", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/people?q=Ada%20Moss` }],
      ["click", '"New person"', {}],
      ["fill", '"Name"', { text: "Ada Moss" }],
    );
    const saved = await ok("routine", { do: "save", name: "find", steps, parameters: { who: "Ada Moss" } });
    assert.match(saved.text, /1\. open "http:\S+\/people\?q=\{who\}"/);
    site.gets = [];
    await run("find", { who: "a&b=c/../@evil.test" });
    assert.equal(site.gets[0], "/people?q=a%26b%3Dc%2F..%2F%40evil.test");
    await ok("open", { url: `${site.elsewhere}/form` });
    const { data, text } = await run("find", { who: "x" }, { from: 3 });
    assert.equal(data.stop.why, "page");
    assert.match(text, /The page is at "http:\/\/localhost:\d+", but this step belongs to "http:\/\/127\.0\.0\.1:\d+"/);
  });

  test("a server that refuses, or a click that sends nothing, is not taken for done", async () => {
    const steps = await agent(["open", undefined, { url: `${site.origin}/notes` }], ["click", '"Add note"', {}], ["fill", '"Title"', { text: "x" }]);
    await ok("routine", { do: "save", name: "fails", steps });
    site.fails = true;
    const { data, text } = await run("fails", {});
    assert.deepEqual([data.stop.why, data.stop.step], ["failed", 2]);
    assert.match(text, /2\. click on button "Add note": sent\n {3}write: POST .* -> 500 .*\n {3}Its site did not accept what it sent\./);
  });

  test("a step that only the user can do stops the run, and `from` goes on after it", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/sign-in` }],
      ["fill", '"User"', { text: "ada" }],
      ["fill", '"Password"', { text: "hunter2 hunter2" }],
      ["click", '"Go on"', {}],
    );
    await ok("routine", { do: "save", name: "sign-in", steps, parameters: { user: "ada" } });
    site.take();
    const { data, text } = await run("sign-in", { user: "bo" });
    assert.deepEqual([data.stop.why, data.stop.step], ["user", 3]);
    assert.match(text, /next: ask the user to do it, then run it again with `from: 4`/);
    await run("sign-in", { user: "bo" }, { from: 4 });
    assert.deepEqual(site.take(), [{ path: "/people", name: "bo", password: "" }]);
  });

  test("the arguments of a run are checked", async () => {
    await refused({ do: "run" }, /`run` needs `name`/);
    await refused({ do: "run", name: "add-person", parameters: { who: "x" } }, /Say in `parameters` what this is now: mail/);
    await refused({ do: "run", name: "add-person", parameters: { who: "x", mail: "y", x: "z" } }, /It has no parameter "x"/);
    await refused({ do: "run", name: "add-person", parameters: { who: "x", mail: "y" }, from: 7 }, /It has the steps 1 to 6/);
  });

  test("a cancelled run stops, and the next answer says how far it came", async () => {
    site.label = "Store"; // So that its last step waits.
    site.gets = [];
    const gone = new AbortController();
    const args = { do: "run", name: "short", parameters: { who: "Bo" } };
    const running = runRemote(daemon.state, "routine", args, { signal: gone.signal });
    while (!site.gets.includes("/form")) await call("status", {});
    gone.abort();
    await assert.rejects(running);
    let notes;
    while (!notes) ({ notes } = await call("status", {}));
    assert.match(notes[0], /`routine` was cancelled too late to stop it[\s\S]*short: stopped at step \d of 3[\s\S]*The call was cancelled/);
    assert.deepEqual(site.take(), []);
  });

  test("the limits of the caller hold for every run, whatever the file says", async () => {
    await run("short", { who: "x" });
    const text = await readFile(file("short"), "utf8");
    // Somebody edits the file: other schemes are no routine, and a file is refused like any other upload.
    await writeFile(file("short"), text.replace(`"origin": "${site.origin}",\n     "value"`, '"origin": "file://",\n     "value"'));
    await refused({ do: "run", name: "short", parameters: { who: "x" } }, /cannot be understood as a routine/);
    const plan = JSON.parse(text);
    Object.assign(plan.current.plan.steps[2], { do: "upload", value: { kind: "text", text: join(home, "secret.txt") } });
    await writeFile(join(home, "secret.txt"), "s");
    await writeFile(file("short"), JSON.stringify(plan));
    site.gets = [];
    const error = await refused({ do: "run", name: "short", parameters: { who: "x" } }, /There is no working folder/);
    assert.deepEqual([error.code, site.gets], ["NOT_ALLOWED", []]);
    // The mark of a step that cannot be undone can be taken out of the file, but its name is judged again.
    plan.current.plan.steps[2] = { ...JSON.parse(text).current.plan.steps[2], irreversible: undefined };
    plan.current.plan.steps[2].target.name.text = "Delete all";
    await writeFile(file("short"), JSON.stringify(plan));
    assert.equal((await run("short", { who: "x" })).data.stop.why, "irreversible");
  });
});
