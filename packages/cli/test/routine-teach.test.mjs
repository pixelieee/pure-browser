// Routines that a user shows once, and that are then run five times with other values, judged by what the site was sent.
// The user is played with real input events, which Chrome marks as trusted like those of a hand. In a real headless
// Chrome with a throwaway profile; skips when no Chrome is installed.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { actions, connect, elements, findChrome } from "@pure-browser/driver";
import { RoutineFiles } from "../dist/routine/file.js";
import { lesson } from "../dist/routine/lesson.js";
import { Records } from "../dist/routine/record.js";
import { Routines } from "../dist/routine/store.js";
import { ended } from "../dist/routine/terminal.js";
import { startHarness } from "./routine-harness.mjs";

const chrome = findChrome();
const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));
const PEOPLE = ["Bo Lind", "Cleo Roy", "Dan Oh", "Eve Marsh", "Finn Bay"];

test("teaching needs a person at a terminal", () => {
  const { status, stdout } = spawnSync(process.execPath, [MAIN, "teach", "x", "http://127.0.0.1:1/"], { encoding: "utf8", input: "\r" });
  assert.equal(status, 2);
  assert.match(stdout, /Only a person at a terminal can teach/);
});

test("Enter in the terminal saves; Esc, Ctrl+C and a closed terminal do not", async () => {
  for (const [key, save] of [
    ["\r", true],
    ["\u001b", false],
    ["\u0003", false],
    [undefined, false],
  ]) {
    const raw = [];
    const input = Object.assign(new PassThrough(), { setRawMode: (on) => raw.push(on) });
    const answer = ended(input);
    input.write("x");
    if (key) input.write(key);
    else input.end();
    assert.equal(await answer, save);
    assert.deepEqual(raw, [true, false]);
  }
});

describe("teaching", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let close;
  let home;
  let site;
  let ok;
  let agent;
  let run;
  let file;
  let connection;
  let routines;
  before(async () => {
    ({ close, home, site, ok, agent, run, file } = await startHarness());
    connection = await connect({ kind: "launch", headless: true });
    routines = new Routines(new RoutineFiles(join(home, "routines")), new Records());
  });
  after(async () => {
    await connection?.close();
    await close?.();
  });
  beforeEach(() => Object.assign(site, { sent: [], label: "Save", fails: false }));

  /** One lesson. `show` is what the user does; gives what the terminal said. */
  const teach = async (name, path, show, save = true) => {
    const lines = [];
    let end;
    const ended = new Promise((resolve) => {
      end = resolve;
    });
    const known = new Set(connection.browser.list());
    const waitFor = async (found, what) => {
      for (const limit = Date.now() + 30_000; !found(); await new Promise((resolve) => setTimeout(resolve, 30)))
        assert.ok(Date.now() < limit, `${what} did not come:\n${lines.join("\n")}`);
    };
    const running = lesson(routines, connection.browser, name, `${site.origin}${path}`, { print: (line) => lines.push(line), ended: () => ended });
    running.catch(() => undefined);
    /** A lesson goes on until it is ended, and with it this file. */
    const failed = (error) => {
      end(false);
      throw error;
    };
    await waitFor(() => lines.some((line) => /^1\. open/.test(line)), "the lesson").catch(failed);
    /** The newest tab, and the hand on it: the element is looked for as a user would, and each step's line is awaited. */
    const page = () => connection.browser.list().findLast((one) => !known.has(one));
    const user = {
      page,
      said: (pattern) => waitFor(() => lines.some((line) => pattern.test(line)), String(pattern)),
      on: async (role, name, nth = 0) => {
        let found;
        const look = async () => {
          found = (await elements.read(page())).elements.filter((element) => element.role === role && element.name === name && !element.disabled)[
            nth
          ];
        };
        for (const limit = Date.now() + 5000; !found && Date.now() < limit; ) await look();
        assert.ok(found, `no ${role} ${name}`);
        return page().refs.refFor(found.sessionId, found.backendNodeId);
      },
      click: async (...what) => actions.click(page(), { target: await user.on(...what) }),
      type: async (text, ...what) => {
        await actions.click(page(), { target: await user.on(...what) });
        await actions.press(page(), { keys: "Control+a" });
        await actions.type(page(), { text });
      },
      press: async (keys, ...what) => actions.press(page(), { ...(what.length ? { target: await user.on(...what) } : {}), keys }),
    };
    await show(user).catch(failed);
    end(save);
    const saved = await running;
    for (const one of connection.browser.list()) if (!known.has(one)) await connection.browser.closePage(one.id);
    return { saved, text: lines.join("\n") };
  };
  /** Runs it once for each set of values. Every run must get to the end and send exactly `sent`. */
  const repeat = async (name, runs, more = {}) => {
    site.take();
    const looks = [];
    for (const { values, sent } of runs) {
      const { text, data, failed } = await run(name, values, more);
      assert.equal(failed, undefined, text);
      assert.deepEqual(site.take(), sent, text);
      looks.push(data.looks);
    }
    return looks;
  };

  test("a plain form", async () => {
    const { text } = await teach("form", "/form", async (user) => {
      await user.type("Ada Moss", "textbox", "Name");
      await user.press("Tab");
      await actions.type(user.page(), { text: "ada@example.test" });
      // By its first letter: an arrow key opens a menu of the system on macOS, which no input event reaches.
      await user.press("b", "combobox", "Colour");
      await user.click("checkbox", "News");
      await user.click("button", "Save");
    });
    assert.match(text, /^RECORDING what you do on http:/);
    assert.match(
      text,
      /2\. fill \{name\} on textbox "Name"\n3\. fill \{mail\} on textbox "Mail"\n4\. select "Blue" on combobox "Colour"\n5\. check on checkbox "News"\n6\. click on button "Save"\n/,
    );
    assert.doesNotMatch(await readFile(file("form"), "utf8"), /Ada|ada@/);
    const looks = await repeat(
      "form",
      PEOPLE.map((name) => ({
        values: { name, mail: "x@example.test" },
        sent: [{ path: "/people", name, mail: "x@example.test", colour: "Blue", news: "yes" }],
      })),
    );
    assert.deepEqual(looks, [5, 5, 1, 1, 1]);
  });

  test("a page that builds itself, with a name that holds what was typed", async () => {
    const { text } = await teach("app", "/app", async (user) => {
      await user.click("button", "New contact");
      await user.type("Ada", "textbox", "Full name");
      await user.type("Oslo", "textbox", "City");
      await user.click("button", "Save");
      await user.click("button", "Rename Ada");
    });
    assert.match(text, /6\. click on button "Rename \{full-name\}"/);
    await repeat(
      "app",
      PEOPLE.map((name) => ({
        values: { "full-name": name, city: "Rome" },
        sent: [
          { path: "/api/contacts", name, city: "Rome" },
          { path: "/api/renamed", name },
        ],
      })),
    );
  });

  test("a form in a frame, beside a button of the same name", async () => {
    await teach("frame", "/framed", async (user) => {
      await user.type("Good", "textbox", "Opinion");
      await user.click("button", "Save", 1);
      await user.said(/3\. click/);
    });
    await repeat(
      "frame",
      PEOPLE.map((opinion) => ({ values: { opinion }, sent: [{ path: "/api/opinions", opinion }] })),
    );
  });

  test("a page that is late, and a link that leads on", async () => {
    await teach("late", "/late", async (user) => {
      await user.type("pen", "textbox", "Word");
      await user.click("button", "Look up");
      await user.click("link", "See people");
    });
    await repeat(
      "late",
      PEOPLE.map((word) => ({ values: { word }, sent: [{ path: "/api/words", word }] })),
    );
    assert.equal(site.gets.at(-1), "/people");
  });

  test("equal buttons, in another order every time", async () => {
    const { text } = await teach("shop", "/shop", async (user) => {
      const { elements: all } = await elements.read(user.page());
      const reading = await elements.read(user.page());
      const nth = all
        .filter(({ name }) => name === "Add")
        .findIndex((_, index) => {
          const add = reading.elements.filter(({ name }) => name === "Add")[index];
          return reading.beside(add).some((one) => one.text === "Blue pen");
        });
      await user.type("3", "textbox", "Amount", nth);
      await user.click("button", "Add", nth);
    });
    assert.match(text, /3\. click on button "Add" near "Blue pen"/);
    await repeat(
      "shop",
      ["1", "2", "3", "4", "5"].map((amount) => ({ values: { amount }, sent: [{ path: "/api/basket", item: "Blue pen", amount }] })),
    );
  });

  test("a question in the middle: asked before every run, and answered as shown", async () => {
    const { text } = await teach("note", "/notes", async (user) => {
      await user.type("Milk", "textbox", "Title");
      await user.click("button", "Delete");
      await user.said(/3\. click/);
      await user.page().handleDialog(true);
      await user.said(/4\. accept/);
      await user.click("button", "Add note");
    });
    assert.match(
      text,
      /3\. click on button "Delete" \(may not be possible to undo.*\n4\. accept the confirm "Delete the note \{title\}\?" \(may not/,
    );
    for (const title of PEOPLE) {
      const { data } = await run("note", { title });
      assert.deepEqual([data.stop.why, data.stop.steps], ["irreversible", [3, 4]]);
      assert.deepEqual(
        site.take().filter(({ title: sent }) => sent !== "Milk"),
        [],
      );
    }
    await repeat(
      "note",
      PEOPLE.map((title) => ({
        values: { title },
        sent: [
          { path: "DELETE /api/notes", title },
          { path: "/api/notes", title },
        ],
      })),
      { irreversible: [3, 4] },
    );
  });

  test("a label that changes after the lesson: stops, is mended, and goes on", async () => {
    await teach("label", "/form", async (user) => {
      await user.type("Ada", "textbox", "Name");
      await user.click("button", "Save");
    });
    const sent = (name) => [{ path: "/people", name, mail: "", colour: "Red" }];
    await repeat("label", [{ values: { name: "Bo" }, sent: sent("Bo") }]);
    site.label = "Store";
    const { data } = await run("label", { name: "Cleo" });
    assert.deepEqual([data.stop.why, data.stop.step, site.take()], ["not_found", 3, []]);
    const [action] = await agent(["click", 'button "Store"', {}]);
    assert.deepEqual(site.take(), sent("Cleo"));
    await ok("routine", { do: "mend", name: "label", step: 3, action });
    await repeat(
      "label",
      ["Dan", "Eve", "Finn"].map((name) => ({ values: { name }, sent: sent(name) })),
    );
  });

  test("another tab, a secret, another site, and what cannot be repeated", async () => {
    const { text } = await teach("tab", "/out", async (user) => {
      await user.click("link", "Open the form");
      await user.said(/Another tab is open/);
      await actions.click(user.page(), { target: "h1", button: "right" });
      await user.type("Ada", "textbox", "Name");
      await user.click("button", "Save");
    });
    assert.match(text, /! Not recorded: a right click cannot be repeated/);
    await repeat("tab", [{ values: { name: "Bo" }, sent: [{ path: "/people", name: "Bo", mail: "", colour: "Red" }] }]);

    const secret = await teach("secret", "/sign-in", async (user) => {
      await user.type("ada", "textbox", "User");
      await user.type("hunter2 hunter2", "textbox", "Password");
      await user.press("Enter");
      await user.said(/press "Enter"/);
      await actions.navigate(user.page(), `${site.elsewhere}/form`);
      await user.click("checkbox", "News");
    });
    assert.match(
      secret.text,
      /3\. the user: fill in "Password", which pure-browser does not keep\n4\. press "Enter" on textbox "Password"\n5\. the user: do what is needed at http:\/\/localhost/,
    );
    assert.doesNotMatch(secret.text + (await readFile(file("secret"), "utf8")), /hunter2/);
  });

  test("what the user typed is in no file, also not where only they can go on", async () => {
    const { text } = await teach("twins", "/twins", async (user) => {
      await user.type("Ada", "textbox", "Who");
      await user.click("button", "Greet Ada", 1);
      await user.click("button", "Ask");
      await user.said(/4\. click/);
      await user.page().handleDialog(true, "seven");
      await user.said(/5\. accept/);
      await user.page().handleDialog(true, "4711");
      await user.said(/6\. /);
    });
    assert.match(text, /3\. the user: click on button "Greet \{who\}"\n {3}! .*nothing tells them apart\./);
    assert.match(text, /5\. accept the prompt "How many\?".*\n6\. the user: answer the prompt "Your PIN code\?", which pure-browser does not keep/);
    const saved = JSON.parse(await readFile(file("twins"), "utf8")).current.plan;
    assert.deepEqual(saved.parameters, ["who", "answer"]);
    assert.doesNotMatch(JSON.stringify(saved), /Ada|seven|4711/);
  });

  test("the command, from the first line to the end of its browser", async () => {
    const terminal = "data:text/javascript,process.stdin.isTTY = true; process.stdin.setRawMode = () => undefined;";
    const args = ["--import", terminal, MAIN, "teach", "typed", `${site.origin}/form`, "--browser", "launch"];
    const child = spawn(process.execPath, args, { env: { ...process.env, PURE_BROWSER_HOME: home } });
    const ending = once(child, "exit");
    let stdout = "";
    for await (const chunk of child.stdout) {
      stdout += chunk;
      if (/^1\. open/m.test(stdout) && !child.stdin.writableEnded) child.stdin.end("\u001b");
    }
    const [status] = await ending;
    assert.match(stdout, /^RECORDING what you do on [\s\S]*Recording has ended\.\nNothing was saved\.\n$/);
    assert.equal(status, 1);
  });

  test("a lesson that is thrown away, or in which nothing was done, saves nothing", async () => {
    const { saved, text } = await teach("gone", "/form", async (user) => user.click("checkbox", "News"), false);
    assert.equal(saved, false);
    assert.match(text, /Nothing was saved\.$/);
    await assert.rejects(
      teach("gone", "/form", async () => undefined),
      /No step was seen/,
    );
    await assert.rejects(readFile(file("gone")), /ENOENT/);
  });
});
