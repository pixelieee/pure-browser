// The order commands run in, and a page whose script never ends, against a real headless Chrome with a throwaway
// profile and pages on loopback. The Chrome part skips when none is installed (set WEBHAND_CHROME to one).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { findChrome } from "@webhand/driver";
import { Session, runDaemon, runRemote } from "../dist/index.js";

const chrome = findChrome();

describe("session order", () => {
  test("commands that name no page run in the order they came, and one that waits for nothing does not", async () => {
    const session = new Session("t", { kind: "cdp", url: "http://127.0.0.1:9" });
    const ran = [];
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const first = session.run(async () => {
      await held;
      ran.push("first");
    });
    const second = session.run(async () => ran.push("second"), "session");
    await session.run(async () => ran.push("status"), "none");
    assert.deepEqual(ran, ["status"]);
    release();
    await Promise.all([first, second]);
    assert.deepEqual(ran, ["status", "first", "second"]);
  });
});

describe("a stuck page", { skip: chrome ? false : "no Chrome found (set WEBHAND_CHROME)" }, () => {
  // Short enough for a test, long enough for a loaded machine to answer an ordinary call.
  const CALL_MS = 5000;
  let home;
  let daemon;
  let server;
  let origin;
  let posts = 0;
  let onWrite = () => undefined;
  const run = async (command, args = {}) => {
    const result = await runRemote(daemon.state, command, args);
    return result.ok ? result.output : result.error;
  };

  before(async () => {
    home = await mkdtemp(join(tmpdir(), "webhand-stuck-"));
    // The button sends its write, waits until the server has it, and then never gives the page back.
    const html = `<button id="go">Go</button><script>document.getElementById('go').onclick = () => {
      const request = new XMLHttpRequest(); request.open('POST', '/write', false); request.send(); for (;;); };</script>`;
    server = createServer((request, response) => {
      if (request.method === "POST") {
        posts++;
        onWrite();
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end(request.url === "/stuck" ? html : "<h1>Fine</h1>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    const target = { kind: "launch", headless: true, callMs: CALL_MS };
    daemon = await runDaemon({ home, session: "t", browserText: "launch", target, idleMs: 0 });
  });
  after(async () => {
    await daemon?.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(home, { recursive: true, force: true });
  });

  test("its click ends as unknown and is sent once, while other pages go on and it can be closed", async () => {
    assert.match((await run("open", { url: `${origin}/fine` })).text, /^ok · p1/);
    // Another site, so that Chrome gives it another process.
    assert.match((await run("open", { url: `${origin.replace("127.0.0.1", "localhost")}/stuck`, new: true })).text, /^ok · p2/);

    const wrote = new Promise((resolve) => {
      onWrite = resolve;
    });
    const click = run("click", { target: "#go", page: "p2" });
    await wrote; // From here on the page is stuck.
    const beside = await Promise.race([run("text", { page: "p1" }).then((output) => output.text), click.then(() => "the click ended first")]);
    assert.equal(beside, "Fine");

    const stuck = await click;
    assert.equal(stuck.code, "TIMEOUT");
    assert.equal(stuck.outcome, "unknown");
    assert.equal(stuck.retrySafety, "verify_first");
    assert.equal(stuck.effects.writes[0].method, "POST");

    const again = await run("click", { target: "#go", page: "p2" });
    assert.equal(again.code, "TIMEOUT");
    assert.equal(again.outcome, "not_applied");
    assert.equal(posts, 1);

    assert.match((await run("close", { id: "p2" })).text, /closed p2; current: p1/);
    assert.equal((await run("text")).text, "Fine");
  });
});
