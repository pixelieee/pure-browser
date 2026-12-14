// The protocol tables are data other packages rely on; these tests pin their invariants.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ERRORS, EXTENSION_PORTS, isErrorCode, noEffects } from "../dist/index.js";

test("every error code has a valid outcome, retry safety and recovery", () => {
  for (const [code, spec] of Object.entries(ERRORS)) {
    assert.ok(["not_applied", "applied", "unknown"].includes(spec.outcome), code);
    assert.ok(["safe", "verify_first", "forbidden"].includes(spec.retrySafety), code);
    assert.equal(typeof spec.recovery, "string", code);
    assert.ok(isErrorCode(code));
  }
  assert.equal(isErrorCode("NOPE"), false);
});

test("an unknown outcome is never marked safe to retry, except a failed URL navigation (a GET)", () => {
  for (const [code, spec] of Object.entries(ERRORS)) {
    if (spec.outcome === "unknown" && code !== "NAVIGATION_FAILED") assert.notEqual(spec.retrySafety, "safe", code);
  }
});

test("noEffects is empty and fresh each time", () => {
  const a = noEffects();
  a.writes.push({});
  assert.deepEqual(noEffects(), { opened: [], writes: [], reads: 0 });
});

test("extension ports are loopback-range user ports", () => {
  for (const port of EXTENSION_PORTS) assert.ok(port > 1024 && port < 65536);
  assert.ok(Object.isFrozen(EXTENSION_PORTS));
});
