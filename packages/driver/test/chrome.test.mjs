// The driver against small pages in a real headless Chrome with a throwaway profile. Each page is served from loopback
// by the test that needs it. Skips when no Chrome is installed (set PURE_BROWSER_CHROME to one).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { actions, connect, findChrome, observe } from "../dist/index.js";

const chrome = findChrome();

/** Serves `routes` ("GET /path" -> handler or HTML text) while `use(origin)` runs. Anything else is a 404. */
async function serving(routes, use) {
  const server = createServer((request, response) => {
    const route = routes[`${request.method} ${request.url}`];
    if (typeof route === "function") return route(request, response);
    response.writeHead(route === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
    response.end(route ?? "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await use(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

describe("in Chrome", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let connection;
  let page;
  before(async () => {
    connection = await connect({ kind: "launch", headless: true });
    page = await connection.browser.newPage();
  });
  after(() => connection?.close());

  /** The ref in the first snapshot line containing `needle`. */
  const refOf = async (on, needle) => {
    const { lines } = await observe.snapshot(on);
    return /\[ref=(e\d+)\]/.exec(lines.find((line) => line.includes(needle)))[1];
  };

  test("a ref from an earlier document or another page is refused, even after a new snapshot", async () => {
    const clicked = [];
    const click = (name) => (_, response) => {
      clicked.push(name);
      response.end();
    };
    const button = (name) => `<button onclick="fetch('/clicked/${name}', { method: 'POST' })">${name}</button>`;
    const routes = {
      "GET /1": button("one"),
      "GET /2": button("two"),
      "POST /clicked/one": click("one"),
      "POST /clicked/two": click("two"),
    };
    await serving(routes, async (origin) => {
      const stale = (error) => error.code === "STALE_REF" && error.outcome === "not_applied";
      await actions.navigate(page, `${origin}/1`);
      const one = await refOf(page, "one");
      await actions.navigate(page, `${origin}/2`);
      const two = await refOf(page, "two");
      await assert.rejects(actions.click(page, { target: one }), stale);

      const other = await connection.browser.newPage();
      await actions.navigate(other, `${origin}/1`);
      const otherOne = await refOf(other, "one");
      await assert.rejects(actions.click(other, { target: two }), stale);
      assert.deepEqual(clicked, []);
      await actions.click(other, { target: otherOne });
      await actions.click(page, { target: two });
      assert.deepEqual(clicked, ["one", "two"]);
      await connection.browser.closePage(other.id);
    });
  });

  /** Opens one page of HTML and passes a function that evaluates an expression in it. */
  const onPage = (html, use) =>
    serving({ "GET /": html }, async (origin) => {
      await actions.navigate(page, `${origin}/`);
      return use((expression) => page.evaluate(expression));
    });
  const refused = (code, pattern) => (error) => {
    assert.equal(error.code, code, error.message);
    assert.equal(error.outcome, "not_applied");
    assert.match(error.message, pattern);
    return true;
  };

  test("type and press refuse a target that does not take the focus, and send nothing", async () => {
    // The page moves the focus on, as a focus trap does.
    const html = `<input id="real"><input id="trap" onfocus="document.getElementById('real').focus()"><div id="plain">text</div>
      <script>window.keys = 0; addEventListener('keydown', () => keys++);</script>`;
    await onPage(html, async (value) => {
      for (const target of ["#trap", "#plain"]) {
        await assert.rejects(actions.type(page, { target, text: "hello" }), refused("TARGET_NOT_INTERACTABLE", /did not take the focus/));
        await assert.rejects(actions.press(page, { target, keys: "x" }), refused("TARGET_NOT_INTERACTABLE", /did not take the focus/));
      }
      assert.equal(await value("document.getElementById('real').value + keys"), "0");
      await actions.press(page, { target: "#real", keys: "x" });
      await actions.type(page, { target: "#real", text: "yz" });
      assert.equal(await value("document.getElementById('real').value"), "xyz");
    });
  });

  test("type without a target refuses when the focus is not on a text field", async () => {
    await onPage('<button id="b">Go</button><input id="locked" readonly><input id="free">', async (value) => {
      await assert.rejects(actions.type(page, { text: "lost" }), refused("TARGET_NOT_EDITABLE", /not on a text field/));
      await value("document.getElementById('b').focus()");
      await assert.rejects(actions.type(page, { text: "lost" }), refused("TARGET_NOT_EDITABLE", /"id":"b"/));
      await value("document.getElementById('locked').focus()");
      await assert.rejects(actions.type(page, { text: "lost" }), refused("TARGET_NOT_EDITABLE", /read-only/));
      await actions.click(page, { target: "#free" });
      await actions.type(page, { text: "kept" });
      assert.equal(await value("document.getElementById('free').value"), "kept");
    });
  });

  test("type finds the focus in shadow roots and in cross-site frames", async () => {
    const frame = "<input id=inner autofocus>";
    const shadow = `<div id="host"></div><script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<input>';</script>`;
    await serving({ "GET /frame": frame }, async (origin) => {
      const other = origin.replace("127.0.0.1", "localhost");
      await onPage(`${shadow}<iframe src="${other}/frame"></iframe>`, async (value) => {
        await value("document.getElementById('host').shadowRoot.querySelector('input').focus()");
        await actions.type(page, { text: "in shadow" });
        assert.equal(await value("document.getElementById('host').shadowRoot.querySelector('input').value"), "in shadow");
        await actions.click(page, { target: await refOf(page, "textbox [ref=") });
        const { lines } = await observe.snapshot(page, { interactive: true });
        const framed = /\[ref=(e\d+)\]/.exec(lines.at(-1))[1];
        await actions.click(page, { target: framed });
        await actions.type(page, { text: "in frame" });
        await actions.type(page, { target: framed, text: "!" });
        assert.match((await observe.snapshot(page, { interactive: true })).lines.at(-1), /in frame!/);
      });
    });
  });

  test("a click reaches a cross-site frame in a tab that is not in front, or is refused", async () => {
    await serving({ "GET /frame": "<button onclick=\"this.textContent = 'pressed'\">inner</button>" }, async (origin) => {
      await onPage(`<iframe src="${origin.replace("127.0.0.1", "localhost")}/frame"></iframe>`, async () => {
        const front = await connection.browser.newPage();
        try {
          await page.send(page.sessionId, "Emulation.setFocusEmulationEnabled", { enabled: false });
          const inner = await refOf(page, "inner");
          await assert.rejects(actions.click(page, { target: inner }), refused("TARGET_NOT_INTERACTABLE", /hidden tab/));
          await page.send(page.sessionId, "Emulation.setFocusEmulationEnabled", { enabled: true });
          await actions.click(page, { target: inner });
          assert.ok(await refOf(page, "pressed"));
          // Every page starts that way: this one was in front once and is covered now.
          await actions.navigate(front, `${origin}/frame`);
          const cover = await connection.browser.newPage();
          assert.equal(await front.evaluate("document.visibilityState + document.hasFocus()"), "visibletrue");
          await connection.browser.closePage(cover.id);
        } finally {
          await connection.browser.closePage(front.id);
        }
      });
    });
  });

  test("fill warns when the field does not hold the text", async () => {
    const html = `<input id="short" maxlength="3"><input id="pin" type="password" maxlength="3"><input id="date" type="date">
      <input id="late" oninput="setTimeout(() => { this.value = this.value.toUpperCase(); })"><textarea id="area"></textarea>
      <div id="rich" contenteditable="true"></div>`;
    await onPage(html, async () => {
      const fill = (target, text) => actions.fill(page, { target, text });
      const short = await fill("#short", "abcdef");
      assert.deepEqual(short.result, { value: "abc", masked: false, matches: false });
      assert.match(short.warning, /does not hold the text you gave: it holds "abc"/);
      const pin = await fill("#pin", "s3cret");
      assert.match(pin.warning, /masked/);
      assert.ok(!JSON.stringify(pin).includes("s3c"));
      assert.match((await fill("#date", "12/25/2026")).warning, /holds nothing/);
      assert.match((await fill("#late", "abc")).warning, /holds "ABC"/);
      for (const [target, text] of [
        ["#short", "abc"],
        ["#pin", "s3c"],
        ["#date", "2026-12-25"],
        ["#area", "one\r\ntwo"],
        ["#rich", "one\ntwo  three"],
      ]) {
        assert.equal((await fill(target, text)).warning, undefined, `${target} ${text}`);
      }
    });
  });

  test("check warns when the page puts the box back", async () => {
    await onPage('<input id="box" type="checkbox" onclick="setTimeout(() => { this.checked = false; })">', async () => {
      const report = await actions.check(page, { target: "#box", checked: true });
      assert.deepEqual(report.result, { checked: false, changed: true });
      assert.match(report.warning, /not checked/);
    });
  });

  test("a form post that the server redirects is reported as a write", async () => {
    let posts = 0;
    const routes = {
      "GET /new": `<form method="post" action="/orders"><button id="order">Order</button></form>`,
      "POST /orders": (_, response) => {
        posts++;
        response.writeHead(303, { location: "/orders/1" });
        response.end();
      },
      "GET /orders/1": "<h1>Order #1</h1>",
    };
    await serving(routes, async (origin) => {
      await actions.navigate(page, `${origin}/new`);
      const report = await actions.click(page, { target: "#order" });
      assert.equal(posts, 1);
      assert.deepEqual(
        report.effects.writes.map(({ method, url, status, state }) => [method, url, status, state]),
        [["POST", `${origin}/orders`, 303, "finished"]],
      );
      assert.equal(report.effects.navigation.to, `${origin}/orders/1`);
      assert.equal(report.effects.navigation.status, 200);
    });
  });
});
