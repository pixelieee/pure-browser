// Watching a user, on pages in a real headless Chrome. The user is played with real input events, which Chrome marks as
// trusted like those of a hand. Skips when no Chrome is installed.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, afterEach, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { actions, connect, elements, findChrome, observe, outline, watch } from "../dist/index.js";

const chrome = findChrome();

describe("watch", { skip: chrome ? false : "no Chrome found (set WEBHAND_CHROME)" }, () => {
  let connection;
  let server;
  let port;
  let html = {};
  let stop;
  let page;
  let heard;
  before(async () => {
    server = createServer((request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html[request.url] ?? "<h1>Other</h1>");
    });
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;
    connection = await connect({ kind: "launch", headless: true });
  });
  after(async () => {
    await connection?.close();
    server?.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
  });
  afterEach(() => stop?.());

  const origin = () => `http://127.0.0.1:${port}`;
  const start = async (pages, more = {}) => {
    html = typeof pages === "string" ? { "/": pages } : pages;
    heard = [];
    page = await connection.browser.newPage();
    await actions.navigate(page, `${origin()}/`);
    stop = await watch(connection.browser, page, { origin: origin(), mayRead: () => true, hear: (one) => heard.push(one), ...more });
  };
  /** What was heard, once there is so much of it. */
  const until = async (count) => {
    const end = Date.now() + 5000;
    while (heard.length < count && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
    return heard.map(({ kind, element, value }) => [
      kind,
      ...(element ? [`${element.role} ${element.name}`] : []),
      ...(value === undefined ? [] : [value]),
    ]);
  };

  test("a click is described as it was, also when it takes its button away and leaves the page", async () => {
    await start(`<button onclick="this.remove(); location = '/next'"><b>Go now</b></button>`);
    await actions.click(page, { target: "button" });
    assert.deepEqual(await until(2), [["click", "button Go now"], ["loaded"]]);
  });

  test("texts, choices and ticks", async () => {
    await start(`<label>Who <input></label><label id=l>Agree <input type=checkbox></label><select aria-label="Size"><option>Small<option>Large</select>
      <div role=switch tabindex=0 aria-checked=true aria-label="Mail" onclick="this.ariaChecked='false'">x</div><button>End</button>`);
    await actions.type(page, { target: "label:first-child input", text: "Ada" });
    await actions.click(page, { target: "#l" });
    // The first letter chooses on every system. An arrow key opens a menu of the system on macOS, which no input event reaches.
    await actions.press(page, { target: "select", keys: "l" });
    await actions.click(page, { target: "div" });
    await actions.click(page, { target: "button" });
    assert.deepEqual(await until(5), [
      ["text", "textbox Who", "Ada"],
      ["check", "checkbox Agree"],
      ["select", "combobox Size", "Large"],
      ["uncheck", "switch Mail"],
      ["click", "button End"],
    ]);
  });

  test("a text halts nothing, since a key that comes during a halt is lost", async () => {
    await start("<input aria-label=Who>");
    let halts = 0;
    const off = connection.browser.transport.onEvent(({ sessionId, method }) => {
      if (sessionId === page.sessionId && method === "Debugger.paused") halts++;
    });
    await actions.type(page, { target: "input", text: "Ada" });
    assert.deepEqual(await until(1), [["text", "textbox Who", "Ada"]]);
    off();
    assert.equal(halts, 0);
  });

  test("Enter: sends a form, makes a new line, or is taken by the page", async () => {
    await start(`<form onsubmit="event.preventDefault()"><input aria-label="Find"><button>Look</button></form><textarea aria-label="Note"></textarea>
      <textarea aria-label="Chat" onkeydown="if (event.key === 'Enter') { event.preventDefault(); this.value = ''; }"></textarea>`);
    await actions.type(page, { target: "input", text: "pen" });
    await actions.press(page, { target: "input", keys: "Enter" });
    await actions.type(page, { target: '[aria-label="Note"]', text: "one" });
    await actions.press(page, { keys: "Enter" });
    await actions.type(page, { target: '[aria-label="Chat"]', text: "hello" });
    await actions.press(page, { keys: "Enter" });
    assert.deepEqual(
      (await until(6)).filter(([, , value]) => value !== "one\n"),
      [
        ["text", "textbox Find", "pen"],
        ["press", "textbox Find", "Enter"],
        ["text", "textbox Note", "one"],
        ["text", "textbox Chat", "hello"],
        ["press", "textbox Chat", "Enter"],
      ],
    );
  });

  test("a secret is never read, and neither is what may not be", async () => {
    await start('<input type=password aria-label="Password"><input aria-label="Code">', { mayRead: ({ name }) => name !== "Code" });
    await actions.type(page, { target: "[type=password]", text: "hunter2" });
    await actions.type(page, { target: '[aria-label="Code"]', text: "123456" });
    assert.deepEqual(await until(2), [
      ["text", "textbox Password"],
      ["text", "textbox Code"],
    ]);
  });

  test("what a script of the page does is not the user's, and it cannot tell that somebody watches", async () => {
    await start(`<button onclick="document.querySelector('i').textContent = 'x'">Real</button><i></i><script>
      const hold = (kind, target, value) => { debugger; };
      const pretend = () => { document.querySelector('button').click(); hold('click', document.querySelector('button')); };
    </script>`);
    // Not at the time of the click: Chrome drops input for a page that is halted, whoever halts it.
    await page.evaluate("pretend()");
    await actions.click(page, { target: "button" });
    await page.evaluate("pretend()");
    assert.deepEqual(await until(1), [["click", "button Real"]]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(heard.length, 1);
    assert.equal(
      await page.evaluate("Object.keys(window).filter((key) => /webhand/i.test(key)).length + document.querySelectorAll('[class*=webhand]').length"),
      0,
    );
  });

  test("frames: those of the origin are heard, of another one only that something was done there", async () => {
    await start({
      "/": `<iframe src="/in" title="In"></iframe><iframe srcdoc="<button>Doc</button>" title="Doc"></iframe>
        <iframe src="http://localhost:${port}/out" title="Out" width=300 height=100></iframe>`,
      "/in": "<button>Inner</button>",
      "/out": "<button onclick=\"parent.postMessage('hit', '*')\">Foreign</button>",
    });
    await page.settle(2000);
    const reading = await elements.read(page);
    for (const name of ["Inner", "Doc", "Foreign"]) {
      const { sessionId, backendNodeId } = reading.elements.find((element) => element.name === name);
      await actions.click(page, { target: page.refs.refFor(sessionId, backendNodeId) });
    }
    assert.deepEqual(await until(3), [
      ["click", "button Inner"],
      ["click", "button Doc"],
      ["elsewhere", `http://localhost:${port}`],
    ]);
  });

  test("a file: which one is not told", async () => {
    await start("<input type=file aria-label=Picture>");
    await actions.upload(page, { target: "input", files: [fileURLToPath(import.meta.url)] });
    assert.deepEqual(await until(1), [["upload", "button Picture"]]);
  });

  test("a field that opens a list is clicked, another one only gets the keyboard", async () => {
    await start('<input aria-label="City" role=combobox aria-expanded=false><input aria-label="Street">');
    await actions.click(page, { target: '[aria-label="Street"]' });
    await actions.click(page, { target: '[aria-label="City"]' });
    assert.deepEqual(await until(1), [["click", "combobox City"]]);
  });

  test("a dialog, and an address that the user typed", async () => {
    await start(`<button onclick="document.title = prompt('How many?')">Ask</button>`);
    await actions.click(page, { target: "button" });
    await page.handleDialog(true, "3");
    await until(2);
    await actions.navigate(page, `${origin()}/typed`);
    assert.deepEqual(await until(3), [
      ["click", "button Ask"],
      ["dialog", "accept"],
      ["open", `${origin()}/typed`],
    ]);
    assert.deepEqual(heard[1].dialog, { type: "prompt", message: "How many?", answer: "3" });
  });

  test("the frame around a watched page is in the picture, and not in the page", async () => {
    await start("<title>Same</title>");
    const picture = async () => (await observe.screenshot(page)).data;
    const [before, html] = [await picture(), await page.evaluate("document.documentElement.outerHTML")];
    await outline(page);
    assert.notEqual(await picture(), before);
    assert.equal(await page.evaluate("document.documentElement.outerHTML"), html);
  });

  test("when the watching ends, the page goes on without halting", async () => {
    await start(`<button onclick="document.title = 'done'">Go</button>`);
    stop();
    await actions.click(page, { target: "button" });
    assert.equal(await page.evaluate("document.title"), "done");
    assert.deepEqual(heard, []);
  });

  test("says what cannot be repeated", async () => {
    await start(`<button ondblclick="0">Twice</button><input role=combobox aria-label="City" aria-expanded=true>`);
    await actions.click(page, { target: "button", button: "right" });
    await actions.press(page, { target: "input", keys: "ArrowDown" });
    await actions.press(page, { target: "input", keys: "Enter" });
    assert.deepEqual(await until(2), [
      ["lost", "a right click"],
      ["lost", "choosing with the arrow keys"],
    ]);
  });
});
