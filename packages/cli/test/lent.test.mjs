// A program with a browser of its own: it brings a transport that the driver does not know, and lends tabs that it opened
// itself. Real headless Chrome behind it (skipped when none is installed).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { connectCdp, findChrome, launchChrome } from "@pure-browser/driver";
import { Session, findCommand } from "../dist/index.js";

const chrome = findChrome();

/** Names tabs and their sessions in its own way, as a program would that has a debugger for each tab. */
class ProgramTransport {
  #cdp;
  /** Our name of a session, by Chrome's. The sessions of frames inside a tab keep Chrome's. */
  #names = new Map();
  constructor(cdp) {
    this.#cdp = cdp;
  }
  #own = (targetId) => `view:${targetId}`;
  #theirs = (targetId) => targetId.slice("view:".length);
  #attached = ({ targetId, sessionId }) => {
    this.#names.set(sessionId, `debugger:${targetId}`);
    return { targetId: this.#own(targetId), sessionId: `debugger:${targetId}` };
  };
  // A tab that is lent again has its old name and a new session.
  #session = (name) => [...this.#names].findLast(([, own]) => own === name)?.[0] ?? name;
  openPage = async (group) => this.#attached(await this.#cdp.openPage(group));
  adoptPage = async (targetId) => this.#attached(await this.#cdp.adoptPage(this.#theirs(targetId)));
  closePage = (targetId) => this.#cdp.closePage(this.#theirs(targetId));
  releasePage = (targetId) => this.#cdp.releasePage(this.#theirs(targetId));
  send = (name, ...call) => this.#cdp.send(this.#session(name), ...call);
  onEvent = (hear) => this.#cdp.onEvent((event) => hear({ ...event, sessionId: this.#names.get(event.sessionId) ?? event.sessionId }));
  onPageOpened = (hear) =>
    this.#cdp.onPageOpened(({ targetId, openerTargetId, url }) =>
      hear({ targetId: this.#own(targetId), openerTargetId: this.#own(openerTargetId), url }),
    );
  onPageGone = (hear) => this.#cdp.onPageGone((targetId, reason) => hear(this.#own(targetId), reason));
  isClosed = () => this.#cdp.isClosed();
  close = () => this.#cdp.close();
}

describe("a transport from outside", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let home;
  let program;
  /** The program's own connection, which outlives every session. */
  let own;
  let session;
  const run = (command, args = {}) => findCommand(command).run(session, args);
  const html = `data:text/html,${encodeURIComponent('<button onclick="this.textContent = `Bought`">Buy</button><a href="about:blank" target="_blank">More</a>')}`;
  const openTab = async () => (await own.send("", "Target.createTarget", { url: html })).targetId;
  const tabs = async () => (await own.send("", "Target.getTargets")).targetInfos;
  const isOpen = async (targetId) => (await tabs()).some((tab) => tab.targetId === targetId);

  before(async () => {
    home = await mkdtemp(join(tmpdir(), "pure-browser-lent-"));
    program = await launchChrome({ headless: true });
    own = await connectCdp(program.webSocketUrl);
  });
  beforeEach(() => {
    const open = async () => new ProgramTransport(await connectCdp(program.webSocketUrl));
    session = new Session("t", { kind: "transport", open, describe: "a program" }, home);
  });
  after(async () => {
    await own?.close();
    await program?.close();
    await rm(home, { recursive: true, force: true });
  });

  test("opens, reads and clicks, and closes what it opened", async () => {
    await run("open", { url: html });
    const page = await session.page();
    const { data } = await run("snapshot");
    const ref = /button "Buy" \[ref=(e\d+)\]/.exec(data.lines.join("\n"))[1];
    assert.match((await run("click", { target: ref })).text, /\+ button "Bought"/);
    assert.match((await run("status")).text, /browser: a program/);
    // Chrome answers that it will close a tab, and says when it has.
    const tab = page.targetId.slice("view:".length);
    const closed = new Promise((resolve) => own.onPageGone((targetId) => targetId === tab && resolve()));
    await session.close();
    await closed;
    assert.equal(await isOpen(tab), false);
  });

  test("a lent tab is used like any other, and stays open when the session ends", async () => {
    const tab = await openTab();
    const browser = await session.browser();
    const page = await browser.adoptPage(`view:${tab}`);
    assert.equal(await browser.adoptPage(`view:${tab}`), page);
    await run("snapshot");
    assert.match((await run("click", { target: "button" })).text, /\+ button "Bought"/);
    // The user may have opened a tab from a lent one, so it is not closed either.
    const { data } = await run("click", { target: "a" });
    assert.equal(data.effects.opened.length, 1);
    const popup = browser.page(data.effects.opened[0].pageId).targetId.slice("view:".length);
    await session.close();
    assert.deepEqual([await isOpen(tab), await isOpen(popup)], [true, true]);
  });

  test("`close` lets go of a lent tab, and it can be lent again", async () => {
    const tab = await openTab();
    const browser = await session.browser();
    const page = await browser.adoptPage(`view:${tab}`);
    assert.equal((await run("close")).text, `let go of ${page.id}; no pages open`);
    const after = (await tabs()).find((one) => one.targetId === tab);
    assert.equal(after?.attached, false);
    assert.notEqual(await browser.adoptPage(`view:${tab}`), page);
    assert.match((await run("text")).text, /Buy/);
    await session.close();
    assert.equal(await isOpen(tab), true);
  });
});
