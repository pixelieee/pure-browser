// Routines saved from what an agent did through the daemon: what gets into the file and what never does. In a real
// headless Chrome with a throwaway profile; skips when no Chrome is installed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, describe, test } from "node:test";
import { findChrome } from "@pure-browser/driver";
import { startHarness } from "./routine-harness.mjs";

const chrome = findChrome();

describe("saving a routine", { skip: chrome ? false : "no Chrome found (set PURE_BROWSER_CHROME)" }, () => {
  let close;
  let site;
  let call;
  let ok;
  let refused;
  let agent;
  let file;
  before(async () => {
    ({ close, site, call, ok, refused, agent, file } = await startHarness());
  });
  after(() => close?.());
  beforeEach(() => Object.assign(site, { sent: [], label: "Save", fails: false }));

  test("a password is a step for the user, and is nowhere", async () => {
    const steps = await agent(
      ["open", undefined, { url: `${site.origin}/sign-in` }],
      ["fill", '"User"', { text: "ada" }],
      ["fill", '"Password"', { text: "hunter2 hunter2" }],
      ["click", '"Go on"', {}],
    );
    const history = await ok("routine", { do: "history" });
    assert.doesNotMatch(JSON.stringify(history), /hunter2/);
    const saved = await ok("routine", { do: "save", name: "sign-in", steps, parameters: { user: "ada" } });
    assert.match(saved.text, /3\. the user: fill in "Password", which pure-browser does not keep/);
    assert.doesNotMatch(await readFile(file("sign-in"), "utf8"), /hunter2/);
  });

  test("secrets, scripts and what did not work are not saved", async () => {
    const [open, token, card] = await agent(
      ["open", undefined, { url: `${site.origin}/form?code=4f9a8b7c6d5e` }],
      ["fill", '"Name"', { text: "ghp_abcdefghijklmnopqrstuvwx0123456789" }],
      ["fill", '"Mail"', { text: "4111 1111 1111 1111" }],
    );
    const save = (steps, parameters = {}) => ({ do: "save", name: "bad", steps, parameters });
    await refused(save([open]), /something in `code` in its query that may be a secret/);
    await ok(
      "routine",
      save([open, token, card], { code: "4f9a8b7c6d5e", key: "ghp_abcdefghijklmnopqrstuvwx0123456789", card: "4111 1111 1111 1111" }),
    );
    await refused(save([token]), /looks like a card number, a key or a token/);
    await refused(save([card]), /looks like a card number, a key or a token/);
    await refused(save([token], { key: "ghp_abcdefghijklmnopqrstuvwx0123456789", other: "x" }), /No step used the text of the parameter "other"/);
    await refused(save([99999]), /There is no action 99999/);
    await call("click", { target: "#nothing" });
    const { data } = await ok("routine", { do: "history" });
    assert.equal(data.at(-1).result, "not_applied");
    await refused(save([data.at(-1).number]), /did not work/);
  });

  test("two that nothing tells apart cannot be saved", async () => {
    await ok("open", { url: `${site.origin}/framed` });
    // The two buttons of this page are in different frames, so they can be told apart; these two cannot.
    await call("eval", { script: "document.body.innerHTML = '<button>Go</button><button>Go</button>'" }, { allow: ["eval"] });
    const steps = await agent(["click", 'button "Go"', {}]);
    await refused({ do: "save", name: "bad", steps }, /one of several elements that are called button "Go", and nothing tells them apart/);
  });

  test("the verbs check their arguments", async () => {
    await refused({ do: "show" }, /`show` needs `name`/);
    await refused({ do: "list", name: "x" }, /`list` does not take `name`/);
    await refused({ do: "show", name: "Nope!" }, /small letters, digits and hyphens/);
    await refused({ do: "show", name: "nope" }, /There is no routine called "nope"\. There are: bad, sign-in/);
    assert.match((await ok("routine", { do: "list" })).text, /^bad: 3 steps on .*\nsign-in: 4 steps on .*, needs user, version 1$/);
  });
});
