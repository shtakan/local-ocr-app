/**
 * Чистые функции распознавания: валидация файла, лимит Base64,
 * санитайзер технических сообщений и маппинг ошибок Rust-команды
 * recognize_image в сообщения интерфейса.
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

const HTTP_CODE_RE = /^http_(\d{3})$/;

/**
 * Превращает RecognizeError из Rust-команды recognize_image в UiError.
 *
 * Ошибка приходит объектом { status, code, message }: message уже санитизирован
 * в Rust, но здесь он проходит повторную чистку — на случай смены бэкенда.
 */
export function mapRecognizeErrorToUiError(error) {
  const code =
    error && typeof error === "object" && typeof error.code === "string" ? error.code : "";
  const message = sanitizeTechnical(error && typeof error === "object" ? error.message : "");
  const httpCode = HTTP_CODE_RE.exec(code);
  const status =
    error && typeof error === "object" && typeof error.status === "number"
      ? error.status
      : httpCode
        ? Number(httpCode[1])
        : null;

  if (code === "http_404") {
    return new UiError(
      "Модель " + MODEL + " не найдена",
      "Скачайте модель командой: ollama pull " + MODEL,
      "HTTP_404" + (message ? " · " + message : ""),
    );
  }

  if (code === "http_403") {
    return new UiError(
      "Ollama отклонила запрос (403)",
      "Проверьте OLLAMA_ORIGINS в окружении Ollama.",
      "HTTP_403" + (message ? " · " + message : ""),
    );
  }

  if (code === "connection_refused") {
    return new UiError(
      "Проверьте, запущен ли Ollama",
      "Не удалось подключиться к http://localhost:11434. Запустите Ollama (ollama serve) и повторите попытку.",
      "E_CONNECTION" + (message ? " · " + message : ""),
    );
  }

  if (code === "timeout") {
    return new UiError(
      "Ollama не ответила за 5 минут",
      "Модель могла не загрузиться в память. Проверьте ollama ps и повторите попытку.",
      "E_TIMEOUT" + (message ? " · " + message : ""),
    );
  }

  if (status !== null) {
    return new UiError(
      "Ollama вернула ошибку (HTTP " + status + ")",
      message || "Сервер вернул пустой ответ.",
      "HTTP_" + status,
    );
  }

  return new UiError(
    "Ollama вернула ошибку",
    message || "Неизвестная ошибка распознавания.",
    code ? "E_RECOGNIZE · " + code : "E_RECOGNIZE",
  );
}

/** Можно ли запускать распознавание: нет активного запроса и выбран файл. */
export function canRecognize(state) {
  return !state.busy && Boolean(state.file);
}
