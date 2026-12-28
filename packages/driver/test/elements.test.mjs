// Finding an element again by what it is, on pages in a real headless Chrome. Skips when no Chrome is installed.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { actions, connect, elements, findChrome, observe } from "../dist/index.js";

const chrome = findChrome();
const shop = (...items) => `<ul>${items.map((item) => `<li><b>${item}</b> 2.50 <button>Add</button></li>`).join("")}</ul>`;

describe("elements", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let connection;
  let page;
  let server;
  let html = "";
  before(async () => {
    server = createServer((request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(request.url === "/frame" ? "<button>Pay</button>" : html);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    connection = await connect({ kind: "launch", headless: true });
    page = await connection.browser.newPage();
  });
  after(async () => {
    await connection?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
  });

  const origin = () => `http://127.0.0.1:${server.address().port}`;
  const open = async (text) => {
    html = text;
    await actions.navigate(page, `${origin()}/`);
    return elements.read(page);
  };
  const wanted = (more) => ({ role: "button", path: [], origin: origin(), ...more });
  /** What `find` gives, with the id of the element that it found. */
  const found = async (reading, more) => {
    const result = await elements.find(page, reading, wanted(more));
    return result.kind === "one" ? page.callOn(result.element, "function () { return this.id; }") : result;
  };

  test("reads what can be acted on, with the named parts around it", async () => {
    const reading = await open(`<form aria-label="Address"><label>Street <input></label><button disabled>Save</button></form>
      <iframe title="Help" srcdoc="<a href='/x'>Read more</a>"></iframe><p>Only text</p>`);
    assert.deepEqual(
      reading.elements.map(({ role, name, path, disabled }) => [role, name, path, disabled]),
      [
        ["textbox", "Street", ["Address"], false],
        ["button", "Save", ["Address"], true],
        ["link", "Read more", ["Help"], false],
      ],
    );
    assert.ok(reading.elements.every((element) => element.origin === origin()));
  });

  test("a text beside it tells two that are alike apart, in any order", async () => {
    let reading = await open(shop("Blue pen", "Red pen"));
    const [blue, red] = reading.elements;
    assert.deepEqual(
      reading.beside(blue).filter((one) => one.where === "listitem"),
      [
        { where: "listitem", text: "Blue pen" },
        { where: "listitem", text: "2.50" },
      ],
    );
    assert.equal(reading.beside(red)[0].text, "Red pen");
    assert.deepEqual(await found(reading, { name: "Add" }), { kind: "several", count: 2 });

    reading = await open('<ul><li>Red pen <button id="red">Add</button></li><li>Blue pen <button id="blue">Add</button></li></ul>');
    assert.equal(await found(reading, { name: "Add", beside: { where: "listitem", text: "Blue pen" } }), "blue");
    // Sold out: the one button that is left belongs to another item.
    reading = await open("<ul><li>Red pen <button>Add</button></li><li>Blue pen, sold out</li><li>Blue pen</li></ul>");
    assert.deepEqual(await found(reading, { name: "Add", beside: { where: "listitem", text: "Blue pen" } }), { kind: "none" });
  });

  test("the heading above, the test id and the named part decide too", async () => {
    let reading = await open("<h2>Shipping</h2><label>Street <input></label><h2>Billing</h2><label>Street <input></label>");
    assert.equal(reading.beside(reading.elements[1]).at(-1).text, "Billing");
    reading = await open('<button data-testid="top" id="a">Save</button><button data-testid="bottom" id="b">Save</button>');
    assert.equal(await found(reading, { name: "Save", id: "data-testid=bottom" }), "b");
    assert.deepEqual(await found(reading, { name: "Save", id: "data-testid=gone" }), { kind: "several", count: 2 });
    reading = await open('<button id="a">OK</button><div role="dialog" aria-label="Delete it?"><p>For ever</p><button id="b">OK</button></div>');
    assert.equal(await found(reading, { name: "OK", path: ["Delete it?"] }), "b");
    assert.equal(reading.dialog(reading.elements[1]), "Delete it? For ever");
    assert.equal(reading.dialog(reading.elements[0]), undefined);
  });

  test("describes an element with what tells it apart, or says that nothing does", async () => {
    const handles = async (text) => {
      const reading = await open(text);
      return Promise.all(reading.elements.map((element) => elements.describe(page, element)));
    };
    const [only] = await handles('<button data-cy="go">Go</button>');
    assert.deepEqual(only, { id: "data-cy=go", secret: false, role: "button", name: "Go", path: [], origin: origin(), beside: [], ambiguous: false });
    const [blue] = await handles(shop("Blue pen", "Red pen"));
    assert.deepEqual([blue.ambiguous, blue.beside.map((one) => one.text)], [false, ["Blue pen", "Blue pen"]]);
    assert.deepEqual(
      (await handles("<button>Go</button><button>Go</button>")).map((one) => one.ambiguous),
      [true, true],
    );
    assert.deepEqual(
      (await handles('<button id="a">Go</button><button id="b">Go</button>')).map((one) => one.ambiguous),
      [false, false],
    );
    const paragraph = await page.resolve("html");
    assert.equal(await elements.describe(page, paragraph), undefined);
  });

  test("without a name, or with one that changes, only the id counts", async () => {
    const reading = await open('<button id="x"></button><button id="cart">Cart (3)</button>');
    assert.equal(await found(reading, { name: "", id: "id=x" }), "x");
    assert.deepEqual(await found(reading, { name: "", id: "id=y" }), { kind: "none" });
    assert.deepEqual(await found(reading, { name: "" }), { kind: "none" });
    assert.deepEqual(await found(reading, { name: "Cart (2)", id: "id=cart" }), { kind: "none" });
    assert.equal(await found(reading, { name: "Cart (2)", id: "id=cart", anyName: true }), "cart");
  });

  test("an element in a frame from another site has that site's origin, and is not taken for one of the page", async () => {
    html = `<button>Pay</button><iframe title="Card" src="http://localhost:${server.address().port}/frame"></iframe>`;
    await actions.navigate(page, `${origin()}/`);
    await observe.wait(page, { idle: true });
    const reading = await elements.read(page);
    const [own, other] = reading.elements;
    assert.deepEqual([own.origin, own.path], [origin(), []]);
    assert.deepEqual([other.origin, other.path], [`http://localhost:${server.address().port}`, ["Card"]]);
    const result = await elements.find(page, reading, wanted({ name: "Pay" }));
    assert.equal(result.kind === "one" && result.element, own);
  });

  test("tells which fields take a secret", async () => {
    const reading = await open(`<input type="password" aria-label="a"><input autocomplete="one-time-code" aria-label="b">
      <input autocomplete="cc-number" aria-label="c"><input autocomplete="email" aria-label="d">`);
    const secret = await Promise.all(reading.elements.map(async (element) => (await elements.identify(page, element)).secret));
    assert.deepEqual(secret, [true, true, true, false]);
  });
});
