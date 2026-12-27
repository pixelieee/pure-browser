// What a routine keeps and what it asks about, without a browser: parameters in texts, secrets, and risky names.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { risk } from "../dist/routine/risk.js";
import { toPlan } from "../dist/routine/routine.js";
import { secretField, secretInAddress, secretText } from "../dist/routine/secrets.js";
import { fillSlot, toSlot } from "../dist/routine/slot.js";

describe("parameters in texts", () => {
  const values = { who: "Ada", full: "Ada Moss", n: "3" };

  test("a text, or whole words in it, become the parameter, the longest first", () => {
    assert.deepEqual(toSlot("Ada", values), { kind: "parameter", parameter: "who" });
    assert.deepEqual(toSlot("Adam", values), { kind: "text", text: "Adam" });
    assert.deepEqual(toSlot("Remove Ada Moss?", values).pieces, [
      { kind: "text", text: "Remove " },
      { kind: "parameter", parameter: "full" },
      { kind: "text", text: "?" },
    ]);
    // One letter or digit is a parameter only on its own.
    assert.deepEqual(toSlot("3", values), { kind: "parameter", parameter: "n" });
    assert.deepEqual(toSlot("3 items", values), { kind: "text", text: "3 items" });
    assert.equal(fillSlot(toSlot("Remove Ada Moss?", values), { full: "Bo $& Lee" }), "Remove Bo $& Lee?");
  });

  test("in an address the value stays one part of it", () => {
    for (const written of ["/s?q=Ada%20Moss&p=2", "/s?q=Ada+Moss&p=2"])
      assert.equal(fillSlot(toSlot(written, values, true), { full: "a&p=9 #x" }, true), "/s?q=a%26p%3D9%20%23x&p=2");
  });
});

describe("secrets", () => {
  test("fields by their names", () => {
    for (const name of ["Password", "One-time code", "CVV", "Card number", "API key", "验证码", "Your PIN", "Security code"])
      assert.ok(secretField(name), name);
    for (const name of ["Name", "Postal code", "Pinned", "Discount code", "Keyword", "Card holder"]) assert.ok(!secretField(name), name);
  });

  test("texts by their looks", () => {
    for (const text of [
      "4111 1111 1111 1111",
      "pay with 4111-1111-1111-1111 now",
      "ghp_abcdefghijklmnopqrstuvwx0123456789",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIi",
      "f3a9c1d7e5b2084a6c1f9e",
    ])
      assert.ok(secretText(text), text);
    for (const text of [
      "Ada Moss",
      "+49 170 1234567",
      "4111 1111 1111 1112",
      "2026-12-27T10:00",
      "Invoice 20261227-0001",
      "https://example.test/a/long/path/to/a/page",
      "Donaudampfschifffahrtsgesellschaft",
    ])
      assert.ok(!secretText(text), text);
  });

  test("parts of an address by both", () => {
    assert.match(secretInAddress("/cb?code=abc"), /`code` in its query/);
    assert.match(secretInAddress("/x?id=9f8e7d6c5b4a"), /`id` in its query/);
    assert.equal(secretInAddress("/x#access_token=abc"), "its fragment");
    assert.equal(secretInAddress("/reset/9f8e7d6c5b4a3f2e"), "its path");
    for (const rest of ["/", "/orders/1234?page=2&sort=name", "/app#/settings/profile", "/s?q=&token="])
      assert.equal(secretInAddress(rest), undefined, rest);
  });
});

describe("what may not be possible to undo", () => {
  const click = (name, more = {}) => risk({ do: "click", element: { role: "button", name, ...more } });

  test("by the words on the element, or on the question that it answers", () => {
    for (const name of ["Delete", "Send message", "Buy now", "Submit", "删除", ""]) assert.ok(click(name), name);
    for (const name of ["Save", "Orders", "Next", "OK"]) assert.equal(click(name), undefined, name);
    assert.ok(click("OK", { dialog: "Delete 3 files?" }));
    assert.ok(click("Go", { id: "data-testid=delete-account" }));
    assert.equal(click("Go", { id: "data-testid=go" }), undefined);
  });

  test("by what it did, and by a page that asks", () => {
    assert.ok(risk({ do: "click", element: { role: "button", name: "Go" }, deletes: true }));
    assert.ok(risk({ do: "press", value: "Enter", sends: true }));
    assert.equal(risk({ do: "press", value: "Enter" }), undefined);
    assert.ok(risk({ do: "dialog", value: "accept", dialog: { type: "confirm", message: "Sure?" } }));
    assert.equal(risk({ do: "dialog", value: "dismiss", dialog: { type: "confirm", message: "Delete?" } }), undefined);
    assert.equal(risk({ do: "dialog", value: "accept", dialog: { type: "alert", message: "Saved" } }), undefined);
  });
});

describe("a plan", () => {
  const element = { role: "textbox", name: "Name", path: [], origin: "https://a.test", beside: [], ambiguous: false, secret: false };
  const record = (number, more) => ({ number, do: "fill", page: "p1", origin: "https://a.test", element, result: "ok", ...more });

  test("keeps the last text of a field, and a parameter wherever its text is", () => {
    const { steps } = toPlan([record(1, { value: "Ad", result: "check" }), record(2, { value: "Ada" })], { who: "Ada" });
    assert.deepEqual(
      steps.map(({ do: verb, value }) => [verb, value]),
      [["fill", { kind: "parameter", parameter: "who" }]],
    );
  });

  test("picks the text beside an element that says the most", () => {
    const beside = [
      { where: "row", text: "17" },
      { where: "row", text: "Rome" },
      { where: "row", text: "Ada" },
    ];
    const target = (values) =>
      toPlan([record(1, { do: "click", element: { ...element, role: "button", name: "Edit", beside } })], values).steps[0].target.beside.text;
    assert.deepEqual(target({}), { kind: "text", text: "Rome" });
    assert.deepEqual(target({ who: "Ada" }), { kind: "parameter", parameter: "who" });
  });

  test("a prompt for a secret is the user's to answer", () => {
    const prompt = {
      do: "dialog",
      value: "accept",
      dialog: { type: "prompt", message: "Your password?" },
      number: 2,
      page: "p1",
      origin: "https://a.test",
      result: "ok",
    };
    const open = { do: "open", value: "https://a.test/", number: 1, page: "p1", origin: "https://a.test", result: "ok" };
    assert.deepEqual(toPlan([open, prompt], {}).steps[1], {
      kind: "user",
      why: 'answer the prompt "Your password?", which pure-browser does not keep',
    });
    assert.equal(toPlan([open, { ...prompt, value: "dismiss" }], {}).steps[1].kind, "act");
  });

  test("needs an address of a website", () => {
    assert.throws(() => toPlan([record(1, { do: "open", element: undefined, value: "file:///c:/x.html" })], {}), /not one of a website/);
  });
});
