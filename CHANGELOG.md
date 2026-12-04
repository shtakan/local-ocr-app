# Changelog

Все заметные изменения проекта. Формат — [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/),
версионирование — [Semantic Versioning](https://semver.org/lang/ru/).

## [Unreleased]

### Docs

- «Проверка релиза»: сценарии 4, 6 и 7 пройдены на dev-машине с временным отключением
  Ollama и удалением модели <code>qwen2.5vl:7b</code>; сценарий 5 пройден на дефолтном
  <code>OLLAMA_ORIGINS</code> после переноса recognize в Rust. Версии в «Артефактах
  релиза» сверены с <code>rustc --version</code>, <code>cargo tree</code> и
  <code>npm ls</code>, пути и SHA256 обновлены по сборке от 2026-12-04.

## [0.1.0] - 2026-12-03

### Added

- MVP распознавания: drag-and-drop или выбор PNG/JPG, Base64, POST в Ollama,
  очистка markdown, подсветка JSON и копирование результата.
- Мастер первого запуска: <code>check_ollama_status</code>, <code>pull_model</code> с
  прогрессом и <code>open_ollama_download</code>, режим «Пропустить» с напоминанием
  перед распознаванием.
- Тёмная тема, отмена запроса, таймер ожидания.
- Установщик NSIS для Windows x64 (per-user, без прав администратора) и MSI;
  WebView2 ставится через Evergreen bootstrapper, если его нет в системе.

### Changed

- Переход на Vite 8.4 (Node.js 20.19+ или 22.12+).
- Чистая логика распознавания вынесена из <code>src/main.js</code> в
  <code>src/recognize-utils.js</code>: <code>validateFile</code>,
  <code>assertBase64Size</code>, <code>sanitizeTechnical</code>,
  <code>mapRecognizeErrorToUiError</code> и <code>canRecognize</code>; функции покрыты
  юнит-тестами.
- Кнопка «Распознать» не срабатывает, пока мастер не подтвердил готовность Ollama
  и модели (<code>canRecognize</code>): запрос не уходит в заведомо нерабочее
  окружение, вместо технической ошибки показывается напоминание.

### Fixed

- Frontend больше не шлёт <code>Origin</code> в Ollama: recognize перенесён на
  Rust-команду <code>recognize_image</code>, plugin-http удалён. Распознавание работает
  на дефолтном <code>OLLAMA_ORIGINS</code> (раньше — HTTP 403).
- Обход ограничения Vite 7 на символ `~` в пути проекта.
- <code>sanitizeTechnical</code>: пути и stack trace не попадают в UI.
- Удаление приложения больше не оставляет «битый» ярлык в меню «Пуск»:
  NSIS-хук <code>src-tauri/nsis/hooks.nsh</code> удаляет ярлык до удаления файлов
  (штатная проверка шаблона Tauri v2 <code>IsShortcutTarget</code> не срабатывала).

### Security

- <code>check_ollama_status</code>, <code>pull_model</code> и <code>recognize_image</code>
  выполняются в Rust; <code>@tauri-apps/plugin-http</code> удалён, capabilities сужены
  до открытия страницы Ollama, shell-плагин не подключён.
