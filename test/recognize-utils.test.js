import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_BASE64_BYTES,
  MAX_FILE_BYTES,
  UiError,
  assertBase64Size,
  canRecognize,
  httpError,
  sanitizeTechnical,
  validateFile,
} from "../src/recognize-utils.js";

test("validateFile rejects a GIF even when the MIME type is empty", function () {
  assert.equal(
    validateFile({ name: "photo.gif", type: "", size: 1024 }),
    "Поддерживаются только PNG и JPG.",
  );
});

test("validateFile falls back to the extension when type is empty", function () {
  assert.equal(validateFile({ name: "SCAN.JPG", type: "", size: 1024 }), "");
  assert.equal(validateFile({ name: "scan.jpeg", type: "", size: 1024 }), "");
  assert.equal(validateFile({ name: "scan.png", type: "", size: 1024 }), "");
});

test("validateFile rejects empty and oversized files", function () {
  assert.equal(validateFile({ name: "scan.png", type: "image/png", size: 0 }), "Файл пустой.");
  assert.equal(
    validateFile({ name: "scan.png", type: "image/png", size: MAX_FILE_BYTES + 1 }),
    "Файл больше 15,0 МБ.",
  );
  assert.equal(validateFile({ name: "scan.png", type: "image/png", size: MAX_FILE_BYTES }), "");
});

test("assertBase64Size accepts exactly the limit and rejects one byte more", function () {
  assert.doesNotThrow(function () {
    assertBase64Size("");
  });
  assert.doesNotThrow(function () {
    assertBase64Size("A".repeat(MAX_BASE64_BYTES));
  });

  assert.throws(
    function () {
      assertBase64Size("A".repeat(MAX_BASE64_BYTES + 1));
    },
    function (error) {
      assert.ok(error instanceof UiError);
      assert.equal(error.title, "Изображение слишком велико для отправки");
      assert.match(error.detail, /20,0 МБ/);
      return true;
    },
  );
});

test("sanitizeTechnical drops a stack trace and keeps the message", function () {
  const text =
    "Error: boom\n    at run (C:\\app\\src\\main.js:10:5)\n    at start (C:\\app\\src\\main.js:20:3)";
  assert.equal(sanitizeTechnical(text), "Error: boom");
  assert.equal(sanitizeTechnical("\n    at onlyStack\n    at deeper"), "");
});

test("sanitizeTechnical hides Windows and Unix paths", function () {
  assert.equal(
    sanitizeTechnical("failed to open C:\\Users\\oleg\\secret\\file.txt"),
    "failed to open <path>",
  );
  assert.equal(sanitizeTechnical("open /home/oleg/secret.txt failed"), "open <path> failed");
});

test("sanitizeTechnical strips control characters and truncates at 160", function () {
  assert.equal(sanitizeTechnical("bad\u0000text\u001fhere\u007f!"), "bad text here !");
  assert.equal(sanitizeTechnical("x".repeat(200)).length, 160);
  assert.equal(sanitizeTechnical(null), "");
  assert.equal(sanitizeTechnical(undefined), "");
});

test("httpError maps 404 to the missing-model message", function () {
  const error = httpError(404, { error: "model 'qwen2.5vl:7b' not found" }, "raw");
  assert.ok(error instanceof UiError);
  assert.equal(error.title, "Модель qwen2.5vl:7b не найдена");
  assert.match(error.detail, /ollama pull qwen2\.5vl:7b/);
  assert.match(error.tech, /^HTTP_404/);
});

test("httpError maps 500 with an empty error field to a generic message", function () {
  const error = httpError(500, { error: "" }, "internal failure");
  assert.equal(error.title, "Ollama вернула ошибку (HTTP 500)");
  assert.equal(error.detail, "Сервер вернул пустой ответ.");
  assert.equal(error.tech, "HTTP_500 · internal failure");
});

test("httpError tolerates a null payload", function () {
  const error = httpError(500, null, "");
  assert.equal(error.title, "Ollama вернула ошибку (HTTP 500)");
  assert.equal(error.detail, "Сервер вернул пустой ответ.");
  assert.match(error.tech, /^HTTP_500/);
});

test("httpError sanitizes a server message with a path", function () {
  const error = httpError(500, { error: "boom at C:\\tmp\\secret.txt" }, "raw");
  assert.equal(error.detail, "boom at <path>");
});

test("canRecognize requires a file and an idle state", function () {
  assert.equal(canRecognize({ busy: false, file: null }), false);
  assert.equal(canRecognize({ busy: true, file: { name: "scan.png" } }), false);
  assert.equal(canRecognize({ busy: false, file: { name: "scan.png" } }), true);
});
