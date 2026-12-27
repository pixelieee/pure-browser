// The extension copies a few constants from @pure-browser/protocol (it ships without a bundler). They must not drift.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as protocol from "@pure-browser/protocol";
import * as copy from "../dist/wire.js";

test("wire constants match @pure-browser/protocol", () => {
  assert.equal(copy.WIRE_PROTOCOL, protocol.WIRE_PROTOCOL);
  assert.deepEqual([...copy.EXTENSION_PORTS], [...protocol.EXTENSION_PORTS]);
  assert.equal(copy.EXTENSION_PATH, protocol.EXTENSION_PATH);
  assert.equal(copy.proofText("host", 1, "a", "b"), protocol.proofText("host", 1, "a", "b"));
});

test("the service worker imports nothing but its own files", () => {
  const source = readFileSync(new URL("../dist/service-worker.js", import.meta.url), "utf8");
  const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ["./wire.js"]);
});

test("the manifest asks only for the permissions the relay uses", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  assert.deepEqual([...manifest.permissions].sort(), ["alarms", "debugger", "tabGroups", "tabs"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.background.service_worker, "dist/service-worker.js");
});
