import { invoke } from "@tauri-apps/api/core";
import { extractJsonPayload } from "./json-utils.js";
import { createOnboarding } from "./onboarding.js";
import {
  UiError,
  assertBase64Size,
  canRecognize,
  formatSize,
  mapRecognizeErrorToUiError,
  sanitizeTechnical,
  validateFile,
} from "./recognize-utils.js";

const el = {
  dropzone: document.querySelector("#dropzone"),
  fileInput: document.querySelector("#file-input"),
  empty: document.querySelector("#dropzone-empty"),
  preview: document.querySelector("#preview"),
  previewImg: document.querySelector("#preview-img"),
  fileName: document.querySelector("#file-name"),
  fileInfo: document.querySelector("#file-info"),
  reset: document.querySelector("#reset"),
  prompt: document.querySelector("#prompt"),
  recognize: document.querySelector("#recognize"),
  recognizeLabel: document.querySelector("#recognize-label"),
  cancel: document.querySelector("#cancel"),
  status: document.querySelector("#status"),
  output: document.querySelector("#output"),
  badge: document.querySelector("#result-badge"),
  copy: document.querySelector("#copy"),
  alert: document.querySelector("#alert"),
  alertTitle: document.querySelector("#alert-title"),
  alertDetail: document.querySelector("#alert-detail"),
  alertTech: document.querySelector("#alert-tech"),
};

const state = {
  file: null,
  previewUrl: null,
  controller: null,
  abortReason: null,
  timer: null,
  startedAt: 0,
  busy: false,
  resultText: "",
};

function elapsedText() {
  const total = Math.max(0, (performance.now() - state.startedAt) / 1000);
  if (total < 60) return total.toFixed(1).replace(".", ",") + " с";
  return Math.floor(total / 60) + " мин " + Math.round(total % 60) + " с";
}

function setStatus(text, tone) {
  el.status.textContent = text;
  el.status.dataset.tone = tone || "idle";
}

function showAlert(title, detail, tech, tone) {
  el.alert.hidden = false;
  el.alert.dataset.tone = tone || "error";
  el.alertTitle.textContent = title;
  el.alertDetail.textContent = detail || "";
  el.alertTech.hidden = !tech;
  el.alertTech.textContent = tech || "";
}

function clearAlert() {
  el.alert.hidden = true;
  el.alertTitle.textContent = "";
  el.alertDetail.textContent = "";
  el.alertTech.hidden = true;
  el.alertTech.textContent = "";
}

function setBusy(busy) {
  state.busy = busy;
  el.recognize.classList.toggle("is-loading", busy);
  el.recognize.disabled = busy || !state.file;
  el.reset.disabled = busy;
  el.cancel.hidden = !busy;
  el.dropzone.classList.toggle("is-busy", busy);
  if (!busy) el.recognizeLabel.textContent = "Распознать";
}

function clearPreviewUrl() {
  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
}

function readImageSize(url) {
  return new Promise(function (resolve, reject) {
    const image = new Image();
    image.onload = function () {
      resolve(image.naturalWidth + "×" + image.naturalHeight);
    };
    image.onerror = function () {
      reject(new Error("Не удалось открыть изображение."));
    };
    image.src = url;
  });
}

async function selectFile(file) {
  if (state.busy) return;

  const problem = validateFile(file);
  if (problem) {
    showAlert("Не удалось загрузить изображение", problem);
    setStatus("Ошибка", "error");
    return;
  }

  clearAlert();
  clearPreviewUrl();
  state.file = file;
  state.previewUrl = URL.createObjectURL(file);

  el.previewImg.src = state.previewUrl;
  el.fileName.textContent = file.name;
  el.fileInfo.textContent = formatSize(file.size);
  el.empty.hidden = true;
  el.preview.hidden = false;
  el.reset.hidden = false;
  el.dropzone.classList.remove("is-dragging");
  el.recognize.disabled = false;
  setStatus("Файл загружен", "success");

  try {
    const dimensions = await readImageSize(state.previewUrl);
    if (state.file === file) {
      el.fileInfo.textContent = formatSize(file.size) + " · " + dimensions;
    }
  } catch {
    if (state.file === file) {
      resetSelection();
      showAlert("Не удалось открыть изображение", "Файл повреждён или формат не поддерживается.");
      setStatus("Ошибка", "error");
    }
  }
}

function resetSelection() {
  if (state.busy) return;
  clearPreviewUrl();
  state.file = null;
  el.previewImg.removeAttribute("src");
  el.preview.hidden = true;
  el.empty.hidden = false;
  el.reset.hidden = true;
  el.fileName.textContent = "";
  el.fileInfo.textContent = "";
  el.recognize.disabled = true;
  el.dropzone.classList.remove("is-dragging");
  clearAlert();
  setStatus("Готово к работе");
}

function readFileAsDataUrl(file) {
  return new Promise(function (resolve, reject) {
    const reader = new FileReader();
    reader.onload = function () {
      resolve(String(reader.result || ""));
    };
    reader.onerror = function () {
      reject(reader.error || new Error("Не удалось прочитать файл."));
    };
    reader.readAsDataURL(file);
  });
}

async function fileToBase64(file) {
  const dataUrl = await readFileAsDataUrl(file);
  const comma = dataUrl.indexOf(",");
  if (comma === -1 || dataUrl.slice(0, comma).indexOf("base64") === -1) {
    throw new UiError(
      "Не удалось закодировать изображение",
      "FileReader вернул неожиданный формат данных.",
    );
  }
  return dataUrl.slice(comma + 1);
}

function abortError() {
  return new DOMException("Распознавание отменено", "AbortError");
}

/**
 * Запускает Rust-команду recognize_image.
 *
 * AbortController отменяет только ожидание во фронтенде: invoke не принимает
 * signal, поэтому сам Rust-запрос продолжается в фоне до своего таймаута
 * (5 минут). Полная отмена на стороне Rust — Roadmap v0.2.0.
 */
async function invokeRecognize(base64, prompt, signal) {
  if (signal.aborted) throw abortError();

  const pending = invoke("recognize_image", { base64, prompt });
  const cancelled = new Promise(function (_resolve, reject) {
    signal.addEventListener(
      "abort",
      function () {
        reject(abortError());
      },
      { once: true },
    );
  });

  const payload = await Promise.race([pending, cancelled]);
  const text = payload && typeof payload.response === "string" ? payload.response : "";
  if (!text.trim()) {
    throw new UiError("Пустой ответ модели", "Rust-команда вернула ответ без поля response.");
  }
  return text;
}

function startTimer() {
  stopTimer();
  state.startedAt = performance.now();
  tickTimer();
  state.timer = window.setInterval(tickTimer, 1000);
}

function tickTimer() {
  const seconds = Math.max(0, Math.floor((performance.now() - state.startedAt) / 1000));
  el.recognizeLabel.textContent = "Распознаю… " + seconds + " с";
}

function stopTimer() {
  if (state.timer) {
    window.clearInterval(state.timer);
    state.timer = null;
  }
}

function handleError(error) {
  if (state.abortReason === "user") {
    setStatus("Распознавание отменено");
    return;
  }

  if (error instanceof UiError) {
    showAlert(error.title, error.detail, sanitizeTechnical(error.tech));
    setStatus("Ошибка", "error");
    return;
  }

  const uiError = mapRecognizeErrorToUiError(error);
  const code = error && typeof error === "object" ? error.code : "";
  const statusText =
    code === "timeout"
      ? "Тайм-аут"
      : code === "connection_refused"
        ? "Нет соединения с Ollama"
        : "Ошибка";

  showAlert(uiError.title, uiError.detail, sanitizeTechnical(uiError.tech));
  setStatus(statusText, "error");
  if (code !== "timeout") console.error(error);
}

async function recognize() {
  if (!canRecognize(state)) return;

  // Мастер пропущен или Ollama перестала отвечать — показываем напоминание,
  // но запрос всё равно не отправляем: без модели он вернёт ошибку.
  if (!onboarding.isReady()) {
    onboarding.showReminder();
    return;
  }

  const prompt = el.prompt.value.trim();
  if (!prompt) {
    showAlert("Введите промпт", "Например: Extract data to JSON format");
    el.prompt.focus();
    return;
  }

  clearAlert();
  state.resultText = "";
  el.output.textContent = "";
  el.output.scrollTop = 0;
  el.copy.disabled = true;
  el.copy.classList.remove("is-done");
  el.badge.hidden = true;
  el.badge.classList.remove("is-warn");

  const controller = new AbortController();
  state.controller = controller;
  state.abortReason = null;

  setBusy(true);
  startTimer();
  setStatus("Ollama обрабатывает изображение…");

  try {
    const base64 = await fileToBase64(state.file);
    assertBase64Size(base64);

    // Таймаут 5 минут живёт в Rust (RECOGNIZE_TIMEOUT); здесь только ожидание.
    const modelText = await invokeRecognize(base64, prompt, controller.signal);
    const result = extractJsonPayload(modelText);
    state.resultText = result.ok ? result.pretty : result.text;
    el.output.textContent = state.resultText;
    el.output.scrollTop = 0;
    el.copy.disabled = false;
    el.badge.hidden = false;

    if (result.ok) {
      el.badge.textContent = "JSON";
      el.badge.classList.remove("is-warn");
      setStatus("Готово за " + elapsedText(), "success");
    } else {
      el.badge.textContent = "не JSON";
      el.badge.classList.add("is-warn");
      showAlert(
        "Модель вернула невалидный JSON",
        "Ответ показан как есть. Уточните промпт: Return only valid JSON, no commentary.",
        sanitizeTechnical(result.error),
        "warn",
      );
      setStatus("Готово, но ответ не JSON", "warn");
    }
  } catch (error) {
    handleError(error);
  } finally {
    stopTimer();
    state.controller = null;
    state.abortReason = null;
    setBusy(false);
  }
}

function cancelRecognition() {
  if (!state.controller) return;
  state.abortReason = "user";
  state.controller.abort();
}

async function copyResult() {
  if (!state.resultText) return;

  const original = el.copy.textContent;

  try {
    await navigator.clipboard.writeText(state.resultText);
  } catch {
    const area = document.createElement("textarea");
    area.value = state.resultText;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
    } catch {
      setStatus("Не удалось скопировать", "error");
      area.remove();
      return;
    }
    area.remove();
  }

  el.copy.textContent = "Скопировано";
  el.copy.classList.add("is-done");
  window.setTimeout(function () {
    el.copy.textContent = original;
    el.copy.classList.remove("is-done");
  }, 1600);
}

function pickFile() {
  if (!state.busy) el.fileInput.click();
}

function isFileDrag(event) {
  const types = event.dataTransfer && event.dataTransfer.types;
  return !!types && Array.prototype.indexOf.call(types, "Files") !== -1;
}

let dragDepth = 0;

el.dropzone.addEventListener("click", function (event) {
  if (event.target === el.fileInput) return;
  pickFile();
});

el.dropzone.addEventListener("keydown", function (event) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    pickFile();
  }
});

el.fileInput.addEventListener("change", function () {
  const file = el.fileInput.files && el.fileInput.files[0];
  if (file) selectFile(file);
  el.fileInput.value = "";
});

el.dropzone.addEventListener("dragenter", function (event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dragDepth += 1;
  if (!state.busy) el.dropzone.classList.add("is-dragging");
});

el.dropzone.addEventListener("dragover", function (event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
});

el.dropzone.addEventListener("dragleave", function (event) {
  if (!isFileDrag(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) el.dropzone.classList.remove("is-dragging");
});

el.dropzone.addEventListener("drop", function (event) {
  event.preventDefault();
  event.stopPropagation();
  dragDepth = 0;
  el.dropzone.classList.remove("is-dragging");
  if (state.busy) return;
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) selectFile(file);
});

window.addEventListener("dragover", function (event) {
  event.preventDefault();
});

window.addEventListener("drop", function (event) {
  event.preventDefault();
});

el.recognize.addEventListener("click", recognize);
el.cancel.addEventListener("click", cancelRecognition);
el.copy.addEventListener("click", copyResult);
el.reset.addEventListener("click", resetSelection);

el.prompt.addEventListener("keydown", function (event) {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    recognize();
  }
});

window.addEventListener("beforeunload", clearPreviewUrl);

const onboarding = createOnboarding({
  onEnterMain: function () {
    setStatus("Готово к работе");
  },
});

// Мастер сам решает, что показать первым: экран проверки, основной экран
// или напоминание о настройке.
onboarding.start();
