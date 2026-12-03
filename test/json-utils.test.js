import test from "node:test";
import assert from "node:assert/strict";
import { extractJsonPayload } from "../src/json-utils.js";

const FENCE = "\x60\x60\x60";

test("plain JSON object", function () {
  const result = extractJsonPayload('{"name":"Anna","age":30}');
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { name: "Anna", age: 30 });
  assert.match(result.pretty, /\n {2}"name": "Anna"/);
});

test("markdown json fence", function () {
  const source = FENCE + 'json\n{"total": 42}\n' + FENCE;
  const result = extractJsonPayload(source);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { total: 42 });
});

test("JSON string containing backticks survives fence stripping", function () {
  const source =
    FENCE +
    "json\n" +
    '{"sql":"SELECT `id`, `name` FROM users","note":"a `b` and ``c``"}' +
    "\n" +
    FENCE;
  const result = extractJsonPayload(source);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    sql: "SELECT `id`, `name` FROM users",
    note: "a `b` and ``c``",
  });
});

test("uppercase fence with prose around it", function () {
  const source = "Here you go:\n" + FENCE + 'JSON\n{"ok": true}\n' + FENCE + "\nDone.";
  const result = extractJsonPayload(source);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { ok: true });
});

test("prose before and after a bare object", function () {
  const result = extractJsonPayload('Result: {"city":"Perm"} — ready.');
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { city: "Perm" });
});

test("top-level array", function () {
  const result = extractJsonPayload(FENCE + "\n[1, 2, 3]\n" + FENCE);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, [1, 2, 3]);
});

test("invalid JSON keeps cleaned text", function () {
  const result = extractJsonPayload(FENCE + 'json\n{"a": 1,}\n' + FENCE);
  assert.equal(result.ok, false);
  assert.equal(result.text, '{"a": 1,}');
  assert.match(result.error, /JSON/);
});

test("plain text is returned untouched", function () {
  const result = extractJsonPayload("Sorry, I cannot help with that.");
  assert.equal(result.ok, false);
  assert.equal(result.text, "Sorry, I cannot help with that.");
});

test("two fenced blocks keep the first one", function () {
  const source =
    FENCE +
    'json\n{"first": 1}\n' +
    FENCE +
    "\nопишем ещё один вариант:\n" +
    FENCE +
    'json\n{"second": 2}\n' +
    FENCE;
  const result = extractJsonPayload(source);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { first: 1 });
});

test("bare array is parsed without a fence", function () {
  const result = extractJsonPayload('[{"id":1},{"id":2}]');
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, [{ id: 1 }, { id: 2 }]);
});

test("empty input", function () {
  const result = extractJsonPayload("");
  assert.equal(result.ok, false);
  assert.equal(result.text, "");
});
