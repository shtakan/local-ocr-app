//! Проверка окружения Ollama, потоковая загрузка модели, распознавание
//! изображения и открытие страницы загрузки.
//!
//! Все сетевые запросы выполняются в Rust: фронтенд вообще не ходит в сеть,
//! поэтому Ollama не видит Origin `http://tauri.localhost` и не применяет
//! OLLAMA_ORIGINS-фильтр. Наружу отдаются безопасные DTO без путей файловой
//! системы и внутренних деталей.

use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

/// Базовый адрес локального API Ollama: пользователь его не настраивает.
const OLLAMA_BASE_URL: &str = "http://localhost:11434";
/// Целевая модель: одно имя для проверки, скачивания и распознавания.
pub const MODEL: &str = "qwen2.5vl:7b";
/// Единственный адрес, который приложение открывает в браузере.
const OLLAMA_DOWNLOAD_URL: &str = "https://ollama.com/download";

/// Проверка статуса обязана укладываться в две секунды.
const STATUS_TIMEOUT: Duration = Duration::from_secs(2);
/// Установка соединения для скачивания модели.
const PULL_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Столько Ollama может молчать между чанками, прежде чем считаем связь потерянной.
const PULL_READ_TIMEOUT: Duration = Duration::from_secs(120);

/// Общий дедлайн одного распознавания: при первом запросе модель грузится
/// в память, поэтому 5 минут. Отмены внутри Rust пока нет — Roadmap v0.2.0.
const RECOGNIZE_TIMEOUT: Duration = Duration::from_secs(300);
/// Установка соединения с локальной Ollama.
const RECOGNIZE_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Сколько символов промпта принимаем; остальное — invalid_input.
const MAX_PROMPT_CHARS: usize = 8000;
/// Base64-тело запроса: 15 МБ файла превращаются примерно в 20 МБ.
const MAX_BASE64_BYTES: usize = 20 * 1024 * 1024;

/// Ограничение длины имени модели из требований.
const MAX_MODEL_NAME_LEN: usize = 128;
/// Максимальная длина одной строки NDJSON: защита от бесконечного буфера.
const MAX_LINE_BYTES: usize = 64 * 1024;
/// Сколько символов текста ошибки можно показать пользователю.
const MAX_SHORT_ERROR_CHARS: usize = 200;

const ERR_INVALID_MODEL: &str = "invalid model name";
const ERR_PULL_CONNECTION: &str =
    "Не удалось подключиться к Ollama. Проверьте, что она запущена, и повторите попытку.";
const ERR_PULL_STREAM: &str = "Соединение с Ollama прервалось во время скачивания модели.";
const ERR_PULL_SILENT: &str = "Ollama завершила скачивание без подтверждения успеха.";
const ERR_PULL_GENERIC: &str =
    "Ollama не смогла скачать модель. Проверьте соединение и повторите попытку.";
const ERR_RECOGNIZE_CONNECTION: &str =
    "Не удалось подключиться к Ollama. Проверьте, что она запущена, и повторите попытку.";
const ERR_RECOGNIZE_TIMEOUT: &str =
    "Ollama не ответила за 5 минут. Модель могла не загрузиться в память.";
const ERR_RECOGNIZE_INVALID: &str = "Ollama вернула ответ неизвестного формата.";
const ERR_INPUT_IMAGE_EMPTY: &str = "Изображение не передано.";
const ERR_INPUT_IMAGE_LARGE: &str = "Изображение больше 20 МБ в Base64.";
const ERR_INPUT_IMAGE_FORMAT: &str = "Изображение передано в неверном формате.";
const ERR_INPUT_PROMPT_EMPTY: &str = "Промпт пустой.";
const ERR_INPUT_PROMPT_LONG: &str = "Промпт длиннее 8000 символов.";
const ERR_INPUT_PROMPT_NULL: &str = "Промпт содержит недопустимые символы.";

/// Состояние окружения, которое получает мастер первого запуска.
///
/// Сериализуется как `{"state": "..."}`: во фронтенде нет путей и внутренних
/// деталей, только состояния и список имён моделей.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum OllamaStatus {
    /// Соединение не установлено: Ollama не запущена или недоступна.
    NotRunning,
    /// Сервер запущен, нужная модель уже скачана.
    Ready { installed_models: Vec<String> },
    /// Сервер запущен, но целевой модели нет.
    ModelMissing { installed_models: Vec<String> },
    /// Ответ сервера не удалось обработать.
    Error { code: String, message: String },
}

/// Один шаг прогресса скачивания модели.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PullProgress {
    pub status: String,
    pub percent: u8,
    pub completed: u64,
    pub total: u64,
}

/// Одна разобранная строка NDJSON от `/api/pull`.
#[derive(Debug, PartialEq, Eq)]
pub enum PullLine {
    /// Строка с прогрессом, её можно отправлять в UI.
    Progress(PullProgress),
    /// Финальная строка со статусом `success`.
    Done,
    /// Сервер сообщил об ошибке; текст уже санитизирован.
    Failed(String),
    /// Битая или неинформативная строка: пропускаем, поток продолжается.
    Skipped,
}

#[derive(Debug, Deserialize)]
struct RawPullLine {
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    total: Option<u64>,
    #[serde(default)]
    completed: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct TagsResponse {
    #[serde(default)]
    models: Vec<TagEntry>,
}

#[derive(Debug, Deserialize)]
struct TagEntry {
    #[serde(default)]
    name: String,
}

/// Проверяет имя модели по правилу
/// `^[a-z0-9][a-z0-9._-]*(/[a-z0-9._-]+)?(:[a-z0-9._-]+)?$` и длине до 128.
///
/// Разбор ручной, без регулярных выражений: правило короткое, а лишняя
/// зависимость в релизной сборке не нужна.
pub fn validate_model_name(model: &str) -> Result<(), String> {
    if model.is_empty() || model.len() > MAX_MODEL_NAME_LEN {
        return Err(ERR_INVALID_MODEL.to_string());
    }

    let (name_part, tag) = match model.split_once(':') {
        Some((name_part, tag)) => (name_part, Some(tag)),
        None => (model, None),
    };
    let (head, tail) = match name_part.split_once('/') {
        Some((head, tail)) => (head, Some(tail)),
        None => (name_part, None),
    };

    let mut chars = head.chars();
    match chars.next() {
        Some(first) if first.is_ascii_lowercase() || first.is_ascii_digit() => {}
        _ => return Err(ERR_INVALID_MODEL.to_string()),
    }
    if !chars.all(is_name_char) {
        return Err(ERR_INVALID_MODEL.to_string());
    }
    if let Some(tail) = tail {
        if tail.is_empty() || !tail.chars().all(is_name_char) {
            return Err(ERR_INVALID_MODEL.to_string());
        }
    }
    if let Some(tag) = tag {
        if tag.is_empty() || !tag.chars().all(is_name_char) {
            return Err(ERR_INVALID_MODEL.to_string());
        }
    }

    Ok(())
}

fn is_name_char(ch: char) -> bool {
    ch.is_ascii_lowercase() || ch.is_ascii_digit() || matches!(ch, '.' | '_' | '-')
}

/// Совпадает ли имя модели из `/api/tags` с целевой.
///
/// Ollama всегда отдаёт имя с тегом, но допускаем и `:latest`, и имя без тега.
pub fn is_target_model(name: &str) -> bool {
    let normalized = name.trim().to_ascii_lowercase();
    normalized == MODEL || normalized == "qwen2.5vl:latest" || normalized == "qwen2.5vl"
}

/// Превращает тело ответа `/api/tags` в состояние для мастера.
pub fn status_from_tags_payload(payload: &str) -> OllamaStatus {
    let parsed: TagsResponse = match serde_json::from_str(payload) {
        Ok(parsed) => parsed,
        Err(_) => {
            return OllamaStatus::Error {
                code: "invalid_response".to_string(),
                message: "Ollama вернула ответ неизвестного формата.".to_string(),
            }
        }
    };

    let mut installed_models: Vec<String> = Vec::new();
    for entry in parsed.models {
        let name = entry.name.trim().to_string();
        if name.is_empty() || installed_models.contains(&name) {
            continue;
        }
        installed_models.push(name);
    }

    if installed_models.iter().any(|name| is_target_model(name)) {
        OllamaStatus::Ready { installed_models }
    } else {
        OllamaStatus::ModelMissing { installed_models }
    }
}

/// Разбирает одну строку NDJSON, не выполняя никаких сетевых действий.
pub fn parse_pull_line(line: &str) -> PullLine {
    let raw: RawPullLine = match serde_json::from_str(line) {
        Ok(raw) => raw,
        Err(_) => return PullLine::Skipped,
    };

    let RawPullLine {
        status,
        error,
        total,
        completed,
    } = raw;

    if let Some(error) = error
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return PullLine::Failed(sanitize_error_message(error));
    }

    let status: String = status
        .as_deref()
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(64)
        .collect();
    if status.is_empty() {
        return PullLine::Skipped;
    }
    if status.eq_ignore_ascii_case("success") {
        return PullLine::Done;
    }

    let total = total.unwrap_or(0);
    let completed = completed.unwrap_or(0);
    PullLine::Progress(PullProgress {
        status,
        percent: percent_of(completed, total),
        completed,
        total,
    })
}

/// `completed / total` в процентах; при `total == 0` прогресс неизвестен.
pub fn percent_of(completed: u64, total: u64) -> u8 {
    if total == 0 {
        return 0;
    }
    let bounded = completed.min(total);
    ((bounded.saturating_mul(100)) / total).min(100) as u8
}

/// Оставляет от текста ошибки одну строку без путей и stack trace.
///
/// Возвращает пустую строку, если после чистки не осталось ничего безопасного.
fn sanitize_short(raw: &str) -> String {
    let first_line = raw.lines().next().unwrap_or_default().trim();
    let collapsed = first_line.split_whitespace().collect::<Vec<_>>().join(" ");
    let cleaned: String = collapsed.chars().filter(|ch| !ch.is_control()).collect();

    if cleaned.is_empty() || looks_like_internal(&cleaned) {
        return String::new();
    }

    cleaned.chars().take(MAX_SHORT_ERROR_CHARS).collect()
}

/// Текст ошибки pull: одна безопасная строка с префиксом «Ollama:».
fn sanitize_error_message(raw: &str) -> String {
    let cleaned = sanitize_short(raw);
    if cleaned.is_empty() {
        return ERR_PULL_GENERIC.to_string();
    }
    format!("Ollama: {cleaned}")
}

fn looks_like_internal(text: &str) -> bool {
    text.contains(" at ")
        || text.contains(":\\")
        || text.contains("\\\\")
        || text.starts_with('/')
        || text.contains("/Users/")
        || text.contains("/home/")
}

fn error_status(code: &str, message: &str) -> OllamaStatus {
    OllamaStatus::Error {
        code: code.to_string(),
        message: message.to_string(),
    }
}

/// Не-2xx ответ /api/tags — это Error, а не NotRunning:
/// соединение установлено, значит сервер запущен и ответил осознанно.
fn http_error_status(code: u16) -> OllamaStatus {
    error_status(
        &format!("http_{code}"),
        &format!("Ollama ответила кодом {code}."),
    )
}

/// Опрашивает `/api/tags`; любые проблемы транспорта означают NotRunning.
async fn probe_ollama() -> OllamaStatus {
    let client = match reqwest::Client::builder()
        .connect_timeout(STATUS_TIMEOUT)
        .timeout(STATUS_TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(_) => return error_status("client_error", "Не удалось создать HTTP-клиент."),
    };

    let response = match client
        .get(format!("{OLLAMA_BASE_URL}/api/tags"))
        .send()
        .await
    {
        Ok(response) => response,
        Err(_) => return OllamaStatus::NotRunning,
    };

    let http_status = response.status();
    if !http_status.is_success() {
        return http_error_status(http_status.as_u16());
    }

    match response.text().await {
        Ok(body) => status_from_tags_payload(&body),
        Err(_) => error_status("read_error", "Не удалось прочитать ответ Ollama."),
    }
}

/// Проверяет, запущена ли Ollama и скачана ли `qwen2.5vl:7b`.
///
/// Команда не возвращает `Err`: любая проблема описывается вариантом
/// `OllamaStatus::Error`, чтобы UI всегда получал предсказуемую форму.
#[tauri::command]
pub async fn check_ollama_status() -> OllamaStatus {
    probe_ollama().await
}

/// Скачивает модель потоком и отправляет прогресс в канал Tauri.
///
/// Общего таймаута у загрузки нет намеренно: pull может идти сколько нужно
/// (модель ~6 ГБ), а живое соединение нельзя обрывать по дедлайну.
/// Отмена — закрытие приложения; кнопка отмены в UI запланирована на
/// Roadmap v0.2.0. Ограничены только установка соединения (10 с) и пауза
/// между чанками (120 с): они ловят мёртвую сеть, а не долгую загрузку.
#[tauri::command]
pub async fn pull_model(model: String, on_progress: Channel<PullProgress>) -> Result<(), String> {
    validate_model_name(&model)?;
    pull_model_stream(&model, &on_progress).await
}

async fn pull_model_stream(model: &str, on_progress: &Channel<PullProgress>) -> Result<(), String> {
    // timeout() сознательно не задаём: общий дедлайн оборвал бы долгую, но
    // живую загрузку. PULL_*_TIMEOUT ограничивают только мёртвое соединение.
    let client = reqwest::Client::builder()
        .connect_timeout(PULL_CONNECT_TIMEOUT)
        .read_timeout(PULL_READ_TIMEOUT)
        .build()
        .map_err(|_| ERR_PULL_GENERIC.to_string())?;

    let response = client
        .post(format!("{OLLAMA_BASE_URL}/api/pull"))
        .json(&serde_json::json!({ "name": model, "stream": true }))
        .send()
        .await
        .map_err(|_| ERR_PULL_CONNECTION.to_string())?;

    let http_status = response.status();
    if !http_status.is_success() {
        return Err(match http_status.as_u16() {
            404 => "Ollama не нашла такую модель в библиотеке. Проверьте имя.".to_string(),
            403 => "Ollama запретила скачивание модели.".to_string(),
            code => format!("Ollama вернула HTTP {code} при скачивании модели."),
        });
    }

    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::with_capacity(8192);
    let mut finished = false;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| ERR_PULL_STREAM.to_string())?;
        buffer.extend_from_slice(&chunk);
        if buffer.len() > MAX_LINE_BYTES && !buffer.contains(&b'\n') {
            return Err("Ollama вернула слишком длинную строку прогресса.".to_string());
        }

        while !finished {
            let Some(index) = buffer.iter().position(|byte| *byte == b'\n') else {
                break;
            };
            let line: Vec<u8> = buffer.drain(..=index).collect();
            finished = handle_pull_line(&line, on_progress)?;
        }

        if finished {
            break;
        }
    }

    if !finished && !buffer.is_empty() {
        finished = handle_pull_line(&buffer, on_progress)?;
    }

    if finished {
        Ok(())
    } else {
        Err(ERR_PULL_SILENT.to_string())
    }
}

/// Обрабатывает одну строку потока; `Ok(true)` означает успешное завершение.
fn handle_pull_line(raw: &[u8], on_progress: &Channel<PullProgress>) -> Result<bool, String> {
    let text = String::from_utf8_lossy(raw);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }

    match parse_pull_line(trimmed) {
        PullLine::Done => Ok(true),
        PullLine::Progress(progress) => {
            let _ = on_progress.send(progress);
            Ok(false)
        }
        PullLine::Failed(message) => Err(message),
        PullLine::Skipped => Ok(false),
    }
}

/// Открывает страницу загрузки Ollama в браузере по умолчанию.
///
/// URL захардкожен: команда не принимает аргументов, поэтому открыть
/// произвольный адрес из фронтенда нельзя.
#[tauri::command]
pub fn open_ollama_download(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    app.opener()
        .open_url(OLLAMA_DOWNLOAD_URL, None::<&str>)
        .map_err(|_| {
            "Не удалось открыть браузер. Откройте https://ollama.com/download вручную.".to_string()
        })
}

/// Успешный ответ распознавания: только текст модели.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecognizeResponse {
    pub response: String,
}

/// Ошибка распознавания в форме, пригодной для фронтенда.
///
/// `code` — короткий машинный код (`http_<код>`, `connection_refused`,
/// `timeout`, `invalid_response`, `invalid_input`); `message` уже санитизирован:
/// без путей и stack trace, не длиннее 200 символов.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecognizeError {
    pub status: Option<u16>,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct GenerateResponse {
    #[serde(default)]
    response: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GenerateErrorBody {
    #[serde(default)]
    error: Option<String>,
}

fn recognize_error(code: &str, message: &str) -> RecognizeError {
    RecognizeError {
        status: None,
        code: code.to_string(),
        message: message.to_string(),
    }
}

/// Проверяет вход команды распознавания: без сети и без копирования Base64.
pub(crate) fn validate_recognize_input(base64: &str, prompt: &str) -> Result<(), RecognizeError> {
    if base64.is_empty() {
        return Err(recognize_error("invalid_input", ERR_INPUT_IMAGE_EMPTY));
    }
    if base64.len() > MAX_BASE64_BYTES {
        return Err(recognize_error("invalid_input", ERR_INPUT_IMAGE_LARGE));
    }

    // Base64 — это ASCII без пробелов. Сначала проверяем края (дешёвый признак
    // порчи кодировки), затем все байты: перевод строки внутри сломал бы
    // JSON-поле `images`.
    let bytes = base64.as_bytes();
    if bytes.first().is_some_and(|byte| !byte.is_ascii())
        || bytes.last().is_some_and(|byte| !byte.is_ascii())
        || bytes
            .iter()
            .any(|byte| !byte.is_ascii() || byte.is_ascii_whitespace())
    {
        return Err(recognize_error("invalid_input", ERR_INPUT_IMAGE_FORMAT));
    }

    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err(recognize_error("invalid_input", ERR_INPUT_PROMPT_EMPTY));
    }
    if prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(recognize_error("invalid_input", ERR_INPUT_PROMPT_LONG));
    }
    if prompt.contains('\0') {
        return Err(recognize_error("invalid_input", ERR_INPUT_PROMPT_NULL));
    }

    Ok(())
}

/// Разбирает ответ `/api/generate` без сети: тесты гоняют его напрямую.
///
/// 2xx требует непустое строковое поле `response`; иначе — `invalid_response`.
/// Не-2xx превращается в `http_<код>` с санитизированным текстом ошибки.
pub(crate) fn parse_recognize_response(
    status: u16,
    body: &str,
) -> Result<RecognizeResponse, RecognizeError> {
    if (200..300).contains(&status) {
        let parsed: GenerateResponse = serde_json::from_str(body)
            .map_err(|_| recognize_error("invalid_response", ERR_RECOGNIZE_INVALID))?;
        let response = parsed.response.unwrap_or_default();
        if response.trim().is_empty() {
            return Err(recognize_error("invalid_response", ERR_RECOGNIZE_INVALID));
        }
        return Ok(RecognizeResponse { response });
    }

    let api_error = serde_json::from_str::<GenerateErrorBody>(body)
        .ok()
        .and_then(|parsed| parsed.error)
        .unwrap_or_default();
    let message = sanitize_short(&api_error);

    Err(RecognizeError {
        status: Some(status),
        code: format!("http_{status}"),
        message: if message.is_empty() {
            format!("Ollama ответила кодом {status}.")
        } else {
            message
        },
    })
}

/// Распознаёт изображение через `/api/generate` из Rust.
///
/// Клиент НЕ передаёт Origin, поэтому Ollama не применяет OLLAMA_ORIGINS-фильтр;
/// это осознанно устраняет 403, который был у frontend plugin-http с origin
/// `http://tauri.localhost`.
///
/// Отмена в UI (AbortController) прекращает только ожидание во фронтенде: сам
/// HTTP-запрос живёт до общего таймаута. Полная отмена в Rust — Roadmap v0.2.0.
#[tauri::command]
pub async fn recognize_image(
    base64: String,
    prompt: String,
) -> Result<RecognizeResponse, RecognizeError> {
    validate_recognize_input(&base64, &prompt)?;
    let prompt = prompt.trim().to_string();
    request_recognize(&base64, &prompt).await
}

async fn request_recognize(
    base64: &str,
    prompt: &str,
) -> Result<RecognizeResponse, RecognizeError> {
    let client = reqwest::Client::builder()
        .connect_timeout(RECOGNIZE_CONNECT_TIMEOUT)
        .timeout(RECOGNIZE_TIMEOUT)
        .build()
        .map_err(|_| recognize_error("connection_refused", ERR_RECOGNIZE_CONNECTION))?;

    // Origin не выставляем: именно его отсутствие обходит OLLAMA_ORIGINS-фильтр.
    let response = client
        .post(format!("{OLLAMA_BASE_URL}/api/generate"))
        .json(&serde_json::json!({
            "model": MODEL,
            "prompt": prompt,
            "images": [base64],
            "stream": false,
            "options": { "temperature": 0 }
        }))
        .send()
        .await
        .map_err(classify_transport_error)?;

    let status = response.status().as_u16();
    let body = response.text().await.map_err(classify_transport_error)?;
    parse_recognize_response(status, &body)
}

fn classify_transport_error(error: reqwest::Error) -> RecognizeError {
    if error.is_timeout() {
        recognize_error("timeout", ERR_RECOGNIZE_TIMEOUT)
    } else {
        recognize_error("connection_refused", ERR_RECOGNIZE_CONNECTION)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_valid_model_names() {
        for name in [
            "qwen2.5vl:7b",
            "qwen2.5vl",
            "llama3.2",
            "library/qwen2.5vl:7b",
            "a.b_c-d:tag-1",
            "0day",
        ] {
            assert!(
                validate_model_name(name).is_ok(),
                "должно быть валидным: {name}"
            );
        }
    }

    #[test]
    fn rejects_path_traversal() {
        for name in ["../etc/passwd", "..\\..\\windows\\system32", "a/../../b"] {
            assert_eq!(
                validate_model_name(name),
                Err(ERR_INVALID_MODEL.to_string())
            );
        }
    }

    #[test]
    fn rejects_spaces_uppercase_and_bad_segments() {
        for name in [
            "qwen 2.5vl",
            "Qwen2.5VL:7b",
            "",
            ":7b",
            "qwen2.5vl:",
            "qwen2.5vl:7b:extra",
            "/qwen2.5vl",
            "qwen2.5vl/",
            "qwen/2.5 vl",
            "qwen2.5vl:7 b",
            "qwen2.5vl\\7b",
        ] {
            assert_eq!(
                validate_model_name(name),
                Err(ERR_INVALID_MODEL.to_string())
            );
        }
    }

    #[test]
    fn rejects_names_longer_than_limit() {
        // 129 — ровно на единицу больше лимита из требований.
        let long_name = "a".repeat(129);
        assert_eq!(
            validate_model_name(&long_name),
            Err(ERR_INVALID_MODEL.to_string())
        );
        let exact = "a".repeat(MAX_MODEL_NAME_LEN);
        assert!(validate_model_name(&exact).is_ok());
    }

    #[test]
    fn maps_http_server_error_to_error_status() {
        match http_error_status(500) {
            OllamaStatus::Error { code, message } => {
                assert_eq!(code, "http_500");
                assert!(!message.is_empty());
            }
            other => panic!("ожидали Error, получили {other:?}"),
        }
        assert!(matches!(http_error_status(503), OllamaStatus::Error { .. }));
    }

    #[test]
    fn maps_empty_tag_list_to_model_missing() {
        assert_eq!(
            status_from_tags_payload(r#"{"models":[]}"#),
            OllamaStatus::ModelMissing {
                installed_models: vec![]
            }
        );
    }

    #[test]
    fn maps_foreign_models_to_model_missing() {
        let payload = r#"{"models":[{"name":"llama3.2:latest"},{"name":"mistral:7b"}]}"#;
        assert_eq!(
            status_from_tags_payload(payload),
            OllamaStatus::ModelMissing {
                installed_models: vec!["llama3.2:latest".to_string(), "mistral:7b".to_string()]
            }
        );
    }

    #[test]
    fn maps_target_model_to_ready() {
        let payload = r#"{"models":[{"name":"llama3.2:latest"},{"name":"qwen2.5vl:7b"}]}"#;
        assert_eq!(
            status_from_tags_payload(payload),
            OllamaStatus::Ready {
                installed_models: vec!["llama3.2:latest".to_string(), "qwen2.5vl:7b".to_string()]
            }
        );
    }

    #[test]
    fn maps_latest_tag_to_ready() {
        let payload = r#"{"models":[{"name":"qwen2.5vl:latest"}]}"#;
        assert_eq!(
            status_from_tags_payload(payload),
            OllamaStatus::Ready {
                installed_models: vec!["qwen2.5vl:latest".to_string()]
            }
        );
    }

    #[test]
    fn maps_broken_payload_to_error() {
        match status_from_tags_payload("not json") {
            OllamaStatus::Error { code, message } => {
                assert_eq!(code, "invalid_response");
                assert!(!message.is_empty());
            }
            other => panic!("ожидали Error, получили {other:?}"),
        }
    }

    #[test]
    fn parses_progress_line() {
        let line = r#"{"status":"downloading","digest":"sha256:abc","total":1000,"completed":250}"#;
        assert_eq!(
            parse_pull_line(line),
            PullLine::Progress(PullProgress {
                status: "downloading".to_string(),
                percent: 25,
                completed: 250,
                total: 1000,
            })
        );
    }

    #[test]
    fn parses_line_without_totals() {
        assert_eq!(
            parse_pull_line(r#"{"status":"pulling manifest"}"#),
            PullLine::Progress(PullProgress {
                status: "pulling manifest".to_string(),
                percent: 0,
                completed: 0,
                total: 0,
            })
        );
    }

    #[test]
    fn zero_total_keeps_percent_zero() {
        assert_eq!(
            parse_pull_line(r#"{"status":"downloading","total":0,"completed":50}"#),
            PullLine::Progress(PullProgress {
                status: "downloading".to_string(),
                percent: 0,
                completed: 50,
                total: 0,
            })
        );
    }

    #[test]
    fn clamps_progress_to_hundred() {
        assert_eq!(percent_of(150, 100), 100);
        assert_eq!(percent_of(0, 100), 0);
        assert_eq!(percent_of(0, 0), 0);
        assert_eq!(percent_of(1, 3), 33);
    }

    #[test]
    fn skips_broken_lines() {
        assert_eq!(parse_pull_line(r#"{"status":"#), PullLine::Skipped);
        assert_eq!(parse_pull_line("not json at all"), PullLine::Skipped);
        assert_eq!(parse_pull_line(r#"{"total":10}"#), PullLine::Skipped);
    }

    #[test]
    fn detects_final_success() {
        assert_eq!(parse_pull_line(r#"{"status":"success"}"#), PullLine::Done);
        assert_eq!(
            parse_pull_line(r#"{"status":"SUCCESS","total":10,"completed":10}"#),
            PullLine::Done
        );
    }

    #[test]
    fn parses_successful_recognize_response() {
        let parsed = parse_recognize_response(200, r#"{"response":"{}"}"#)
            .expect("ответ должен разбираться");
        assert_eq!(parsed.response, "{}");
    }

    #[test]
    fn rejects_empty_model_response() {
        assert_eq!(
            parse_recognize_response(200, r#"{"response":""}"#)
                .unwrap_err()
                .code,
            "invalid_response"
        );
    }

    #[test]
    fn rejects_missing_response_field() {
        assert_eq!(
            parse_recognize_response(200, r#"{"other":"x"}"#)
                .unwrap_err()
                .code,
            "invalid_response"
        );
    }

    #[test]
    fn rejects_broken_recognize_json() {
        assert_eq!(
            parse_recognize_response(200, "not json").unwrap_err().code,
            "invalid_response"
        );
    }

    #[test]
    fn maps_recognize_http_error() {
        let forbidden =
            parse_recognize_response(403, r#"{"error":"origin not allowed"}"#).unwrap_err();
        assert_eq!(forbidden.status, Some(403));
        assert_eq!(forbidden.code, "http_403");
        assert!(forbidden.message.contains("origin not allowed"));

        let missing =
            parse_recognize_response(404, r#"{"error":"model 'qwen2.5vl:7b' not found"}"#)
                .unwrap_err();
        assert_eq!(missing.status, Some(404));
        assert_eq!(missing.code, "http_404");
        assert!(missing.message.contains("not found"));

        let broken = parse_recognize_response(500, "").unwrap_err();
        assert_eq!(broken.code, "http_500");
        assert_eq!(broken.message, "Ollama ответила кодом 500.");
    }

    #[test]
    fn sanitize_short_removes_windows_path() {
        let cleaned = sanitize_short(r"failed to open C:\Users\oleg\secret\blob: denied");
        assert!(!cleaned.contains("Users"));
        assert!(!cleaned.contains('\\'));
    }

    #[test]
    fn rejects_invalid_recognize_input() {
        assert_eq!(
            validate_recognize_input("", "prompt").unwrap_err().code,
            "invalid_input"
        );

        let oversized = "A".repeat(MAX_BASE64_BYTES + 1);
        assert_eq!(
            validate_recognize_input(&oversized, "prompt")
                .unwrap_err()
                .code,
            "invalid_input"
        );

        for base64 in ["AAAA BBBB", "AAAA\nBBBB", "AAAA\tBBBB"] {
            assert_eq!(
                validate_recognize_input(base64, "prompt").unwrap_err().code,
                "invalid_input"
            );
        }

        let long_prompt = "a".repeat(MAX_PROMPT_CHARS + 1);
        for prompt in ["", "   ", long_prompt.as_str(), "prompt\0x"] {
            assert_eq!(
                validate_recognize_input("QUJD", prompt).unwrap_err().code,
                "invalid_input"
            );
        }
    }

    #[test]
    fn accepts_valid_recognize_input() {
        assert!(validate_recognize_input("QUJDRA==", "  Extract data to JSON  ").is_ok());
    }

    #[test]
    fn reports_server_error_without_paths() {
        match parse_pull_line(r#"{"error":"pull model manifest: file does not exist"}"#) {
            PullLine::Failed(message) => {
                assert!(message.contains("file does not exist"));
                assert!(!message.contains('\\'));
            }
            other => panic!("ожидали Failed, получили {other:?}"),
        }

        match parse_pull_line(r#"{"error":"open C:\\Users\\secret\\blob: denied"}"#) {
            PullLine::Failed(message) => assert_eq!(message, ERR_PULL_GENERIC),
            other => panic!("ожидали Failed, получили {other:?}"),
        }
    }

    /// Живой прогон настоящей команды: нужна запущенная Ollama с qwen2.5vl:7b.
    ///
    /// `cargo test --manifest-path src-tauri/Cargo.toml -- --ignored recognize_image_live`
    ///
    /// Запрос уходит без Origin — ровно так, как его делает UI после отказа от
    /// plugin-http.
    #[test]
    #[ignore = "требует запущенную Ollama с моделью qwen2.5vl:7b"]
    fn recognize_image_live() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/receipt-test.png");
        let bytes = std::fs::read(path).expect("docs/receipt-test.png не найден");
        let base64 = base64_encode(&bytes);
        assert!(validate_recognize_input(&base64, "Extract data to JSON format").is_ok());

        let started = std::time::Instant::now();
        let result = tauri::async_runtime::block_on(recognize_image(
            base64,
            "Extract data to JSON format".to_string(),
        ));
        let elapsed = started.elapsed();

        let response = result.expect("recognize_image вернула ошибку");
        assert!(!response.response.trim().is_empty());
        println!(
            "recognition ok: {:?}, {} символов: {}",
            elapsed,
            response.response.len(),
            response.response.chars().take(160).collect::<String>()
        );
    }

    /// Стандартный Base64 с паддингом — в тесте, чтобы не тянуть зависимость.
    fn base64_encode(bytes: &[u8]) -> String {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = *chunk.get(1).unwrap_or(&0) as u32;
            let b2 = *chunk.get(2).unwrap_or(&0) as u32;
            let triple = (b0 << 16) | (b1 << 8) | b2;
            out.push(ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
            out.push(ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
            push_base64(&mut out, ALPHABET, triple, 6, chunk.len() > 1);
            push_base64(&mut out, ALPHABET, triple, 0, chunk.len() > 2);
        }
        out
    }

    fn push_base64(out: &mut String, alphabet: &[u8; 64], triple: u32, shift: u32, keep: bool) {
        if keep {
            out.push(alphabet[((triple >> shift) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
}
