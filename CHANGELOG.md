# Changelog

Все заметные изменения проекта. Формат — [Keep a Changelog](https://keepachangelog.com/ru/1.1.0/),
версионирование — [Semantic Versioning](https://semver.org/lang/ru/).

## [Unreleased]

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
  <code>assertBase64Size</code>, <code>sanitizeTechnical</code>, <code>httpError</code>
  и <code>canRecognize</code>; функции покрыты юнит-тестами.
- Кнопка «Распознать» не срабатывает, пока мастер не подтвердил готовность Ollama
  и модели (<code>canRecognize</code>): запрос не уходит в заведомо нерабочее
  окружение, вместо технической ошибки показывается напоминание.

### Fixed

- Обход ограничения Vite 7 на символ `~` в пути проекта.
- <code>sanitizeTechnical</code>: пути и stack trace не попадают в UI.
- Удаление приложения больше не оставляет «битый» ярлык в меню «Пуск»:
  NSIS-хук <code>src-tauri/nsis/hooks.nsh</code> удаляет ярлык до удаления файлов
  (штатная проверка шаблона Tauri v2 <code>IsShortcutTarget</code> не срабатывала).

### Security

- <code>pull_model</code> и <code>check_ollama_status</code> выполняются в Rust;
  capabilities для <code>plugin-http</code> не расширялись, shell-плагин не подключён.
