// The order commands run in, and a page whose script never ends, against a real headless Chrome with a throwaway
// profile and pages on loopback. The Chrome part skips when none is installed (set PURE_BROWSER_CHROME to one).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { findChrome } from "@pure-browser/driver";
import { Session, runDaemon, runRemote } from "../dist/index.js";

const chrome = findChrome();

describe("session order", () => {
  test("commands that name no page run in the order they came, and one that waits for nothing does not", async () => {
    const session = new Session("t", { kind: "cdp", url: "http://127.0.0.1:9" }, "nowhere");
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

describe("in Chrome", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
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
    home = await mkdtemp(join(tmpdir(), "pure-browser-stuck-"));
    // The button sends its write, waits until the server has it, and then never gives the page back.
    const html = `<button id="go">Go</button><script>document.getElementById('go').onclick = () => {
      const request = new XMLHttpRequest(); request.open('POST', '/write', false); request.send(); for (;;); };</script>`;
    server = createServer((request, response) => {
      if (request.method === "POST") {
        posts++;
        onWrite(response);
        if (request.url === "/held") return; // The test answers it.
      }
      if (request.url === "/order") {
        response.writeHead(200, { "content-type": "text/html" });
        return response.end("<button id=buy onclick=\"fetch('/held', { method: 'POST' })\">Buy</button>");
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

  test("a cancelled wait gives the page back", async () => {
    await run("open", { url: `${origin}/fine` });
    const cancel = new AbortController();
    const waiting = runRemote(daemon.state, "wait", { text: "never", timeout: 600_000 }, { signal: cancel.signal });
    cancel.abort();
    await assert.rejects(waiting);
    assert.equal((await run("text")).data.text, "Fine");
  });

  test("an MCP cancellation ends the call without an answer, and the next answer says what it had done", async () => {
    await run("open", { url: `${origin}/order` });
    const before = posts;
    let heldResponse;
    const env = { ...process.env, PURE_BROWSER_HOME: home, PURE_BROWSER_SESSION: "t", PURE_BROWSER_BROWSER: "" };
    const child = spawn(process.execPath, [fileURLToPath(new URL("../dist/main.js", import.meta.url)), "mcp"], {
      env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const call = (id, name, args) => send({ id, method: "tools/call", params: { name, arguments: args } });
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    try {
      const held = new Promise((resolve) => {
        onWrite = resolve;
      });
      // The page stays busy with the request, so without the cancellation this waits for ten minutes.
      call(1, "click", { target: "#buy", settle: 600_000 });
      heldResponse = await held;
      send({ method: "notifications/cancelled", params: { requestId: 1, reason: "test" } });
      call(2, "text", {});
      const reply = JSON.parse((await replies.next()).value);
      assert.equal(reply.id, 2);
      assert.equal(reply.result.content.length, 2);
      assert.match(reply.result.content[0].text, /earlier `click` was cancelled too late to stop it/);
      assert.match(reply.result.content[0].text, /^write: POST .*\/held/m);
      assert.match(reply.result.content[1].text, /^\[page content .*\nBuy\n\[end of page content .*\]$/);
      assert.equal(posts, before + 1);
    } finally {
      heldResponse?.end();
      child.stdin.end();
      child.kill();
    }
  });

  test("a click on a stuck page ends as unknown and is sent once, while other pages go on and it can be closed", async () => {
    assert.match((await run("open", { url: `${origin}/fine` })).text, /^ok · p1/);
    // Another site, so that Chrome gives it another process.
    assert.match((await run("open", { url: `${origin.replace("127.0.0.1", "localhost")}/stuck`, new: true })).text, /^ok · p2/);

    const wrote = new Promise((resolve) => {
      onWrite = resolve;
    });
    const click = run("click", { target: "#go", page: "p2" });
    await wrote; // From here on the page is stuck.
    const beside = await Promise.race([run("text", { page: "p1" }).then((output) => output.data.text), click.then(() => "the click ended first")]);
    assert.equal(beside, "Fine");

    const stuck = await click;
    assert.equal(stuck.code, "TIMEOUT");
    assert.equal(stuck.outcome, "unknown");
    assert.equal(stuck.retrySafety, "verify_first");
    assert.equal(stuck.effects.writes[0].method, "POST");

    const sent = posts;
    const again = await run("click", { target: "#go", page: "p2" });
    assert.equal(again.code, "TIMEOUT");
    assert.equal(again.outcome, "not_applied");
    assert.equal(posts, sent);

    assert.match((await run("close", { id: "p2" })).text, /closed p2; current: p1/);
    assert.equal((await run("text")).data.text, "Fine");
  });
});
