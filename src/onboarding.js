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
