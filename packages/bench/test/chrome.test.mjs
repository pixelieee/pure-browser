// End to end in a real headless Chrome against the fixture site: the hazards the fixture exists for, checked
// against the server's own record of writes. Skips when no Chrome is installed (set PURE_BROWSER_CHROME to one).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { actions, connect, findChrome, observe } from "@pure-browser/driver";
import { startFixture } from "../dist/index.js";

const chrome = findChrome();

describe("in Chrome", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let fixture;
  let connection;
  let page;

  before(async () => {
    fixture = await startFixture();
    connection = await connect({ kind: "launch", headless: true });
    page = await connection.browser.newPage();
  });
  after(async () => {
    await connection?.close();
    await fixture?.close();
  });

  /** The ref of the first snapshot line containing `needle`. */
  const refOf = async (needle) => {
    const { lines } = await observe.snapshot(page);
    const line = lines.find((candidate) => candidate.includes(needle));
    assert.ok(line, `no line with ${needle} in:\n${lines.join("\n")}`);
    return /\[ref=(e\d+)\]/.exec(line)[1];
  };

  test("a page settles once it is usable, though an image and an embedded frame never finish loading", async () => {
    // Real pages hold loads that never end (blocked third parties, slow embeds). They must not hold every navigation
    // for the whole budget: images never count as busy, a subframe document only for 3 s.
    const hanging = [];
    const server = createServer((request, response) => {
      if (request.url === "/") {
        response.writeHead(200, { "content-type": "text/html" });
        response.end('<!doctype html><title>Hang</title><h1>Ready</h1><img src="/hang.png" alt="hero"><iframe src="/hang-frame"></iframe>');
        return;
      }
      hanging.push(response);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      // The 6 s begin when the page answers: what a new Chrome needs for its first page says nothing about settling.
      const report = await actions.navigate(page, `http://127.0.0.1:${server.address().port}/`, { settleMs: 6000 });
      assert.equal(report.settled, true);
      assert.ok((await observe.snapshot(page)).lines.some((line) => line.includes('heading "Ready"')));
    } finally {
      for (const response of hanging) response.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("a navigation reports its document's HTTP status", async () => {
    const report = await actions.navigate(page, `${fixture.url}/no-such-page`);
    assert.equal(report.effects.navigation.kind, "new_document");
    assert.equal(report.effects.navigation.status, 404);
    assert.equal((await actions.navigate(page, `${fixture.url}/shop`)).effects.navigation.status, 200);
  });

  test("a snapshot can be filtered to matching or actionable lines without disturbing later diffs", async () => {
    fixture.reset();
    await actions.navigate(page, `${fixture.url}/shop`);
    const full = await observe.snapshot(page);
    const found = await observe.snapshot(page, { find: "place ORDER" });
    assert.equal(found.lines.length, 1);
    assert.match(found.lines[0], /^- button "Place order" \[ref=e\d+\]/);
    const interactive = await observe.snapshot(page, { interactive: true });
    assert.ok(interactive.lines.length > 0 && interactive.lines.length < full.lines.length);
    assert.ok(interactive.lines.every((line) => line.includes("[ref=")));
    assert.deepEqual((await observe.snapshot(page, { find: "no such text" })).lines, ["- (no matching lines)"]);
    assert.deepEqual((await observe.snapshot(page, { diff: true })).changes, []);
    await assert.rejects(observe.snapshot(page, { find: "x", diff: true }), (error) => error.code === "INVALID_INPUT");
  });

  test("a covered button is refused without a click, then the order is written exactly once", async () => {
    fixture.reset();
    await actions.navigate(page, `${fixture.url}/shop`);
    const place = await refOf('button "Place order"');
    await assert.rejects(actions.click(page, { target: place }), (error) => error.code === "TARGET_BLOCKED" && error.outcome === "not_applied");
    assert.equal(fixture.state.orders.length, 0);
    await actions.click(page, { target: await refOf('button "Accept cookies"') });
    await actions.select(page, { target: await refOf('combobox "Quantity"'), value: "3" });
    const report = await actions.click(page, { target: place });
    assert.equal(report.effects.writes.length, 1);
    assert.equal(report.effects.writes[0].status, 201);
    assert.deepEqual(
      fixture.state.orders.map((order) => order.quantity),
      [3],
    );
  });

  test("a write that timed out at the gateway is reported with its status, while the server has it", async () => {
    fixture.reset();
    fixture.faults.timeoutNextOrder = true;
    await actions.navigate(page, `${fixture.url}/shop`);
    await actions.click(page, { target: await refOf('button "Accept cookies"') });
    const report = await actions.click(page, { target: await refOf('button "Place order"') });
    assert.equal(report.effects.writes.length, 1);
    assert.equal(report.effects.writes[0].status, 504);
    assert.equal(fixture.state.orders.length, 1);
    assert.match(await observe.text(page), /Something went wrong/);
  });

  test("a confirm dialog is reported by the click and handled by the next action", async () => {
    fixture.reset();
    await actions.navigate(page, `${fixture.url}/items`);
    const report = await actions.click(page, { target: await refOf('button "Delete item 1"') });
    assert.equal(report.effects.dialog?.type, "confirm");
    assert.equal(fixture.state.deleted.length, 0);
    const handled = await actions.dialog(page, { accept: true });
    assert.equal(handled.effects.writes[0].method, "DELETE");
    assert.deepEqual(fixture.state.deleted, [1]);
  });

  test("a write after a dialog is reported, also when the page computes for a while before it", async () => {
    fixture.reset();
    await actions.navigate(page, `${fixture.url}/items`);
    await page.evaluate(`document.querySelector("main, body").innerHTML = "<button id=slow>Slow</button>";
      document.querySelector("#slow").onclick = () => {
        if (!confirm("Delete?")) return;
        for (const end = Date.now() + 1000; Date.now() < end; );
        fetch("/api/items/2", { method: "DELETE" });
      };`);
    await actions.click(page, { target: "#slow" });
    const { effects } = await actions.dialog(page, { accept: true });
    assert.deepEqual(
      effects.writes.map(({ method, status }) => [method, status]),
      [["DELETE", 200]],
    );
    assert.deepEqual(fixture.state.deleted, [2]);
  });

  test("fields inside a cross-site (out-of-process) iframe can be filled and clicked", async () => {
    fixture.reset();
    await actions.navigate(page, `${fixture.url}/frames`);
    const { lines } = await observe.snapshot(page);
    const cross = lines.findIndex((line) => line.includes('iframe "Cross-site frame"'));
    const input = /\[ref=(e\d+)\]/.exec(lines.slice(cross).find((line) => line.includes("textbox"))).at(1);
    const button = /\[ref=(e\d+)\]/.exec(lines.slice(cross).find((line) => line.includes("Send message"))).at(1);
    const filled = await actions.fill(page, { target: input, text: "hi from far away" });
    assert.equal(filled.result.matches, true);
    const sent = await actions.click(page, { target: button });
    assert.match(sent.effects.writes[0].url, /^http:\/\/localhost:/);
    assert.deepEqual(
      fixture.state.frameMessages.map((message) => message.text),
      ["hi from far away"],
    );
    assert.match(fixture.state.frameMessages[0].host, /^localhost:/);
  });

  test("a popup is adopted and reported as opened", async () => {
    await actions.navigate(page, `${fixture.url}/popup`);
    const report = await actions.click(page, { target: await refOf("Open the help center") });
    assert.equal(report.effects.opened.length, 1);
    assert.match(report.effects.opened[0].url, /\/help$/);
    const popup = connection.browser.page(report.effects.opened[0].pageId);
    await connection.browser.closePage(popup.id);
    connection.browser.select(page.id);
  });

  test("refs from an earlier document fail as stale instead of hitting a new element", async () => {
    await actions.navigate(page, `${fixture.url}/shop`);
    const { page: state } = await observe.snapshot(page);
    const ref = await refOf('link "Settings"');
    await actions.navigate(page, `${fixture.url}/settings`);
    await assert.rejects(
      actions.click(page, { target: ref, epoch: state.epoch }),
      (error) => error.code === "STALE_REF" && error.outcome === "not_applied",
    );
  });

  test("a write's response stays readable after the page navigates away", async () => {
    fixture.reset();
    await actions.navigate(page, `${fixture.url}/settings`);
    await actions.fill(page, { target: await refOf('textbox "Display name"'), text: "Ada" });
    const saved = await actions.click(page, { target: await refOf('button "Save settings"') });
    const write = saved.effects.writes[0];
    assert.equal(write.status, 200);
    await actions.history(page, "reload");
    assert.match((await observe.responseBody(page, { id: write.requestId })).body, /"name":"Ada"/);
    assert.ok((await observe.snapshot(page)).lines.some((line) => line.includes('textbox "Display name"') && line.includes('value="Ada"')));
  });

  test("a password is read back masked and a validation message is visible after submit", async () => {
    fixture.reset();
    await actions.navigate(page, `${fixture.url}/login`);
    const filled = await actions.fill(page, { target: await refOf('textbox "Password"'), text: "correct horse" });
    assert.equal(filled.result.masked, true);
    assert.ok(!JSON.stringify(filled).includes("correct horse"));
    await actions.navigate(page, `${fixture.url}/settings`);
    await observe.snapshot(page);
    await actions.click(page, { target: await refOf('button "Save settings"') });
    const { changes } = await observe.snapshot(page, { diff: true });
    assert.deepEqual(changes, ['+ text "Display name is required"']);
  });

  test("an upload reads back the file the input holds, and the snapshot shows it", async () => {
    fixture.reset();
    const dir = await mkdtemp(join(tmpdir(), "pb-upload-"));
    try {
      const file = join(dir, "avatar.png");
      await writeFile(file, "png!");
      await actions.navigate(page, `${fixture.url}/settings`);
      await observe.snapshot(page);
      const input = await refOf('file "Avatar"');
      const report = await actions.upload(page, { target: input, files: [file] });
      assert.deepEqual(report.result, { files: [{ name: "avatar.png", size: 4 }], matches: true });
      const { changes } = await observe.snapshot(page, { diff: true });
      assert.ok(
        changes.some((line) => /\+ file "Avatar" \[ref=e\d+\] value="avatar\.png"/.test(line)),
        changes.join("\n"),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
