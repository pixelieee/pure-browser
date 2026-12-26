// The driver against small pages in a real headless Chrome with a throwaway profile. Each page is served from loopback
// by the test that needs it. Skips when no Chrome is installed (set WEBHAND_CHROME to one).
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

describe("in Chrome", { skip: chrome ? false : "no Chrome found (set WEBHAND_CHROME)" }, () => {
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
