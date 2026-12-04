# Local OCR v0.1.0 (pre-release)

**TL;DR.** Local OCR — компактное десктопное приложение для Windows 10/11 x64: вы
перетаскиваете картинку (чек, таблицу, документ), нажимаете «Распознать», и локальная
модель <code>qwen2.5vl:7b</code> в Ollama возвращает структурированный JSON. Изображения
не покидают компьютер: запрос идёт только на локальный <code>http://localhost:11434</code>,
без облака и без телеметрии. Это первый публичный pre-release: приложение работает, но
установщик не подписан и проверен не на всех чистых конфигурациях Windows.

> **Статус:** pre-release. Не рекомендуется для рабочих мест с жёсткими требованиями
> к подписи кода; SmartScreen покажет предупреждение о неизвестном издателе.

## Что нового

- **MVP распознавания**: drag-and-drop или выбор <code>.png</code>/<code>.jpg</code> до
  15 МБ, Base64 через <code>FileReader</code>, POST в Ollama, подсветка JSON и копирование
  результата. Отправка по <code>Ctrl+Enter</code>, таймер ожидания, понятные ошибки
  (Ollama не запущена, нет модели, отказ 403, тайм-аут, невалидный JSON).
- **Мастер первого запуска**: три шага «Ollama → Модель → Готово». Проверка окружения,
  кнопка «Скачать Ollama» (открывает официальный сайт в браузере), скачивание модели
  <code>qwen2.5vl:7b</code> с прогрессом и объёмом, режим «Пропустить» с напоминанием
  перед распознаванием.
- **Тёмная тема**: минималистичный интерфейс без фреймворков (Vanilla JS + Vite 8.4.1).
- **Отмена запроса**: кнопка «Отменить» прекращает ожидание во фронтенде (сам HTTP-запрос
  в Rust живёт до общего таймаута — см. ограничения).
- **JSON с очисткой markdown**: снимается обёртка из трёх обратных апострофов, отрезается
  текст до первого <code>{</code>/<code>[</code> и после последней <code>}</code>/<code>]</code>,
  результат парсится и форматируется с отступом 2; при ошибке показывается очищенный текст
  и сообщение парсера.
- **Установщики Windows x64**: NSIS (per-user, без прав администратора) и MSI;
  WebView2 ставится через Evergreen bootstrapper, если его нет в системе.

## Что исправлено

- **403 от фильтра Origin в Ollama.** Раньше фронтенд отправлял запрос через
  plugin-http, и Ollama отклоняла его с HTTP 403, если в <code>OLLAMA_ORIGINS</code> не
  был добавлен источник приложения. Распознавание перенесено в Rust-команду
  <code>recognize_image</code> (<code>reqwest</code> 0.12.28): запрос уходит из Rust без
  заголовка <code>Origin</code>, поэтому фильтр <code>OLLAMA_ORIGINS</code> не применяется.
  <code>@tauri-apps/plugin-http</code> удалён, capabilities сужены.
- **Проверено на дефолтной Ollama** без <code>OLLAMA_ORIGINS</code> (переменная пуста на
  всех уровнях): установленная сборка <code>252bc84</code> распознала
  <code>docs/receipt-test.png</code> за 15,0 с и вернула валидный JSON; контрольный
  <code>curl</code> с <code>Origin: http://tauri.localhost</code> при этом получает 403,
  то есть фильтр действительно не отключался.
- **Удаление без «битого» ярлыка**: NSIS-хук <code>src-tauri/nsis/hooks.nsh</code> удаляет
  ярлык из меню «Пуск» до удаления файлов.

## Артефакты

Сборка от 2026-12-04, Windows 11 x64 (Node.js 24.18.0, Rust 1.100.0, Tauri 2.13.0,
Vite 8.4.1, <code>reqwest</code> 0.12.28, <code>tauri-plugin-opener</code> 2.7.3).

| Артефакт | Файл | Размер | SHA256 |
| --- | --- | --- | --- |
| NSIS (установщик) | <code>Local OCR_0.1.0_x64-setup.exe</code> | 3 000 418 Б (2,86 МиБ) | <code>98C03A887C5CE7871DB012CAD8FFADBA9B8D8A0AF65E59213220B2D5B938E74A</code> |
| MSI | <code>Local OCR_0.1.0_x64_en-US.msi</code> | 4 358 144 Б (4,16 МиБ) | <code>F4D840CE2ADDD33BF8D419D64BF307A2AFE9A8663B4982516BDEFD178B6580E3</code> |
| exe (portable) | <code>local-ocr-app.exe</code> | 12 450 304 Б (11,87 МиБ) | <code>C59BB025D49FAF9F3E6B3B1D3C7C7BC1579F6CB6594BE2BBE9F2098AEA743C50</code> |

Пути в репозитории:

- <code>src-tauri/target/release/bundle/nsis/Local OCR_0.1.0_x64-setup.exe</code>
- <code>src-tauri/target/release/bundle/msi/Local OCR_0.1.0_x64_en-US.msi</code>
- <code>src-tauri/target/release/local-ocr-app.exe</code>

**Оговорка про SHA256.** Хэши относятся к конкретной сборке от 2026-12-04. Повторный
<code>npm run tauri build</code> даёт те же пути и имена файлов с версией 0.1.0, но
побайтово файлы отличаются: NSIS и MSI записывают время сборки, а
<code>local-ocr-app.exe</code> перепатчивается при бандлинге. Сверяйте хэш с тем файлом,
который скачали:

```powershell
Get-FileHash 'Local OCR_0.1.0_x64-setup.exe' -Algorithm SHA256
```

## Известные ограничения (pre-release)

- **WebView2 downloadBootstrapper не проверен на чистой системе.** На dev-машине
  WebView2 158.0.4370.45 уже был установлен, и установщик пропустил шаг. Ветка со
  скачиванием Evergreen bootstrapper требует проверки на чистой Windows 10 VM.
- **Сценарии 4, 6 и 7 проверены только на dev-машине** с временным изменением окружения
  (остановка Ollama, удаление модели), а не на чистой VM. Сценарий 5 (распознавание)
  проверен на установленной сборке.
- **Нет подписи кода.** SmartScreen предупредит о неизвестном издателе: «Подробнее» →
  «Выполнить в любом случае». Code signing запланирован на v0.2.0.
- **Нет auto-updater.** Обновления ставятся вручную: скачать новый установщик и
  установить поверх.
- **Отмена <code>recognize</code> в Rust — v0.2.0.** Кнопка «Отменить» прекращает
  ожидание во фронтенде, но HTTP-запрос в Rust продолжается до таймаута (5 минут).
- **Нет отмены скачивания модели в UI** — загрузку можно прервать только закрытием
  приложения.
- **Ollama и модель не входят в установщик.** Мастер помогает их скачать, но это
  отдельные ~6 ГБ и внешняя установка.

## Сборка и тег

- Тег <code>v0.1.0</code> (annotated) указывает на <code>252bc84</code> — коммит с
  исправлением 403.
- После тега в <code>main</code> добавлены docs-коммит <code>5b4fd53</code> и коммит с
  UI-доказательствами <code>a9f3de7</code>; они не входят в тег.
- Артефакты выше собраны из <code>252bc84</code>; расхождение <code>tag ≠ HEAD</code>
  ожидаемо и не влияет на бинарники.

## Ссылки

- [README — «Установка (для пользователя)»](https://github.com/shtakan/local-ocr-app/blob/main/README.md#установка-для-пользователя)
- [README — «Артефакты релиза v0.1.0»](https://github.com/shtakan/local-ocr-app/blob/main/README.md#артефакты-релиза-v010)
- [README — «Проверка релиза»](https://github.com/shtakan/local-ocr-app/blob/main/README.md#проверка-релиза)
- [CHANGELOG](https://github.com/shtakan/local-ocr-app/blob/main/CHANGELOG.md)
- [Roadmap (v0.2.0)](https://github.com/shtakan/local-ocr-app/blob/main/README.md#roadmap)
- [Лицензия MIT](https://github.com/shtakan/local-ocr-app/blob/main/LICENSE)
