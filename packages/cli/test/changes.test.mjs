// What an action reports as changed on the page.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { findChrome } from "@pure-browser/driver";
import { Session, findCommand } from "../dist/index.js";

const chrome = findChrome();

describe("page changes", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let home;
  let session;
  let page;
  const run = (command, args) => findCommand(command).run(session, args);

  before(async () => {
    home = await mkdtemp(join(tmpdir(), "pure-browser-changes-"));
    session = new Session("t", { kind: "launch", headless: true }, home);
    page = await (await session.browser()).newPage();
  });
  after(async () => {
    await session?.close();
    await rm(home, { recursive: true, force: true });
  });
  /** A page with a button for each of 800 lines; the first one changes the text of line 700. */
  const long = async () => {
    await page.evaluate(`document.body.innerHTML = Array.from({ length: 800 }, (_, i) => '<button id=b' + i + '>Line ' + i + '</button>').join('');
      b0.onclick = () => { b700.textContent = 'Sold out'; }; 0`);
    await run("snapshot", {});
  };

  test("a change below the lines that a snapshot shows is reported", async () => {
    await long();
    const { text, data } = await run("click", { target: "#b0" });
    assert.deepEqual(
      data.changes.map((line) => line.replace(/ \[ref=e\d+\]/, "")),
      ['- button "Line 700"', '+ button "Sold out"'],
    );
    assert.match(text, /Sold out/);
  });

  test("a page that cannot be read after an action is said, and the change is told next time", async () => {
    await long();
    const { state } = page;
    // The click asks for the state once, the snapshot after it a second time.
    let asked = 0;
    page.state = () => (++asked > 1 ? Promise.reject(new Error("The page went away.")) : state.call(page));
    const { text, data } = await run("click", { target: "#b0" }).finally(() => {
      page.state = state;
    });
    assert.match(text, /^ok .*\npage changes: not known, the page could not be read: .*Take a snapshot\.$/s);
    assert.match(data.changes.unread, /went away/);
    const { data: next } = await run("snapshot", { diff: true });
    assert.equal(next.changes.length, 2);
  });

  test("many changes are cut, and counted", async () => {
    await long();
    await page.evaluate("b0.onclick = () => { for (const b of document.querySelectorAll('button')) b.textContent += '!'; }; 0");
    const { data } = await run("click", { target: "#b0" });
    assert.equal(data.changes.length, 61);
    assert.equal(data.changes[60], "… 1540 more changed lines (take a snapshot)");
  });
});
