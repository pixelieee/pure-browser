// Pure units of the driver: key and mouse input, the network log, refs, snapshot rendering and diffing.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  MODIFIERS,
  NetworkLog,
  RefTable,
  PureBrowserError,
  clickEvents,
  diffLines,
  keyEvents,
  parseChord,
  renderAXTree,
  toRequestEffect,
} from "../dist/index.js";
import { tidy } from "../dist/snapshot.js";

describe("input", () => {
  test("parses chords with aliases", () => {
    assert.deepEqual(parseChord("Enter"), { key: "Enter", modifiers: 0 });
    assert.deepEqual(parseChord("Ctrl+Shift+k"), { key: "k", modifiers: MODIFIERS.Control | MODIFIERS.Shift });
    assert.deepEqual(parseChord("Cmd+Esc"), { key: "Escape", modifiers: MODIFIERS.Meta });
    assert.deepEqual(parseChord("+"), { key: "+", modifiers: 0 });
  });

  test("rejects unknown keys and modifiers with guidance", () => {
    assert.throws(
      () => parseChord("Hyper+a"),
      (error) => error instanceof PureBrowserError && error.code === "INVALID_INPUT" && /modifier/.test(error.message),
    );
    assert.throws(() => parseChord("Entr"), /Unknown key "Entr"/);
  });

  test("a typed character carries text; a shortcut does not", () => {
    const [down] = keyEvents(parseChord("a"));
    assert.equal(down.type, "keyDown");
    assert.equal(down.text, "a");
    const [shortcut] = keyEvents(parseChord("Control+a"));
    assert.equal(shortcut.type, "rawKeyDown");
    assert.equal(shortcut.text, undefined);
    assert.deepEqual(shortcut.commands, ["selectAll"]);
    const [shifted] = keyEvents(parseChord("Shift+a"));
    assert.equal(shifted.key, "A");
  });

  test("Enter types a carriage return, Escape types nothing", () => {
    assert.equal(keyEvents(parseChord("Enter"))[0].text, "\r");
    assert.equal(keyEvents(parseChord("Escape"))[0].text, undefined);
  });

  test("a click is move, press, release at the same point", () => {
    const events = clickEvents(10, 20, { clickCount: 2, button: "right" });
    assert.deepEqual(
      events.map((event) => event.type),
      ["mouseMoved", "mousePressed", "mouseReleased"],
    );
    assert.equal(events[1].clickCount, 2);
    assert.equal(events[1].button, "right");
    assert.equal(events[1].buttons, 2);
  });
});

const sent = (sessionId, requestId, method, url, type = "Fetch") => ({
  sessionId,
  method: "Network.requestWillBeSent",
  params: { requestId, request: { method, url }, type },
});
const finished = (sessionId, requestId, status = 200) => [
  { sessionId, method: "Network.responseReceived", params: { requestId, response: { status } } },
  { sessionId, method: "Network.loadingFinished", params: { requestId } },
];

describe("NetworkLog", () => {
  test("reports writes after a mark with their final status", () => {
    const log = new NetworkLog();
    log.observe(sent("s", "1", "GET", "https://a.test/page", "Document"));
    const mark = log.mark();
    log.observe(sent("s", "2", "POST", "https://a.test/api/orders"));
    for (const event of finished("s", "2", 201)) log.observe(event);
    const entries = log.since(mark);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].method, "POST");
    assert.equal(entries[0].status, 201);
    assert.equal(entries[0].state, "finished");
  });

  test("busy ignores streams and requests older than the long-request limit", () => {
    let now = 0;
    const log = new NetworkLog(1000, () => now);
    log.observe(sent("s", "1", "GET", "https://a.test/poll"));
    log.observe(sent("s", "2", "GET", "wss://a.test/live", "WebSocket"));
    assert.equal(log.busy().length, 1);
    now = 1500;
    assert.equal(log.busy().length, 0);
  });

  test("images, fonts and beacons do not keep the page busy, but are still logged", () => {
    const log = new NetworkLog();
    const mark = log.mark();
    log.observe(sent("s", "1", "GET", "https://a.test/hero.jpg", "Image"));
    log.observe(sent("s", "2", "GET", "https://a.test/font.woff2", "Font"));
    log.observe(sent("s", "3", "POST", "https://a.test/collect", "Ping"));
    assert.equal(log.busy().length, 0);
    log.observe(sent("s", "4", "GET", "https://a.test/api/items", "Fetch"));
    assert.deepEqual(
      log.busy().map((entry) => entry.type),
      ["Fetch"],
    );
    assert.equal(log.since(mark).length, 4);
  });

  test("a subframe document that does not load stops holding the page sooner than the main document", () => {
    let now = 0;
    const log = new NetworkLog(8000, () => now);
    log.isMainDocument = (entry) => entry.frameId === "main";
    log.observe({
      ...sent("s", "1", "GET", "https://a.test/", "Document"),
      params: { ...sent("s", "1", "GET", "https://a.test/", "Document").params, frameId: "main" },
    });
    log.observe({
      ...sent("s", "2", "GET", "https://embed.test/", "Document"),
      params: { ...sent("s", "2", "GET", "https://embed.test/", "Document").params, frameId: "child" },
    });
    assert.equal(log.busy().length, 2);
    now = 4000;
    assert.deepEqual(
      log.busy().map((entry) => entry.url),
      ["https://a.test/"],
    );
  });

  test("a beacon is marked as one in its effect", () => {
    const log = new NetworkLog();
    log.observe(sent("s", "1", "POST", "https://stats.test/e", "Ping"));
    log.observe(sent("s", "2", "POST", "https://a.test/api/orders"));
    assert.deepEqual(
      log.since(0).map((entry) => toRequestEffect(entry).beacon),
      [true, undefined],
    );
  });

  const redirected = (method, url, status) => ({
    sessionId: "s",
    method: "Network.requestWillBeSent",
    params: { requestId: "1", request: { method, url }, type: "Document", redirectResponse: { status } },
  });

  test("a redirected read keeps one entry with the final URL", () => {
    const log = new NetworkLog();
    log.observe(sent("s", "1", "GET", "https://a.test/", "Document"));
    log.observe(redirected("GET", "https://a.test/home", 302));
    assert.equal(log.list().length, 1);
    assert.equal(log.list()[0].url, "https://a.test/home");
  });

  test("a write that is redirected to a page is still a write, answered by the redirect", () => {
    const log = new NetworkLog();
    log.observe(sent("s", "1", "POST", "https://a.test/orders", "Document"));
    log.observe(redirected("GET", "https://a.test/orders/1", 303));
    log.observe({ sessionId: "s", method: "Network.responseReceived", params: { requestId: "1", response: { status: 200 } } });
    log.observe({ sessionId: "s", method: "Network.loadingFinished", params: { requestId: "1" } });
    assert.deepEqual(
      log.since(0).map(({ method, url, status, state }) => [method, url, status, state]),
      [
        ["POST", "https://a.test/orders", 303, "finished"],
        ["GET", "https://a.test/orders/1", 200, "finished"],
      ],
    );
    assert.equal(log.find("1").url, "https://a.test/orders/1");
  });

  test("a write repeated by a 307 is two writes, and the second is pending until answered", () => {
    const log = new NetworkLog();
    log.observe(sent("s", "1", "POST", "https://a.test/old", "Fetch"));
    log.observe(redirected("POST", "https://a.test/new", 307));
    assert.deepEqual(
      log.since(0).map(({ url, state }) => [url, state]),
      [
        ["https://a.test/old", "finished"],
        ["https://a.test/new", "pending"],
      ],
    );
  });

  test("the same request id in two sessions is two requests", () => {
    const log = new NetworkLog();
    log.observe(sent("root", "7", "POST", "https://a.test/x"));
    log.observe(sent("frame", "7", "POST", "https://b.test/y"));
    assert.equal(log.list({ writes: true }).length, 2);
  });

  test("a session that goes away stops keeping the page busy", () => {
    const log = new NetworkLog();
    log.observe(sent("frame", "1", "GET", "https://b.test/slow"));
    log.dropSession("frame");
    assert.equal(log.busy().length, 0);
    assert.equal(log.list()[0].state, "failed");
  });

  test("data: and blob: URLs are not recorded", () => {
    const log = new NetworkLog();
    log.observe(sent("s", "1", "GET", "data:image/png;base64,xx"));
    assert.equal(log.list().length, 0);
  });
});

describe("RefTable", () => {
  test("a node keeps its ref within an epoch", () => {
    const refs = new RefTable();
    refs.setEpoch("p1.1");
    assert.equal(refs.refFor("s", 10), "e1");
    assert.equal(refs.refFor("s", 11), "e2");
    assert.equal(refs.refFor("s", 10), "e1");
    assert.deepEqual(refs.resolve("@e2"), { sessionId: "s", backendNodeId: 11 });
  });

  test("a new epoch makes old refs stale, and never gives their numbers to other elements", () => {
    const refs = new RefTable();
    refs.setEpoch("p1.1");
    refs.refFor("s", 10);
    refs.setEpoch("p1.2");
    assert.equal(refs.refFor("s", 20), "e2");
    assert.throws(
      () => refs.resolve("e1", "p1.1"),
      (error) => error.code === "STALE_REF",
    );
    assert.throws(
      () => refs.resolve("e1"),
      (error) => error.code === "STALE_REF" && error.message.includes("e1 "),
    );
    assert.throws(
      () => refs.resolve("e3"),
      (error) => error.code === "REF_NOT_FOUND",
    );
    assert.throws(
      () => refs.resolve("button"),
      (error) => error.code === "INVALID_INPUT",
    );
  });
});

const ax = (nodeId, role, name, extra = {}) => ({ nodeId, role: { value: role }, name: { value: name }, ...extra });

describe("snapshot rendering", () => {
  const tree = [
    ax("1", "RootWebArea", "Shop", { childIds: ["2", "3", "6", "8"] }),
    ax("2", "heading", "Shop", { parentId: "1", childIds: ["2t"], properties: [{ name: "level", value: { value: 1 } }] }),
    ax("2t", "StaticText", "Shop", { parentId: "2" }),
    ax("3", "generic", "", { parentId: "1", childIds: ["4", "5"] }),
    ax("4", "StaticText", "Quantity", { parentId: "3" }),
    ax("5", "textbox", "Quantity", {
      parentId: "3",
      backendDOMNodeId: 50,
      value: { value: "2" },
      properties: [{ name: "required", value: { value: true } }],
    }),
    ax("6", "button", "Place order", { parentId: "1", backendDOMNodeId: 60, childIds: ["7"] }),
    ax("7", "StaticText", "Place order", { parentId: "6" }),
    ax("8", "InlineTextBox", "x", { parentId: "1" }),
  ];

  test("interactive nodes get refs, labels and repeated text are dropped", () => {
    const lines = renderAXTree(tree, { maxLines: 100, refFor: (id) => `e${id}` });
    assert.deepEqual(lines, [
      '- heading "Shop" [level=1]',
      '- textbox "Quantity" [ref=e50] [required] value="2"',
      '- button "Place order" [ref=e60]',
    ]);
  });

  test("a file input is shown as file with what it holds", () => {
    const nodes = [
      ax("1", "RootWebArea", "", { childIds: ["2", "3"] }),
      ax("2", "button", "Avatar", { parentId: "1", backendDOMNodeId: 6, value: { value: "No file chosen" } }),
      ax("3", "button", "Save", { parentId: "1", backendDOMNodeId: 7 }),
    ];
    assert.deepEqual(renderAXTree(nodes, { maxLines: 100, refFor: (id) => `e${id}` }), [
      '- file "Avatar" [ref=e6] value="No file chosen"',
      '- button "Save" [ref=e7]',
    ]);
  });

  test("the line budget is stated, not silently applied", () => {
    const lines = renderAXTree(tree, { maxLines: 1, refFor: (id) => `e${id}` });
    assert.equal(lines.length, 2);
    assert.match(lines[1], /more lines/);
  });

  test("frame content is nested under its iframe", () => {
    const nodes = [ax("1", "RootWebArea", "", { childIds: ["2"] }), ax("2", "Iframe", "Payment", { parentId: "1", backendDOMNodeId: 9 })];
    const lines = renderAXTree(nodes, { maxLines: 100, refFor: (id) => `e${id}`, frames: new Map([[9, ['- textbox "Card" [ref=e3]']]]) });
    assert.deepEqual(lines, ['- iframe "Payment"', '  - textbox "Card" [ref=e3]']);
  });

  test("adjacent text lines are joined", () => {
    assert.deepEqual(tidy(['- text "Price:"', '- text "$12"', '- button "Buy" [ref=e1]']), ['- text "Price: $12"', '- button "Buy" [ref=e1]']);
  });

  test("diffs ignore focus moves and indentation", () => {
    const before = ['- textbox "Name" [ref=e1] [focused]', '- button "Save" [ref=e2]'];
    const after = ['- textbox "Name" [ref=e1]', '- button "Save" [ref=e2] [focused]', '  - text "Saved"'];
    assert.deepEqual(diffLines(before, after), ['+ text "Saved"']);
  });

  test("diffs count duplicates", () => {
    assert.deepEqual(diffLines(['- text "Item"', '- text "Item"'], ['- text "Item"']), ['- text "Item"']);
  });
});
