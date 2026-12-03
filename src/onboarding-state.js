/**
 * Чистая логика мастера первого запуска: без DOM, Tauri и сети.
 * Её используют и интерфейс (src/onboarding.js), и тесты (node --test).
 */

export const TARGET_MODEL = "qwen2.5vl:7b";

const SCREEN_BY_STATE = {
  checking: "checking",
  not_running: "need-ollama",
  model_missing: "need-model",
  ready: "ready",
  error: "error",
};

/**
 * Переводит ответ Rust-команды check_ollama_status() в экран мастера.
 *
 * @param {{ state?: string, installed_models?: string[] } | null | undefined} status
 * @returns {"checking" | "need-ollama" | "need-model" | "ready" | "error"}
 */
export function mapStatusToScreen(status) {
  if (status === null || status === undefined) return "checking";
  if (typeof status !== "object") return "error";
  return SCREEN_BY_STATE[status.state] || "error";
}

/** Достаёт из ответа команды только непустые имена моделей. */
export function installedModels(status) {
  if (!status || !Array.isArray(status.installed_models)) return [];
  return status.installed_models.filter(function (name) {
    return typeof name === "string" && name.trim() !== "";
  });
}

const STATUS_LABELS = {
  "pulling manifest": "Получаем манифест",
  "verifying sha256 digest": "Проверяем контрольную сумму",
  "writing manifest": "Сохраняем манифест",
  "removing any unused layers": "Освобождаем место",
  downloading: "Скачиваем модель",
  success: "Готово",
};

/** Человекочитаемая подпись статуса Ollama; неизвестный статус показываем как есть. */
export function pullStatusLabel(status) {
  if (typeof status !== "string") return "Скачиваем модель";
  const clean = status.trim();
  if (!clean) return "Скачиваем модель";
  const key = clean.toLowerCase();
  if (key.indexOf("downloading") === 0) return STATUS_LABELS.downloading;
  return STATUS_LABELS[key] || clean;
}

/** Приводит процент к целому числу 0…100. */
export function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(100, Math.max(0, Math.round(number)));
}

const SIZE_UNITS = ["Б", "КБ", "МБ", "ГБ", "ТБ"];

/** «1,2 ГБ» — размер в человекочитаемом виде. */
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 Б";

  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < SIZE_UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }

  const digits = unit === 0 ? 0 : 1;
  return size.toFixed(digits).replace(".", ",") + " " + SIZE_UNITS[unit];
}

/** Подпись «250 МБ из 6,2 ГБ»; при неизвестном total строка пустая. */
export function progressDetail(progress) {
  if (!progress || typeof progress !== "object") return "";
  const total = Number(progress.total);
  const completed = Number(progress.completed);
  if (!Number.isFinite(total) || total <= 0) return "";
  if (!Number.isFinite(completed) || completed < 0) return "";
  return formatBytes(completed) + " из " + formatBytes(total);
}
