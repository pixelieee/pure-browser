// What a caller may do: scripts, addresses and files, checked by the daemon before a command runs.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { after, before, describe, test } from "node:test";
import { limitsFrom, runDaemon, runRemote } from "../dist/index.js";

describe("limits", () => {
  let root;
  let folder;
  let daemon;
  /** The code of the answer. The daemon's browser is never reached, so what is admitted ends as NOT_CONNECTED. */
  const run = async (command, args, limits) => {
    const { error } = await runRemote(daemon.state, command, args, limits ? { limits } : {});
    if (error.code === "NOT_ALLOWED") assert.deepEqual([error.outcome, error.retrySafety], ["not_applied", "forbidden"]);
    return error.code;
  };

  before(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "pure-browser-limits-")));
    folder = join(root, "work");
    await mkdir(join(folder, "sub"), { recursive: true });
    await mkdir(join(root, "work-secret"));
    await writeFile(join(folder, "a.txt"), "a");
    await writeFile(join(root, "work-secret", "key.txt"), "k");
    // A junction needs no rights on Windows; elsewhere the type is ignored.
    await symlink(join(root, "work-secret"), join(folder, "way-out"), "junction");
    const target = { kind: "cdp", url: "http://127.0.0.1:9" };
    daemon = await runDaemon({ home: join(root, "home"), session: "t", browserText: "cdp:http://127.0.0.1:9", target, idleMs: 0 });
  });
  after(async () => {
    await daemon?.stop();
    await rm(root, { recursive: true, force: true });
  });

  test("come from the environment, and a folder nobody chose is none", () => {
    assert.deepEqual(limitsFrom({}, folder), { folder, allow: [] });
    assert.deepEqual(limitsFrom({ PURE_BROWSER_ALLOW: "eval, File:", PURE_BROWSER_DIR: "sub" }, folder), {
      folder: join(folder, "sub"),
      allow: ["eval", "file:"],
    });
    assert.deepEqual(limitsFrom({}, parse(folder).root), { allow: [] });
    assert.deepEqual(limitsFrom({}, folder, folder), { allow: [] });
    assert.throws(() => limitsFrom({ PURE_BROWSER_ALLOW: "evil" }, folder), /does not know "evil"/);
  });

  test("eval runs only when the user allows it", async () => {
    assert.equal(await run("eval", { script: "1" }), "NOT_ALLOWED");
    assert.equal(await run("eval", { script: "1" }, { folder, allow: ["file:"] }), "NOT_ALLOWED");
    assert.equal(await run("eval", { script: "1" }, { folder, allow: ["eval"] }), "NOT_CONNECTED");
  });

  test("open takes http, https and about, and other schemes only when the user allows them", async () => {
    const limits = { folder, allow: [] };
    for (const url of [
      "file:///etc/passwd",
      "FILE:///c:/",
      " javascript:alert(1)",
      "data:text/html,x",
      "chrome://settings",
      "view-source:https://a.test",
    ])
      assert.equal(await run("open", { url }, limits), "NOT_ALLOWED", url);
    for (const url of ["a.test", "http://a.test", "https://a.test", "about:blank"])
      assert.equal(await run("open", { url }, limits), "NOT_CONNECTED", url);
    assert.equal(await run("open", { url: "file:///a.html" }, { folder, allow: ["file:"] }), "NOT_CONNECTED");
  });

  test("upload reads only inside the working folder, links followed", async () => {
    const upload = (file, limits = { folder, allow: [] }) => run("upload", { target: "#f", files: [file] }, limits);
    for (const file of ["a.txt", join(folder, "a.txt"), "sub/../a.txt"]) assert.equal(await upload(file), "NOT_CONNECTED", file);
    const secret = join(root, "work-secret", "key.txt");
    for (const file of [secret, "../work-secret/key.txt", "../nothing-here.txt", "way-out/key.txt"])
      assert.equal(await upload(file), "NOT_ALLOWED", file);
    assert.equal(await upload("missing.txt"), "INVALID_INPUT");
    assert.equal(await upload("a.txt", { allow: [] }), "NOT_ALLOWED");
    assert.equal(await upload(secret, { folder, allow: ["outside-files"] }), "NOT_CONNECTED");
  });

  test("screenshot writes only pictures, and only inside the working folder", async () => {
    const shot = (out) => run("screenshot", { out }, { folder, allow: [] });
    for (const out of ["new.png", "sub/new.jpg"]) assert.equal(await shot(out), "NOT_CONNECTED", out);
    for (const out of ["../new.png", "way-out/new.png", join(root, "new.png")]) assert.equal(await shot(out), "NOT_ALLOWED", out);
    assert.equal(await shot("a.txt"), "INVALID_INPUT");
  });
});
