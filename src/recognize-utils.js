/**
 * Чистые функции распознавания: валидация файла, лимит Base64,
 * санитайзер технических сообщений и маппинг HTTP-ошибок Ollama.
 *
 * Модуль не обращается к DOM, Tauri и сети, поэтому его ветки
 * покрываются обычными тестами `node --test`.
 */

export const MODEL = "qwen2.5vl:7b";
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
// Base64-тело запроса: 15 МБ файла превращаются примерно в 20 МБ.
// Явный предел страхует от отправки слишком большого тела в Ollama.
export const MAX_BASE64_BYTES = 20 * 1024 * 1024;
export const ALLOWED_TYPES = new Set(["image/png", "image/jpeg"]);
export const ALLOWED_EXT = /\.(png|jpe?g)$/i;

export class UiError extends Error {
  constructor(title, detail, tech) {
    super(title);
    this.name = "UiError";
    this.title = title;
    this.detail = detail || "";
    this.tech = tech || "";
  }
}

export function formatSize(bytes) {
  if (bytes < 1024) return bytes + " Б";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(".", ",") + " КБ";
  return (bytes / (1024 * 1024)).toFixed(1).replace(".", ",") + " МБ";
}

/**
 * Проверяет тип, расширение и размер файла.
 * Возвращает текст проблемы или пустую строку, если файл подходит.
 */
export function validateFile(file) {
  const typeOk = ALLOWED_TYPES.has(file.type) || ALLOWED_EXT.test(file.name);
  if (!typeOk) return "Поддерживаются только PNG и JPG.";
  if (file.size === 0) return "Файл пустой.";
  if (file.size > MAX_FILE_BYTES) return "Файл больше " + formatSize(MAX_FILE_BYTES) + ".";
  return "";
}

export function assertBase64Size(base64) {
  // Base64 состоит из ASCII-символов, поэтому длина строки равна числу байт тела.
  if (base64.length > MAX_BASE64_BYTES) {
    throw new UiError(
      "Изображение слишком велико для отправки",
      "Base64 занимает " +
        formatSize(base64.length) +
        " при лимите " +
        formatSize(MAX_BASE64_BYTES) +
        ". Уменьшите изображение или сожмите его и повторите попытку.",
    );
  }
}

const MAX_TECH_CHARS = 160;
const WINDOWS_PATH_RE = /[A-Za-z]:\\[^\s"'<>|]+/g;
const UNIX_PATH_RE = /(?:^|\s)\/(?:[^\s/'"]+\/)+[^\s'"]*/g;

/**
 * Оставляет в технической строке только безопасные детали:
 * код ошибки и короткое сообщение без путей и stack trace.
 */
export function sanitizeTechnical(text) {
  const lines = String(text == null ? "" : text).split(/\r?\n/);
  const firstLine = lines.find(function (line) {
    return line.trim() && !/^\s+at\s/.test(line);
  });

  return (
    String(firstLine || "")
      .replace(WINDOWS_PATH_RE, "<path>")
      .replace(UNIX_PATH_RE, " <path>")
      // eslint-disable-next-line no-control-regex -- sanitizer strips control characters
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_TECH_CHARS)
  );
}

/**
 * Превращает неуспешный ответ Ollama в UiError.
 * 404 и текст «not found / try pulling» означают отсутствие модели.
 */
export function httpError(status, payload, raw) {
  const apiError = payload && typeof payload.error === "string" ? payload.error.trim() : "";

  if (status === 404 || /not found|try pulling/i.test(apiError)) {
    return new UiError(
      "Модель " + MODEL + " не найдена",
      "Скачайте модель командой: ollama pull " + MODEL,
      "HTTP_" + status + " · " + sanitizeTechnical(apiError),
    );
  }

  return new UiError(
    "Ollama вернула ошибку (HTTP " + status + ")",
    apiError ? sanitizeTechnical(apiError) : "Сервер вернул пустой ответ.",
    "HTTP_" + status + (apiError ? "" : " · " + sanitizeTechnical(raw)),
  );
}

/** Можно ли запускать распознавание: нет активного запроса и выбран файл. */
export function canRecognize(state) {
  return !state.busy && Boolean(state.file);
}
