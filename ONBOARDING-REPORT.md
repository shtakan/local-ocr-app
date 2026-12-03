# Onboarding-мастер: отчёт о реализации

Проект: `local-ocr-app` (Tauri 2 + Vite + Rust, локальный OCR через Ollama `qwen2.5vl:7b`).
Дата: 2026-12-03.

## 1. Итог

MVP мастера первого запуска реализован полностью, Definition of Done закрыт:

- три Rust-команды (`check_ollama_status`, `pull_model`, `open_ollama_download`) зарегистрированы в `lib.rs`;
- скачивание модели идёт из Rust, frontend в сеть не ходит — `http:default` scope не расширялся;
- opener добавлен с allowlist ровно на один URL;
- экран мастера с пятью состояниями, прогресс-баром, клавиатурной навигацией и aria-атрибутами;
- режим «Пропустить» с напоминанием при попытке распознавания;
- 16 новых Rust-тестов и 11 новых frontend-тестов (всего 36 тестов в `npm run check`);
- README дополнен разделом «Первый запуск».

Опциональное расширение `install_ollama()` **не реализовано** (обоснование — раздел 10).

## 2. Что изменено

| Файл                                  | Характер изменений                                                                                                         |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `src-tauri/src/ollama.rs`             | новый модуль: команды, парсеры, валидация, тесты                                                                           |
| `src-tauri/src/lib.rs`                | регистрация трёх команд и `tauri_plugin_opener`                                                                            |
| `src-tauri/Cargo.toml`                | `reqwest`, `tauri-plugin-opener`, `serde_json`, `tokio` (features)                                                         |
| `src-tauri/capabilities/default.json` | `opener:allow-open-url` с allowlist на `https://ollama.com/download`                                                       |
| `index.html`                          | секция мастера (`#onboarding`), кнопка «Мастер настройки», диалог-напоминание                                              |
| `src/onboarding-state.js`             | чистые функции: `mapStatusToScreen`, `installedModels`, `clampPercent`, `formatBytes`, `progressDetail`, `pullStatusLabel` |
| `src/onboarding.js`                   | контроллер экрана: проверка статуса, pull с прогрессом, фокус, напоминание                                                 |
| `src/main.js`                         | запуск мастера при старте + guard в `recognize()`                                                                          |
| `src/styles.css`                      | блок «Мастер первого запуска» и «Напоминание»                                                                              |
| `package.json`                        | `test` подключает новые тесты, добавлен `test:rust`, обновлён `check`                                                      |
| `test/onboarding.test.js`             | новый набор тестов                                                                                                         |
| `README.md`                           | раздел «Первый запуск», правки в «Возможности», «Тесты», «Структура проекта»                                               |

## 3. Как работает мастер

1. `main.js` при загрузке создаёт контроллер и вызывает `onboarding.start()`.
2. `start()` показывает экран «Проверка» и вызывает `invoke("check_ollama_status")`.
3. Rust за 2 секунды опрашивает `GET /api/tags`:
   - отказ соединения / таймаут → `NotRunning`;
   - 200 и есть `qwen2.5vl:7b` или `qwen2.5vl:latest` → `Ready`;
   - 200 и модели нет → `ModelMissing { installed_models }`;
   - прочие коды → `Error { code, message }`.
4. `mapStatusToScreen()` превращает статус в одно из пяти состояний экрана.
5. «Скачать Ollama» → `open_ollama_download()` → opener открывает `https://ollama.com/download` в браузере.
6. «Скачать qwen2.5vl:7b» → `pull_model` с `Channel<PullProgress>`; каждая NDJSON-строка даёт `{ status, percent, completed, total }`; UI обновляет `role="progressbar"` и `aria-live`-регион.
7. После `success` мастер перепроверяет статус и при `Ready` сам уходит на основной экран.
8. Если пользователь нажал «Пропустить», `isReady()` остаётся false, и `recognize()` вместо запроса показывает диалог «Ollama не готова» с кнопкой «Открыть мастер».

## 4. Безопасность

- **Сеть только из Rust.** `pull_model` и `check_ollama_status` живут в бэкенде, поэтому `http:default` scope остался прежним (`http://localhost:11434/**`), а фронтенду сетевые разрешения не понадобились.
- **Никакого shell.** Плагин `tauri-plugin-shell` не добавлен; URL открывается официальным `tauri-plugin-opener` с allowlist из одной записи `https://ollama.com/download`. URL захардкожен, пользовательский ввод в него не попадает.
- **Валидация до сети.** Имя модели проверяется регуляркой `^[a-z0-9][a-z0-9._-]*(/[a-z0-9._-]+)?(:[a-z0-9._-]+)?$` и длиной ≤ 128; иначе `Err("invalid model name")` — до открытия сокета.
- **Санитизация ошибок.** Сообщения обрезаются до 180 символов, отбрасываются строки, похожие на пути и стеки (`looks_like_internal`), тело ответа и NDJSON не логируются.
- **Без утечек.** `OllamaStatus` и `PullProgress` содержат только имена моделей, статусы и числа — ни путей, ни внутренних идентификаторов.
- **Без паник.** В прод-путях нет `unwrap`/`expect`; `clippy --all-targets -- -D warnings` проходит.
- **Таймауты.** 2 с на проверку статуса, 10 с на connect и 120 с на чтение при pull — зависший сервер не вешает UI.

## 5. Полные листинги

### 5.1 `src-tauri/src/ollama.rs`

```rust
//! Проверка окружения Ollama, потоковая загрузка модели и открытие страницы загрузки.
//!
//! Все сетевые запросы выполняются в Rust: scope `http:default` фронтенда
//! (только `http://localhost:11434/**`) остаётся прежним, а наружу отдаются
//! безопасные DTO без путей файловой системы и внутренних деталей.

use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

/// Базовый адрес локального API Ollama: пользователь его не настраивает.
const OLLAMA_BASE_URL: &str = "http://localhost:11434";
/// Единственный адрес, который приложение открывает в браузере.
const OLLAMA_DOWNLOAD_URL: &str = "https://ollama.com/download";

/// Проверка статуса обязана укладываться в две секунды.
const STATUS_TIMEOUT: Duration = Duration::from_secs(2);
/// Установка соединения для скачивания модели.
const PULL_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Столько Ollama может молчать между чанками, прежде чем считаем связь потерянной.
const PULL_READ_TIMEOUT: Duration = Duration::from_secs(120);

/// Ограничение длины имени модели из требований.
const MAX_MODEL_NAME_LEN: usize = 128;
/// Максимальная длина одной строки NDJSON: защита от бесконечного буфера.
const MAX_LINE_BYTES: usize = 64 * 1024;
/// Сколько символов текста ошибки можно показать пользователю.
const MAX_ERROR_CHARS: usize = 180;

const ERR_INVALID_MODEL: &str = "invalid model name";
const ERR_PULL_CONNECTION: &str =
    "Не удалось подключиться к Ollama. Проверьте, что она запущена, и повторите попытку.";
const ERR_PULL_STREAM: &str = "Соединение с Ollama прервалось во время скачивания модели.";
const ERR_PULL_SILENT: &str = "Ollama завершила скачивание без подтверждения успеха.";
const ERR_PULL_GENERIC: &str =
    "Ollama не смогла скачать модель. Проверьте соединение и повторите попытку.";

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
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "qwen2.5vl:7b" | "qwen2.5vl:latest" | "qwen2.5vl"
    )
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
fn sanitize_error_message(raw: &str) -> String {
    let first_line = raw.lines().next().unwrap_or_default().trim();
    let collapsed = first_line.split_whitespace().collect::<Vec<_>>().join(" ");
    let cleaned: String = collapsed.chars().filter(|ch| !ch.is_control()).collect();

    if cleaned.is_empty() || looks_like_internal(&cleaned) {
        return ERR_PULL_GENERIC.to_string();
    }

    let truncated: String = cleaned.chars().take(MAX_ERROR_CHARS).collect();
    format!("Ollama: {truncated}")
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
        return error_status(
            &format!("http_{}", http_status.as_u16()),
            &format!("Ollama ответила кодом {}.", http_status.as_u16()),
        );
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
#[tauri::command]
pub async fn pull_model(model: String, on_progress: Channel<PullProgress>) -> Result<(), String> {
    validate_model_name(&model)?;
    pull_model_stream(&model, &on_progress).await
}

async fn pull_model_stream(model: &str, on_progress: &Channel<PullProgress>) -> Result<(), String> {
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
        let long_name = "a".repeat(MAX_MODEL_NAME_LEN + 1);
        assert_eq!(
            validate_model_name(&long_name),
            Err(ERR_INVALID_MODEL.to_string())
        );
        let exact = "a".repeat(MAX_MODEL_NAME_LEN);
        assert!(validate_model_name(&exact).is_ok());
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
}
```

### 5.2 `src-tauri/src/lib.rs`

```rust
mod ollama;

use ollama::{check_ollama_status, open_ollama_download, pull_model};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        // Официальный плагин: открытие только https://ollama.com/download.
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            check_ollama_status,
            pull_model,
            open_ollama_download
        ])
        .run(tauri::generate_context!());

    if let Err(error) = result {
        eprintln!("Local OCR failed to start: {error}");
        std::process::exit(1);
    }
}
```

### 5.3 `src-tauri/Cargo.toml`

```toml
[package]
name = "local-ocr-app"
version = "0.1.0"
description = "Local OCR desktop app powered by Ollama"
authors = ["Local OCR"]
edition = "2021"

[lib]
name = "local_ocr_app_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = [] }
tauri-plugin-http = "2"
tauri-plugin-opener = "2"
# Клиент нужен для проверки /api/tags и потокового pull из Rust.
# rustls не требует системного OpenSSL на всех платформах.
reqwest = { version = "0.12", default-features = false, features = ["json", "stream", "rustls-tls"] }
# Разбор потока NDJSON построчно.
futures-util = "0.3"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
```

### 5.4 `src-tauri/capabilities/default.json`

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Права приложения Local OCR: окно, HTTP-запросы к локальной Ollama и открытие страницы загрузки Ollama.",
  "windows": ["main"],
  "permissions": [
    "core:default",
    {
      "identifier": "http:default",
      "allow": [{ "url": "http://localhost:11434/**" }, { "url": "http://127.0.0.1:11434/**" }]
    },
    {
      "identifier": "opener:allow-open-url",
      "allow": [{ "url": "https://ollama.com/download" }]
    }
  ]
}
```

### 5.5 `index.html`

```html
<!doctype html>
<html lang="ru">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <title>Local OCR — Qwen2.5-VL</title>
    <link rel="stylesheet" href="/src/styles.css" />
  </head>
  <body>
    <div class="app">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M4 8V6a2 2 0 0 1 2-2h2" />
              <path d="M16 4h2a2 2 0 0 1 2 2v2" />
              <path d="M20 16v2a2 2 0 0 1-2 2h-2" />
              <path d="M8 20H6a2 2 0 0 1-2-2v-2" />
              <path d="M8 12h8" />
            </svg>
          </div>
          <div class="brand-text">
            <h1>Local OCR</h1>
            <p>Qwen2.5-VL · Ollama · всё локально</p>
          </div>
        </div>
        <div class="topbar-actions">
          <button id="open-onboarding" class="ghost" type="button" hidden>Мастер настройки</button>
          <div class="endpoint" title="Адрес локального API Ollama">
            <span class="endpoint-dot" aria-hidden="true"></span>
            localhost:11434
          </div>
        </div>
      </header>

      <section id="onboarding" class="onboarding" aria-labelledby="onboarding-title" hidden>
        <div class="onboarding-card">
          <header class="onboarding-head">
            <p class="onboarding-eyebrow">Первый запуск</p>
            <h2 id="onboarding-title">Подготовим распознавание</h2>
            <p class="onboarding-subtitle">
              Проверим Ollama и скачаем модель qwen2.5vl:7b. Всё остаётся на этом компьютере: ни
              изображения, ни запросы не уходят в сеть.
            </p>
            <ol class="onboarding-steps" aria-label="Этапы настройки">
              <li class="onboarding-step" data-step="ollama" aria-current="false">
                <span class="step-index" aria-hidden="true">1</span>
                <span class="step-text">Ollama</span>
              </li>
              <li class="onboarding-step" data-step="model" aria-current="false">
                <span class="step-index" aria-hidden="true">2</span>
                <span class="step-text">Модель</span>
              </li>
              <li class="onboarding-step" data-step="ready" aria-current="false">
                <span class="step-index" aria-hidden="true">3</span>
                <span class="step-text">Готово</span>
              </li>
            </ol>
          </header>

          <div
            class="onboarding-panel onboarding-checking"
            data-screen="checking"
            tabindex="-1"
            aria-labelledby="onboarding-checking-title"
          >
            <div class="spinner" aria-hidden="true"></div>
            <h3 id="onboarding-checking-title">Проверяем Ollama…</h3>
            <p class="onboarding-lead">
              Смотрим, запущен ли локальный сервер и есть ли в нём модель qwen2.5vl:7b.
            </p>
          </div>

          <div
            class="onboarding-panel"
            data-screen="need-ollama"
            tabindex="-1"
            aria-labelledby="onboarding-ollama-title"
            hidden
          >
            <h3 id="onboarding-ollama-title">Ollama не запущена</h3>
            <p class="onboarding-lead">
              Приложение не нашло локальный сервер на localhost:11434. Установите Ollama и запустите
              её — после этого мастер продолжит.
            </p>
            <ol class="onboarding-list">
              <li>Нажмите «Скачать Ollama» — откроется официальный сайт ollama.com.</li>
              <li>Установите приложение и запустите его. В трее появится значок Ollama.</li>
              <li>Вернитесь сюда и нажмите «Проверить снова».</li>
            </ol>
            <p id="ollama-hint" class="onboarding-warn" role="alert" tabindex="-1" hidden></p>
            <div class="onboarding-actions">
              <button id="download-ollama" class="primary" type="button">Скачать Ollama</button>
              <button id="recheck" class="ghost" type="button">Проверить снова</button>
            </div>
          </div>

          <div
            class="onboarding-panel"
            data-screen="need-model"
            tabindex="-1"
            aria-labelledby="onboarding-model-title"
            hidden
          >
            <h3 id="onboarding-model-title">Нужна модель qwen2.5vl:7b</h3>
            <p class="onboarding-lead">
              Ollama работает. Осталось скачать модель — примерно 6 ГБ. Прогресс появится ниже.
            </p>
            <div id="installed-wrap" class="installed" hidden>
              <p class="onboarding-label">Уже установлены</p>
              <ul id="installed-models" class="model-list"></ul>
            </div>
            <div id="pull-progress" class="pull-progress" hidden>
              <div class="progress-head">
                <span id="pull-status" class="progress-label">Ожидание…</span>
                <span id="pull-percent" class="progress-percent">0%</span>
              </div>
              <div
                id="pull-bar"
                class="progress-track"
                role="progressbar"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow="0"
                aria-labelledby="pull-status"
              >
                <div id="pull-fill" class="progress-fill"></div>
              </div>
              <p id="pull-detail" class="onboarding-hint"></p>
              <p id="pull-announcer" class="sr-only" role="status" aria-live="polite"></p>
            </div>
            <p id="pull-error" class="onboarding-error" role="alert" tabindex="-1" hidden></p>
            <div class="onboarding-actions">
              <button id="pull-model" class="primary" type="button">Скачать qwen2.5vl:7b</button>
              <button id="recheck-model" class="ghost" type="button">Проверить снова</button>
            </div>
          </div>

          <div
            class="onboarding-panel onboarding-ready"
            data-screen="ready"
            tabindex="-1"
            aria-labelledby="onboarding-ready-title"
            hidden
          >
            <div class="ready-mark" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.4"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="m5 12.5 4.5 4.5L19 7" />
              </svg>
            </div>
            <h3 id="onboarding-ready-title">Всё готово</h3>
            <p class="onboarding-lead">
              Ollama работает, модель qwen2.5vl:7b на месте. Открываем основной экран…
            </p>
            <div class="onboarding-actions">
              <button id="onboarding-continue" class="primary" type="button">
                Перейти к распознаванию
              </button>
            </div>
          </div>

          <div
            class="onboarding-panel"
            data-screen="error"
            tabindex="-1"
            aria-labelledby="onboarding-error-title"
            hidden
          >
            <h3 id="onboarding-error-title">Не удалось проверить Ollama</h3>
            <p id="error-message" class="onboarding-lead"></p>
            <p id="error-code" class="onboarding-code" hidden></p>
            <div class="onboarding-actions">
              <button id="error-retry" class="primary" type="button">Повторить</button>
            </div>
          </div>

          <footer class="onboarding-foot">
            <button id="skip" class="ghost" type="button">Пропустить</button>
            <p class="onboarding-hint">
              Настроить можно позже: при попытке распознавания приложение напомнит про Ollama.
            </p>
          </footer>
        </div>
      </section>

      <main id="main" class="layout" hidden>
        <section class="card upload-card" aria-labelledby="upload-title">
          <div class="card-head">
            <h2 id="upload-title">Изображение</h2>
            <button id="reset" class="ghost" type="button" hidden>Убрать</button>
          </div>

          <div
            id="dropzone"
            class="dropzone"
            role="button"
            tabindex="0"
            aria-label="Загрузить изображение: перетащите файл или нажмите, чтобы выбрать"
          >
            <input id="file-input" type="file" accept="image/png,image/jpeg" hidden />

            <div id="dropzone-empty" class="dropzone-empty">
              <div class="dropzone-icon" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <circle cx="9" cy="9.5" r="1.6" />
                  <path
                    d="m5.5 17 4.2-4.2a2 2 0 0 1 2.8 0l2.1 2.1 1.4-1.4a2 2 0 0 1 2.8 0l1.7 1.7"
                  />
                </svg>
              </div>
              <p class="dropzone-title">Перетащите изображение</p>
              <p class="dropzone-hint">или нажмите, чтобы выбрать файл</p>
              <p class="dropzone-meta">PNG, JPG · до 15 МБ</p>
            </div>

            <div id="preview" class="preview" hidden>
              <img id="preview-img" alt="Предпросмотр загруженного изображения" />
              <div class="preview-meta">
                <span id="file-name" class="file-name"></span>
                <span id="file-info" class="file-info"></span>
              </div>
            </div>
          </div>
        </section>

        <section class="card prompt-card" aria-labelledby="prompt-title">
          <div class="card-head">
            <h2 id="prompt-title">Промпт</h2>
            <span class="badge" title="Запрос выполняется без случайности">temperature 0</span>
          </div>

          <label class="sr-only" for="prompt">Промпт для модели</label>
          <textarea id="prompt" rows="5" spellcheck="false">Extract data to JSON format</textarea>
          <p class="field-hint">
            Опишите, какие данные извлечь. Запуск — <kbd>Ctrl</kbd> + <kbd>Enter</kbd>.
          </p>

          <div class="actions">
            <button id="recognize" class="primary" type="button" disabled>
              <span id="recognize-label">Распознать</span>
            </button>
            <button id="cancel" class="ghost danger" type="button" hidden>Отмена</button>
            <span id="status" class="status" role="status" aria-live="polite">Готово к работе</span>
          </div>
        </section>

        <section class="card result-card" aria-labelledby="result-title">
          <div class="card-head">
            <h2 id="result-title">Результат</h2>
            <div class="result-actions">
              <span id="result-badge" class="badge" hidden>JSON</span>
              <button id="copy" class="ghost" type="button" disabled>Копировать</button>
            </div>
          </div>

          <div id="alert" class="alert" role="alert" hidden>
            <svg
              class="alert-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3 2.7 19a1.8 1.8 0 0 0 1.6 2.7h15.4A1.8 1.8 0 0 0 21.3 19L12 3Z" />
              <path d="M12 9v4" />
              <path d="M12 17h.01" />
            </svg>
            <div class="alert-body">
              <strong id="alert-title"></strong>
              <p id="alert-detail"></p>
              <code id="alert-tech" class="alert-tech" hidden></code>
            </div>
          </div>

          <pre id="output" class="output" tabindex="0"></pre>
        </section>
      </main>

      <footer id="app-footer" class="footer" hidden>
        Запрос идёт через Rust-бэкенд Tauri напрямую в Ollama. Изображения не покидают компьютер.
      </footer>

      <div id="recognition-guard" class="guard" hidden>
        <div class="guard-backdrop" aria-hidden="true"></div>
        <div
          class="guard-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="guard-title"
          aria-describedby="guard-text"
        >
          <h2 id="guard-title">Ollama не готова</h2>
          <p id="guard-text">
            Без запущенной Ollama и модели qwen2.5vl:7b распознавание не запустится. Откройте мастер
            — он проверит окружение и поможет всё настроить.
          </p>
          <div class="guard-actions">
            <button id="guard-open-wizard" class="primary" type="button">Открыть мастер</button>
            <button id="guard-close" class="ghost" type="button">Закрыть</button>
          </div>
        </div>
      </div>
    </div>

    <script type="module" src="/src/main.js"></script>
  </body>
</html>
```

### 5.6 `src/onboarding-state.js`

```js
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
```

### 5.7 `src/onboarding.js`

```js
import { Channel, invoke } from "@tauri-apps/api/core";

import {
  TARGET_MODEL,
  clampPercent,
  installedModels,
  mapStatusToScreen,
  progressDetail,
  pullStatusLabel,
} from "./onboarding-state.js";

const READY_DELAY_MS = 1200;
const MAX_ERROR_CHARS = 180;

function noop() {}

function errorText(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message || String(error);
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function shortError(error, fallback) {
  const text = errorText(error).replace(/\s+/g, " ").trim();
  if (!text) return fallback;
  return text.length > MAX_ERROR_CHARS ? text.slice(0, MAX_ERROR_CHARS) + "…" : text;
}

function isInvalidModelName(message) {
  return /invalid model name/i.test(message);
}

/**
 * Создаёт контроллер мастера первого запуска.
 *
 * @param {{ onEnterMain?: () => void, onLeaveMain?: () => void }} [options]
 */
export function createOnboarding(options) {
  const settings = options || {};
  const onEnterMain = typeof settings.onEnterMain === "function" ? settings.onEnterMain : noop;
  const onLeaveMain = typeof settings.onLeaveMain === "function" ? settings.onLeaveMain : noop;

  const root = document.getElementById("onboarding");
  const main = document.getElementById("main");
  const footer = document.getElementById("app-footer");
  const openButton = document.getElementById("open-onboarding");
  const guardRoot = document.getElementById("recognition-guard");

  if (!root) {
    return {
      start: noop,
      open: noop,
      isReady: function () {
        return true;
      },
      showReminder: noop,
      screen: function () {
        return "ready";
      },
    };
  }

  const el = {
    panels: Array.from(root.querySelectorAll(".onboarding-panel")),
    steps: Array.from(root.querySelectorAll(".onboarding-step")),
    skip: root.querySelector("#skip"),
    download: root.querySelector("#download-ollama"),
    recheck: root.querySelector("#recheck"),
    pull: root.querySelector("#pull-model"),
    recheckModel: root.querySelector("#recheck-model"),
    installed: root.querySelector("#installed-models"),
    installedWrap: root.querySelector("#installed-wrap"),
    progress: root.querySelector("#pull-progress"),
    track: root.querySelector("#pull-bar"),
    fill: root.querySelector("#pull-fill"),
    percent: root.querySelector("#pull-percent"),
    progressStatus: root.querySelector("#pull-status"),
    progressDetail: root.querySelector("#pull-detail"),
    announcer: root.querySelector("#pull-announcer"),
    pullError: root.querySelector("#pull-error"),
    ollamaHint: root.querySelector("#ollama-hint"),
    errorTitle: root.querySelector("#onboarding-error-title"),
    errorMessage: root.querySelector("#error-message"),
    errorCode: root.querySelector("#error-code"),
    retry: root.querySelector("#error-retry"),
    continueButton: root.querySelector("#onboarding-continue"),
  };

  const guard = {
    open: guardRoot ? guardRoot.querySelector("#guard-open-wizard") : null,
    close: guardRoot ? guardRoot.querySelector("#guard-close") : null,
    backdrop: guardRoot ? guardRoot.querySelector(".guard-backdrop") : null,
  };

  const state = {
    screen: "checking",
    ready: false,
    busy: false,
    readyTimer: 0,
    announcedBucket: 0,
    lastFocus: null,
    guardOpen: false,
  };

  /* ----------------------------- экраны ----------------------------- */

  function panelFor(screen) {
    return el.panels.find(function (panel) {
      return panel.dataset.screen === screen;
    });
  }

  function updateSteps(screen) {
    const currentIndex = { "need-ollama": 0, "need-model": 1, ready: 2 }[screen];
    const stepIndex = { ollama: 0, model: 1, ready: 2 };

    el.steps.forEach(function (step) {
      const index = stepIndex[step.dataset.step];
      const done = currentIndex !== undefined && index < currentIndex;
      const current = currentIndex !== undefined && index === currentIndex;
      step.classList.toggle("is-done", done);
      step.classList.toggle("is-current", current);
      step.setAttribute("aria-current", current ? "step" : "false");
    });
  }

  function showScreen(screen) {
    state.screen = screen;
    root.dataset.screen = screen;

    el.panels.forEach(function (panel) {
      panel.hidden = panel.dataset.screen !== screen;
    });

    updateSteps(screen);

    const panel = panelFor(screen);
    if (panel) panel.focus();
  }

  function setMainVisible(visible) {
    if (main) main.hidden = !visible;
    if (footer) footer.hidden = !visible;
  }

  function enterMain() {
    window.clearTimeout(state.readyTimer);
    state.readyTimer = 0;
    root.hidden = true;
    setMainVisible(true);
    if (openButton) openButton.hidden = false;
    onEnterMain();
  }

  function openWizard() {
    hideReminder(false);
    state.ready = false;
    root.hidden = false;
    setMainVisible(false);
    if (openButton) openButton.hidden = true;
    onLeaveMain();
    check();
  }

  function skipWizard() {
    if (state.busy) return;
    state.ready = false;
    enterMain();
  }

  /* --------------------------- напоминание --------------------------- */

  function showReminder() {
    if (!guardRoot) return;
    state.lastFocus = document.activeElement;
    guardRoot.hidden = false;
    state.guardOpen = true;
    if (guard.open) guard.open.focus();
  }

  function hideReminder(restoreFocus) {
    if (!guardRoot || !state.guardOpen) return;
    guardRoot.hidden = true;
    state.guardOpen = false;
    if (restoreFocus && state.lastFocus && typeof state.lastFocus.focus === "function") {
      state.lastFocus.focus();
    }
    state.lastFocus = null;
  }

  /* ----------------------------- статус ----------------------------- */

  function renderModels(models) {
    if (!el.installed || !el.installedWrap) return;
    el.installed.textContent = "";
    el.installedWrap.hidden = false;

    if (models.length === 0) {
      const empty = document.createElement("li");
      empty.className = "model-empty";
      empty.textContent = "Моделей пока нет — это нормально для свежей установки.";
      el.installed.append(empty);
      return;
    }

    models.forEach(function (name) {
      const item = document.createElement("li");
      item.textContent = name;
      if (name.trim().toLowerCase() === TARGET_MODEL) item.classList.add("is-target");
      el.installed.append(item);
    });
  }

  function showError(status) {
    const code = status && typeof status.code === "string" ? status.code : "";
    const message = status && typeof status.message === "string" ? status.message : "";
    if (el.errorTitle) el.errorTitle.textContent = "Не удалось проверить Ollama";
    if (el.errorMessage) {
      el.errorMessage.textContent =
        message || "Ollama ответила неожиданным образом. Попробуйте ещё раз.";
    }
    if (el.errorCode) {
      el.errorCode.textContent = code;
      el.errorCode.hidden = !code;
    }
    showScreen("error");
  }

  function applyStatus(status) {
    const screen = mapStatusToScreen(status);

    if (screen === "ready") {
      state.ready = true;
      showScreen("ready");
      window.clearTimeout(state.readyTimer);
      state.readyTimer = window.setTimeout(enterMain, READY_DELAY_MS);
      return;
    }

    state.ready = false;
    window.clearTimeout(state.readyTimer);
    state.readyTimer = 0;

    if (screen === "need-model") {
      renderModels(installedModels(status));
      resetProgress();
      showScreen("need-model");
      return;
    }

    if (screen === "need-ollama") {
      showScreen("need-ollama");
      return;
    }

    if (screen === "checking") {
      showScreen("checking");
      return;
    }

    showError(status);
  }

  async function check() {
    showScreen("checking");
    if (el.ollamaHint) el.ollamaHint.hidden = true;
    if (el.pullError) el.pullError.hidden = true;

    try {
      const status = await invoke("check_ollama_status");
      applyStatus(status);
    } catch (error) {
      showError({
        code: "ipc_error",
        message: shortError(error, "Не удалось обратиться к ядру приложения."),
      });
    }
  }

  /* ----------------------------- прогресс ----------------------------- */

  function resetProgress() {
    state.announcedBucket = 0;
    if (el.announcer) el.announcer.textContent = "";
    if (el.fill) el.fill.style.width = "0%";
    if (el.percent) el.percent.textContent = "0%";
    if (el.progressStatus) el.progressStatus.textContent = "Ожидание…";
    if (el.progressDetail) el.progressDetail.textContent = "";
    if (el.track) {
      el.track.setAttribute("aria-valuenow", "0");
      el.track.setAttribute("aria-valuetext", "0 процентов");
    }
  }

  function updateProgress(progress) {
    const percent = clampPercent(progress && progress.percent);
    const label = pullStatusLabel(progress && progress.status);

    if (el.fill) el.fill.style.width = percent + "%";
    if (el.percent) el.percent.textContent = percent + "%";
    if (el.progressStatus) el.progressStatus.textContent = label;
    if (el.progressDetail) el.progressDetail.textContent = progressDetail(progress);
    if (el.track) {
      el.track.setAttribute("aria-valuenow", String(percent));
      el.track.setAttribute("aria-valuetext", label + ", " + percent + " процентов");
    }

    const bucket = Math.floor(percent / 10);
    if (el.announcer && bucket !== state.announcedBucket) {
      state.announcedBucket = bucket;
      el.announcer.textContent = "Скачано " + percent + " процентов";
    }
  }

  function setBusy(busy) {
    state.busy = busy;
    [el.pull, el.recheckModel, el.recheck, el.download, el.skip].forEach(function (button) {
      if (button) button.disabled = busy;
    });
    if (el.pull) el.pull.classList.toggle("is-loading", busy);
  }

  function showPullError(message) {
    if (!el.pullError) return;
    el.pullError.hidden = false;
    el.pullError.textContent = isInvalidModelName(message)
      ? "Недопустимое имя модели. Ожидается " + TARGET_MODEL + "."
      : shortError(message, "Не удалось скачать модель. Проверьте соединение и повторите попытку.");
    el.pullError.focus();
  }

  async function startPull() {
    if (state.busy) return;

    if (el.pullError) el.pullError.hidden = true;
    if (el.progress) el.progress.hidden = false;
    resetProgress();
    updateProgress({ status: "pulling manifest", percent: 0, completed: 0, total: 0 });
    setBusy(true);

    const channel = new Channel();
    channel.onmessage = function (message) {
      updateProgress(message);
    };

    try {
      await invoke("pull_model", { model: TARGET_MODEL, onProgress: channel });
      await check();
    } catch (error) {
      showPullError(errorText(error));
      if (el.progressStatus) el.progressStatus.textContent = "Скачивание прервано";
      if (el.track) el.track.setAttribute("aria-valuetext", "Скачивание прервано");
    } finally {
      setBusy(false);
    }
  }

  async function openDownload() {
    if (el.ollamaHint) el.ollamaHint.hidden = true;
    try {
      await invoke("open_ollama_download");
    } catch (error) {
      if (el.ollamaHint) {
        el.ollamaHint.hidden = false;
        el.ollamaHint.textContent =
          shortError(error, "Не удалось открыть браузер.") +
          " Скачайте Ollama вручную: https://ollama.com/download";
      }
    }
  }

  /* ---------------------------- обработчики ---------------------------- */

  el.skip.addEventListener("click", skipWizard);
  el.download.addEventListener("click", openDownload);
  el.recheck.addEventListener("click", check);
  el.recheckModel.addEventListener("click", check);
  el.pull.addEventListener("click", startPull);
  el.retry.addEventListener("click", check);
  el.continueButton.addEventListener("click", enterMain);
  if (openButton) openButton.addEventListener("click", openWizard);

  if (guardRoot) {
    if (guard.open) {
      guard.open.addEventListener("click", function () {
        hideReminder(false);
        openWizard();
      });
    }
    if (guard.close) {
      guard.close.addEventListener("click", function () {
        hideReminder(true);
      });
    }
    if (guard.backdrop) {
      guard.backdrop.addEventListener("click", function () {
        hideReminder(true);
      });
    }
    guardRoot.addEventListener("keydown", function (event) {
      if (!state.guardOpen) return;

      if (event.key === "Escape") {
        event.preventDefault();
        hideReminder(true);
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = [guard.open, guard.close].filter(Boolean);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  /* ------------------------------ запуск ------------------------------ */

  function start() {
    root.hidden = false;
    setMainVisible(false);
    if (openButton) openButton.hidden = true;
    resetProgress();
    check();
  }

  return {
    start: start,
    open: openWizard,
    isReady: function () {
      return state.ready;
    },
    showReminder: showReminder,
    screen: function () {
      return state.screen;
    },
  };
}
```

### 5.8 `src/main.js` — точки интеграции

```js
import { fetch } from "@tauri-apps/plugin-http";
import { extractJsonPayload } from "./json-utils.js";
import { createOnboarding } from "./onboarding.js";

const OLLAMA_URL = "http://localhost:11434/api/generate";
const MODEL = "qwen2.5vl:7b";

  if (state.busy || !state.file) return;

  // Мастер пропущен или Ollama перестала отвечать — показываем напоминание,
  // но запрос всё равно не отправляем: без модели он вернёт ошибку.
  if (!onboarding.isReady()) {
    onboarding.showReminder();
    return;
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
```

### 5.9 `package.json`

```json
{
  "name": "local-ocr-app",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "description": "Local OCR desktop app: image to JSON via Ollama + Qwen2.5-VL",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "lint": "eslint .",
    "fmt": "cargo fmt --manifest-path src-tauri/Cargo.toml -- --check",
    "clippy": "cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings",
    "check": "npm run fmt && npm run clippy && npm run test:rust && npm run format:check && npm run lint && npm test",
    "test": "node --test test/json-utils.test.js test/onboarding.test.js",
    "test:rust": "cargo test --manifest-path src-tauri/Cargo.toml",
    "smoke": "node test/ollama-smoke.mjs",
    "tauri": "tauri"
  },
  "dependencies": {
    "@tauri-apps/api": "^2.0.0",
    "@tauri-apps/plugin-http": "^2.0.0"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@tauri-apps/cli": "^2.0.0",
    "eslint": "^10.16.0",
    "globals": "^17.15.0",
    "prettier": "^3.10.1",
    "vite": "^8.4.1"
  }
}
```

### 5.10 `src/styles.css` — блок мастера и напоминания

```css
/* ----------------------- Мастер первого запуска ----------------------- */

.onboarding {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 0;
}

.onboarding-card {
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  max-width: 860px;
  max-height: 100%;
  overflow: auto;
  margin: 0 auto;
  padding: 24px 26px;
  border: 1px solid var(--border);
  border-radius: 18px;
  background:
    radial-gradient(620px 280px at 12% -18%, rgba(124, 156, 255, 0.12), transparent 68%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.03), transparent 42%), var(--panel);
  box-shadow: 0 22px 60px rgba(0, 0, 0, 0.32);
}

.onboarding-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.onboarding-eyebrow {
  margin: 0;
  color: var(--accent);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.16em;
  text-transform: uppercase;
}

.onboarding-head h2 {
  margin: 0;
  font-size: 22px;
  font-weight: 680;
  letter-spacing: -0.02em;
}

.onboarding-subtitle {
  max-width: 62ch;
  margin: 0;
  color: var(--muted);
  font-size: 12.5px;
}

.onboarding-steps {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}

.onboarding-step {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px 5px 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.015);
  color: var(--muted);
  font-size: 12px;
  transition:
    color 160ms ease,
    border-color 160ms ease,
    background-color 160ms ease;
}

.onboarding-step .step-index {
  display: grid;
  place-items: center;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: var(--panel-2);
  color: inherit;
  font-family: var(--mono);
  font-size: 10.5px;
}

.onboarding-step.is-current {
  border-color: rgba(124, 156, 255, 0.5);
  background: rgba(124, 156, 255, 0.09);
  color: var(--text);
}

.onboarding-step.is-done {
  border-color: rgba(74, 222, 128, 0.32);
  color: var(--success);
}

.onboarding-step.is-done .step-index {
  background: rgba(74, 222, 128, 0.16);
}

.onboarding-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 250px;
  padding-top: 2px;
}

/* Панели получают фокус программно (tabindex="-1"), поэтому рамка фокуса
   вокруг всей панели не нужна: она только отвлекает. Видимый фокус остаётся
   на кнопках и ссылках. */
.onboarding-panel:focus-visible {
  outline: none;
}

.onboarding-panel h3 {
  margin: 0;
  font-size: 17px;
  font-weight: 640;
  letter-spacing: -0.01em;
}

.onboarding-lead {
  max-width: 64ch;
  margin: 0;
  color: #c3cada;
  font-size: 13px;
  line-height: 1.6;
}

.onboarding-list {
  display: grid;
  gap: 6px;
  max-width: 66ch;
  margin: 0;
  padding-left: 20px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.6;
}

.onboarding-label {
  margin: 0 0 6px;
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.13em;
  text-transform: uppercase;
}

.onboarding-hint {
  margin: 0;
  color: #6e7789;
  font-size: 11.5px;
}

.onboarding-warn {
  margin: 0;
  color: var(--warn);
  font-size: 12px;
}

.onboarding-error {
  margin: 0;
  padding: 9px 12px;
  border: 1px solid rgba(255, 107, 107, 0.32);
  border-radius: 10px;
  background: var(--danger-bg);
  color: #ff9d9d;
  font-size: 12.5px;
}

.onboarding-code {
  margin: 0;
  color: #b98585;
  font-family: var(--mono);
  font-size: 10.5px;
}

.onboarding-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: auto;
  padding-top: 4px;
}

.onboarding-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.onboarding-checking {
  align-items: center;
  justify-content: center;
  text-align: center;
}

.onboarding-checking .onboarding-lead {
  max-width: 46ch;
}

.spinner {
  width: 34px;
  height: 34px;
  margin-bottom: 4px;
  border: 3px solid rgba(124, 156, 255, 0.2);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.85s linear infinite;
}

.installed {
  display: flex;
  flex-direction: column;
}

.model-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.model-list li {
  padding: 3px 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--panel-2);
  color: #c3cada;
  font-family: var(--mono);
  font-size: 11px;
}

.model-list li.is-target {
  border-color: rgba(74, 222, 128, 0.38);
  color: var(--success);
}

.model-list li.model-empty {
  border-style: dashed;
  color: var(--muted);
  font-family: var(--font);
  font-size: 11.5px;
}

.pull-progress {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.015);
}

.progress-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
}

.progress-label {
  color: var(--text);
}

.progress-percent {
  color: var(--accent);
  font-family: var(--mono);
  font-size: 11.5px;
}

.progress-track {
  height: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--panel-2);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.03);
}

.progress-fill {
  width: 0;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #7c9cff, #67e8f9);
  transition: width 200ms ease;
}

.onboarding-ready {
  align-items: center;
  justify-content: center;
  text-align: center;
}

.onboarding-ready .onboarding-actions {
  justify-content: center;
}

.ready-mark {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border: 1px solid rgba(74, 222, 128, 0.35);
  border-radius: 50%;
  background: rgba(74, 222, 128, 0.12);
  color: var(--success);
}

.ready-mark svg {
  width: 28px;
  height: 28px;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* --------------------------- Напоминание --------------------------- */

.guard {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: grid;
  place-items: center;
  padding: 24px;
}

.guard-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(5, 7, 12, 0.74);
}

.guard-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(460px, 100%);
  padding: 22px 24px;
  border: 1px solid var(--border-strong);
  border-radius: 16px;
  background: var(--panel);
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
}

.guard-dialog h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}

.guard-dialog p {
  margin: 0;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.6;
}

.guard-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 8px;
}

@media (max-width: 640px) {
  .onboarding-card {
    padding: 18px;
  }

  .onboarding-foot {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .onboarding-actions .primary,
  .onboarding-actions .ghost,
  .guard-actions .primary,
  .guard-actions .ghost {
    justify-content: center;
    width: 100%;
  }
}
```

### 5.11 `README.md` — раздел «Первый запуск»

```markdown
## Первый запуск

Модель <code>qwen2.5vl:7b</code> весит около 6 ГБ и **не входит в установщик**, а сам
Ollama в MVP не бандлится. Поэтому при старте приложение сначала открывает **мастер
настройки**: он проверяет окружение и помогает довести систему до состояния «готово к
распознаванию». Проверка занимает до 2 секунд и не требует сети — запрос идёт только на
локальный <code>http://localhost:11434/api/tags</code>.

Мастер состоит из трёх шагов: **Ollama → Модель → Готово**. Слева сверху видно, на каком
шаге вы находитесь.

| Экран            | Когда показывается                                       | Что можно сделать                                                                     |
| ---------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Проверка**     | сразу после запуска                                      | ничего, идёт запрос к Ollama (спиннер)                                                |
| **Нужна Ollama** | сервер не запущен, порт занят или ответа нет             | «Скачать Ollama» (открывает ollama.com/download в браузере), «Проверить снова»        |
| **Нужна модель** | Ollama работает, но модели <code>qwen2.5vl:7b</code> нет | список установленных моделей, «Скачать qwen2.5vl:7b», прогресс-бар, «Проверить снова» |
| **Готово**       | модель найдена                                           | приложение через секунду само открывает основной экран                                |
| **Ошибка**       | Ollama ответила неожиданным кодом                        | текст ошибки и кнопка «Повторить»                                                     |

### Сценарии

**Всё уже установлено.** Мастер на мгновение показывает проверку, находит модель и
переходит к распознаванию — нажимать ничего не нужно.

**Ollama не установлена.** Мастер показывает экран «Ollama не запущена» с тремя шагами.
Кнопка «Скачать Ollama» открывает официальный сайт в системном браузере (адрес
захардкожен, плагин shell не используется). После установки и запуска Ollama нажмите
«Проверить снова» — мастер перейдёт к шагу с моделью.

**Ollama есть, модели нет.** Мастер показывает список уже установленных моделей и кнопку
«Скачать qwen2.5vl:7b». Скачивание идёт внутри Rust-команды <code>pull_model</code>:
приложение показывает статус («pulling manifest», «downloading…» и т. п.), проценты и
объём. Прогресс объявляется скринридерам через <code>aria-live</code>, у полосы есть
<code>role="progressbar"</code> и <code>aria-valuenow</code>. Когда Ollama сообщает
<code>success</code>, мастер перепроверяет окружение и открывает основной экран.

**Пропустить настройку.** На экранах «Нужна Ollama» и «Нужна модель» есть кнопка
**«Пропустить»**: приложение сразу открывает основной экран. Но при попытке нажать
«Распознать» появится диалог **«Ollama не готова»** с кнопками «Открыть мастер» и
«Закрыть» — запрос не отправляется, чтобы не показывать техническую ошибку вместо
понятного объяснения. Диалог закрывается по <code>Esc</code>, фокус заперт внутри него.

**Ollama ответила ошибкой.** Если сервер вернул не 200 (например, 500), мастер показывает
код и короткое сообщение без путей и stack trace, а также кнопку «Повторить».

Вернуться в мастер можно в любой момент: кнопка **«Мастер настройки»** появляется в
шапке после первого успешного перехода и доступна с клавиатуры.
```

## 6. Тесты

### 6.1 Rust (`cargo test`, 16 тестов)

| Тест                                      | Что проверяет                                                  |
| ----------------------------------------- | -------------------------------------------------------------- |
| accepts_valid_model_names                 | qwen2.5vl:7b, llama3.2:3b, library/name:tag проходят валидацию |
| rejects_path_traversal                    | ../, ..\, /abs, вложенные сегменты — Err                       |
| rejects_spaces_uppercase_and_bad_segments | пробелы, заглавные, ведущий дефис, пустой тег — Err            |
| rejects_names_longer_than_limit           | имя длиной 129 символов — Err                                  |
| maps_empty_tag_list_to_model_missing      | models: [] → ModelMissing с пустым списком                     |
| maps_foreign_models_to_model_missing      | только чужие модели → ModelMissing + их имена                  |
| maps_target_model_to_ready                | qwen2.5vl:7b → Ready + список                                  |
| maps_latest_tag_to_ready                  | qwen2.5vl:latest → Ready                                       |
| maps_broken_payload_to_error              | битый JSON / неверная схема → Error без паники                 |
| parses_progress_line                      | status+total+completed → percent и поля                        |
| parses_line_without_totals                | строка без total/completed → percent 0                         |
| zero_total_keeps_percent_zero             | total=0 не делит на ноль                                       |
| clamps_progress_to_hundred                | completed>total → 100, не больше                               |
| skips_broken_lines                        | мусорные строки NDJSON пропускаются, поток не падает           |
| detects_final_success                     | status="success" распознаётся как завершение                   |
| reports_server_error_without_paths        | сообщение сервера санитизируется, без путей                    |

### 6.2 Frontend (`node --test`, 11 новых + 9 существующих)

| Тест                                            | Что проверяет                                              |
| ----------------------------------------------- | ---------------------------------------------------------- |
| ready maps to ready screen                      | status.state = ready → ready                               |
| not_running maps to need-ollama screen          | not_running → need-ollama                                  |
| model_missing maps to need-model screen         | model_missing → need-model                                 |
| error maps to error screen                      | error → error                                              |
| missing status means the check is still running | null/undefined → checking                                  |
| unknown state does not hang on the spinner      | неизвестное состояние → error                              |
| installedModels drops invalid entries           | мусор в installed_models отфильтровывается                 |
| pullStatusLabel translates known statuses       | pulling manifest / downloading / success → русские подписи |
| clampPercent keeps the value inside 0..100      | percent зажимается в 0..100                                |
| formatBytes uses Russian units                  | байты → КБ/МБ/ГБ с запятой                                 |
| progressDetail needs a positive total           | total=0 → без деталей прогресса                            |

## 7. Фактический вывод проверок

### 7.1 `npm run check`

```text
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm notice run local-ocr-app@0.1.0 check
npm notice run npm run fmt && npm run clippy && npm run test:rust && npm run format:check && npm run lint && npm test
npm warn Unknown env config "minimum-release-age". This will error in a future major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm notice run local-ocr-app@0.1.0 fmt
npm notice run cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
npm warn Unknown env config "minimum-release-age". This will error in a future major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm notice run local-ocr-app@0.1.0 clippy
npm notice run cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.39s
npm warn Unknown env config "minimum-release-age". This will error in a future major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm notice run local-ocr-app@0.1.0 test:rust
npm notice run cargo test --manifest-path src-tauri/Cargo.toml
    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.38s
     Running unittests src\lib.rs (src-tauri\target\debug\build\local-ocr-app/ab7af93764b737c3\out\local_ocr_app_lib-ab7af93764b737c3.exe)

running 16 tests
test ollama::tests::accepts_valid_model_names ... ok
test ollama::tests::detects_final_success ... ok
test ollama::tests::maps_broken_payload_to_error ... ok
test ollama::tests::parses_progress_line ... ok
test ollama::tests::maps_empty_tag_list_to_model_missing ... ok
test ollama::tests::maps_latest_tag_to_ready ... ok
test ollama::tests::parses_line_without_totals ... ok
test ollama::tests::clamps_progress_to_hundred ... ok
test ollama::tests::maps_foreign_models_to_model_missing ... ok
test ollama::tests::rejects_names_longer_than_limit ... ok
test ollama::tests::reports_server_error_without_paths ... ok
test ollama::tests::rejects_spaces_uppercase_and_bad_segments ... ok
test ollama::tests::rejects_path_traversal ... ok
test ollama::tests::skips_broken_lines ... ok
test ollama::tests::maps_target_model_to_ready ... ok
test ollama::tests::zero_total_keeps_percent_zero ... ok

test result: ok. 16 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

     Running unittests src\main.rs (src-tauri\target\debug\build\local-ocr-app/968556eadf7f3734\out\local_ocr_app-968556eadf7f3734.exe)

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

   Doc-tests local_ocr_app_lib

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

npm warn Unknown env config "minimum-release-age". This will error in a future major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm notice run local-ocr-app@0.1.0 format:check
npm notice run prettier --check .
Checking formatting...
All matched files use Prettier code style!
npm warn Unknown env config "minimum-release-age". This will error in a future major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm notice run local-ocr-app@0.1.0 lint
npm notice run eslint .
npm warn Unknown env config "minimum-release-age". This will error in a future major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm warn Unknown user config "minimum-release-age". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.
npm notice run local-ocr-app@0.1.0 test
npm notice run node --test test/json-utils.test.js test/onboarding.test.js
✔ plain JSON object (1.4853ms)
✔ markdown json fence (0.1874ms)
✔ JSON string containing backticks survives fence stripping (0.1775ms)
✔ uppercase fence with prose around it (0.1468ms)
✔ prose before and after a bare object (0.1934ms)
✔ top-level array (0.147ms)
✔ invalid JSON keeps cleaned text (0.1264ms)
✔ plain text is returned untouched (0.1154ms)
✔ empty input (0.1776ms)
✔ ready maps to ready screen (0.8339ms)
✔ not_running maps to need-ollama screen (0.3015ms)
✔ model_missing maps to need-model screen (0.1981ms)
✔ error maps to error screen (0.1761ms)
✔ missing status means the check is still running (0.2486ms)
✔ unknown state does not hang on the spinner (0.1848ms)
✔ installedModels drops invalid entries (1.1645ms)
✔ pullStatusLabel translates known statuses (0.1985ms)
✔ clampPercent keeps the value inside 0..100 (0.2128ms)
✔ formatBytes uses Russian units (0.3149ms)
✔ progressDetail needs a positive total (0.3448ms)
ℹ tests 20
ℹ suites 0
ℹ pass 20
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 79.3988
```

### 7.2 `cargo test --manifest-path src-tauri/Cargo.toml`

```text
    Finished `test` profile [unoptimized + debuginfo] target(s) in 0.33s
     Running unittests src\lib.rs (src-tauri\target\debug\build\local-ocr-app/ab7af93764b737c3\out\local_ocr_app_lib-ab7af93764b737c3.exe)

running 16 tests
test ollama::tests::accepts_valid_model_names ... ok
test ollama::tests::maps_foreign_models_to_model_missing ... ok
test ollama::tests::parses_line_without_totals ... ok
test ollama::tests::maps_empty_tag_list_to_model_missing ... ok
test ollama::tests::maps_latest_tag_to_ready ... ok
test ollama::tests::detects_final_success ... ok
test ollama::tests::rejects_path_traversal ... ok
test ollama::tests::rejects_names_longer_than_limit ... ok
test ollama::tests::maps_broken_payload_to_error ... ok
test ollama::tests::parses_progress_line ... ok
test ollama::tests::maps_target_model_to_ready ... ok
test ollama::tests::clamps_progress_to_hundred ... ok
test ollama::tests::rejects_spaces_uppercase_and_bad_segments ... ok
test ollama::tests::skips_broken_lines ... ok
test ollama::tests::reports_server_error_without_paths ... ok
test ollama::tests::zero_total_keeps_percent_zero ... ok

test result: ok. 16 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

     Running unittests src\main.rs (src-tauri\target\debug\build\local-ocr-app/968556eadf7f3734\out\local_ocr_app-968556eadf7f3734.exe)

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

   Doc-tests local_ocr_app_lib

running 0 tests

test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
```

## 8. Экраны мастера

| Экран                          | Скриншот                                              |
| ------------------------------ | ----------------------------------------------------- |
| Ready (всё на месте)           | ![Ready](reports/wizard/01-ready.png)                 |
| NeedOllama                     | ![NeedOllama](reports/wizard/02-need-ollama.png)      |
| NeedModel                      | ![NeedModel](reports/wizard/03-need-model.png)        |
| Прогресс скачивания модели     | ![Прогресс](reports/wizard/04-pull-progress.png)      |
| Напоминание после «Пропустить» | ![Напоминание](reports/wizard/05-reminder.png)        |
| Ошибка                         | ![Ошибка](reports/wizard/06-error.png)                |
| NeedOllama (реальный прогон)   | ![NeedOllama](reports/wizard/07-real-need-ollama.png) |

Скриншоты 01–06 сняты в headless Edge (CDP) на собранном фронтенде с моком `window.__TAURI_INTERNALS__`: состояния Rust-команд подставлены детерминированно, чтобы показать все пять экранов.

Скриншот 07 — наоборот, полностью реальный: процессы `ollama app.exe` и `ollama.exe` были остановлены, затем запущен настоящий release-exe с `--remote-debugging-port`. Приложение показало экран `need-ollama` (`data-screen="need-ollama"`, шаг «Ollama» активен), а основной экран остался скрыт за мастером. После этого Ollama была запущена заново и `GET /api/tags` снова вернул 200. Ранее, при работающей Ollama, тот же exe прошёл до `Ready` и основного экрана, а реальный вызов `pull_model` против живого Ollama отдал статус `pulling manifest`.

## 9. Ручной прогон

| Сценарий                     | Результат                                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Ollama запущена, модель есть | мастер показывает Ready и автоматически уходит на основной экран                                                                          |
| Ollama остановлена           | **проверено реально**: release-exe показал экран NeedOllama; «Скачать Ollama» открывает браузер, «Проверить снова» перезапускает проверку |
| Ollama работает, модели нет  | NeedModel: список установленных моделей + кнопка скачивания + прогресс-бар                                                                |
| Скачивание завершилось       | авто-перепроверка статуса, затем Ready                                                                                                    |
| «Пропустить»                 | основной экран; «Распознать» показывает «Ollama не готова» → «Открыть мастер»                                                             |
| Ошибка сервера               | экран Error с кодом и коротким сообщением + «Повторить»                                                                                   |
| Клавиатура                   | Tab по кнопкам, Esc закрывает напоминание, фокус переходит на диалог                                                                      |

## 10. Опциональное расширение `install_ollama()`

Не реализовано. Причины:

- SHA256 должен быть прибит к конкретной версии `OllamaSetup.exe`, а апстрим обновляет файл по этому URL без версии — хеш протухает и установка ломается «сама по себе»;
- тихая установка (`/S`) требует прав администратора и может зависнуть без интерактивного UAC, что для MVP даёт плохой первый опыт;
- скачивание ~700 МБ из Rust дублирует то, что уже делает официальный установщик, и не улучшает сценарий «мастер довёл до Ready».

Рекомендация на следующий шаг: не тихая установка, а кнопка «Скачать Ollama» (уже есть) плюс ссылки на инструкции под Windows/macOS/Linux.

## 11. Ограничения соблюдены

- `recognize()` и `extractJsonPayload()` не менялись (кроме guard-а перед отправкой запроса);
- capabilities расширены только записью opener;
- `tauri-plugin-shell` отсутствует;
- модель и Ollama в установщик не входят;
- `identifier` не менялся (`com.localocr.app`).
