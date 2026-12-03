import test from "node:test";
import assert from "node:assert/strict";

import {
  clampPercent,
  formatBytes,
  installedModels,
  mapStatusToScreen,
  progressDetail,
  pullStatusLabel,
} from "../src/onboarding-state.js";

test("ready maps to ready screen", function () {
  assert.equal(mapStatusToScreen({ state: "ready", installed_models: ["qwen2.5vl:7b"] }), "ready");
});

test("not_running maps to need-ollama screen", function () {
  assert.equal(mapStatusToScreen({ state: "not_running" }), "need-ollama");
});

test("model_missing maps to need-model screen", function () {
  assert.equal(mapStatusToScreen({ state: "model_missing", installed_models: [] }), "need-model");
});

test("error maps to error screen", function () {
  assert.equal(
    mapStatusToScreen({ state: "error", code: "http_500", message: "Ollama ответила кодом 500." }),
    "error",
  );
});

test("model_missing with a non-empty list still maps to need-model", function () {
  assert.equal(
    mapStatusToScreen({ state: "model_missing", installed_models: ["llama3.2:latest"] }),
    "need-model",
  );
});

test("ready is ready even without the installed list", function () {
  assert.equal(mapStatusToScreen({ state: "ready" }), "ready");
});

test("error without code or message still maps to error", function () {
  assert.equal(mapStatusToScreen({ state: "error" }), "error");
  assert.equal(mapStatusToScreen({}), "error");
  assert.equal(mapStatusToScreen([]), "error");
});

test("missing status means the check is still running", function () {
  assert.equal(mapStatusToScreen(null), "checking");
  assert.equal(mapStatusToScreen(undefined), "checking");
});

test("unknown state does not hang on the spinner", function () {
  assert.equal(mapStatusToScreen({ state: "something_new" }), "error");
  assert.equal(mapStatusToScreen("ready"), "error");
});

test("installedModels drops invalid entries", function () {
  assert.deepEqual(installedModels({ installed_models: ["llama3.2:latest", "", "  ", 42, null] }), [
    "llama3.2:latest",
  ]);
  assert.deepEqual(installedModels({ state: "ready" }), []);
  assert.deepEqual(installedModels(null), []);
});

test("pullStatusLabel translates known statuses", function () {
  assert.equal(pullStatusLabel("downloading"), "Скачиваем модель");
  assert.equal(pullStatusLabel("downloading 3f2a"), "Скачиваем модель");
  assert.equal(pullStatusLabel("pulling manifest"), "Получаем манифест");
  assert.equal(pullStatusLabel("verifying sha256 digest"), "Проверяем контрольную сумму");
  assert.equal(pullStatusLabel("custom step"), "custom step");
  assert.equal(pullStatusLabel(""), "Скачиваем модель");
  assert.equal(pullStatusLabel(undefined), "Скачиваем модель");
});

test("clampPercent keeps the value inside 0..100", function () {
  assert.equal(clampPercent(42.6), 43);
  assert.equal(clampPercent(-5), 0);
  assert.equal(clampPercent(140), 100);
  assert.equal(clampPercent(Number.NaN), 0);
  assert.equal(clampPercent("37"), 37);
});

test("formatBytes uses Russian units", function () {
  assert.equal(formatBytes(0), "0 Б");
  assert.equal(formatBytes(512), "512 Б");
  assert.equal(formatBytes(1024), "1,0 КБ");
  assert.equal(formatBytes(6.2 * 1024 * 1024 * 1024), "6,2 ГБ");
});

test("progressDetail needs a positive total", function () {
  assert.equal(progressDetail({ completed: 100, total: 0 }), "");
  assert.equal(progressDetail({ completed: 100, total: 200 }), "100 Б из 200 Б");
  assert.equal(progressDetail(null), "");
});
