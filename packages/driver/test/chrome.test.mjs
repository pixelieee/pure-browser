// The driver against small pages in a real headless Chrome with a throwaway profile. Each page is served from loopback
// by the test that needs it. Skips when no Chrome is installed (set WEBHAND_CHROME to one).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { actions, connect, findChrome } from "../dist/index.js";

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
