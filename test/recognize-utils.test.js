import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_BASE64_BYTES,
  MAX_FILE_BYTES,
  UiError,
  assertBase64Size,
  canRecognize,
  mapRecognizeErrorToUiError,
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

test("mapRecognizeErrorToUiError maps http_404 to the missing-model message", function () {
  const error = mapRecognizeErrorToUiError({
    status: 404,
    code: "http_404",
    message: "model 'qwen2.5vl:7b' not found",
  });
  assert.ok(error instanceof UiError);
  assert.equal(error.title, "Модель qwen2.5vl:7b не найдена");
  assert.match(error.detail, /ollama pull qwen2\.5vl:7b/);
  assert.match(error.tech, /^HTTP_404/);
});

test("mapRecognizeErrorToUiError maps http_403 to the OLLAMA_ORIGINS hint", function () {
  const error = mapRecognizeErrorToUiError({
    status: 403,
    code: "http_403",
    message: "origin not allowed",
  });
  assert.equal(error.title, "Ollama отклонила запрос (403)");
  assert.match(error.detail, /OLLAMA_ORIGINS/);
  assert.equal(error.tech, "HTTP_403 · origin not allowed");
});

test("mapRecognizeErrorToUiError maps transport failures", function () {
  const connection = mapRecognizeErrorToUiError({
    status: null,
    code: "connection_refused",
    message: "connection refused",
  });
  assert.equal(connection.title, "Проверьте, запущен ли Ollama");
  assert.match(connection.detail, /ollama serve/);
  assert.match(connection.tech, /^E_CONNECTION/);

  const timeout = mapRecognizeErrorToUiError({
    status: null,
    code: "timeout",
    message: "",
  });
  assert.equal(timeout.title, "Ollama не ответила за 5 минут");
  assert.equal(timeout.tech, "E_TIMEOUT");
});

test("mapRecognizeErrorToUiError keeps http_500 generic and sanitized", function () {
  const empty = mapRecognizeErrorToUiError({ status: 500, code: "http_500", message: "" });
  assert.equal(empty.title, "Ollama вернула ошибку (HTTP 500)");
  assert.equal(empty.detail, "Сервер вернул пустой ответ.");
  assert.equal(empty.tech, "HTTP_500");

  const withPath = mapRecognizeErrorToUiError({
    status: 500,
    code: "http_500",
    message: "boom at C:\\tmp\\secret.txt",
  });
  assert.equal(withPath.detail, "boom at <path>");
});

test("mapRecognizeErrorToUiError falls back to a generic error", function () {
  const unknown = mapRecognizeErrorToUiError({ status: null, code: "weird", message: "" });
  assert.equal(unknown.title, "Ollama вернула ошибку");
  assert.equal(unknown.detail, "Неизвестная ошибка распознавания.");
  assert.equal(unknown.tech, "E_RECOGNIZE · weird");

  const empty = mapRecognizeErrorToUiError(null);
  assert.equal(empty.title, "Ollama вернула ошибку");
  assert.equal(empty.tech, "E_RECOGNIZE");
});

test("canRecognize requires a file and an idle state", function () {
  assert.equal(canRecognize({ busy: false, file: null }), false);
  assert.equal(canRecognize({ busy: true, file: { name: "scan.png" } }), false);
  assert.equal(canRecognize({ busy: false, file: { name: "scan.png" } }), true);
});
