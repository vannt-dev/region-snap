/*! SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0 | Copyright (c) 2026 vannt-dev | github.com/vannt-dev/region-snap */
const {
  DEFAULT_SETTINGS,
  FILE_NAME_PREFIX_MAX_LENGTH,
  FRAME_GRADIENTS,
  SETTINGS_KEY,
  buildFileName,
  normalizeSettings,
} = globalThis.RegionSnapShared;

const form = document.getElementById("settings-form");
const example = document.getElementById("file-name-example");
const statusLabel = document.getElementById("status");
const prefixInput = form.elements.fileNamePrefix;

let statusTimer = null;

function t(key) {
  return chrome.i18n.getMessage(key) || key;
}

function localizeDocument() {
  document.documentElement.lang = chrome.i18n.getUILanguage().split("-")[0] || "en";
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    element.textContent = t(element.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-label]").forEach((element) => {
    element.setAttribute("aria-label", t(element.dataset.i18nLabel));
  });
}

// Each gradient choice shows a sample of the gradient the frame draws.
function paintFrameSwatches() {
  document.querySelectorAll(".frame-swatch").forEach((swatch) => {
    const stops = FRAME_GRADIENTS[swatch.dataset.gradient] || [];
    swatch.style.background = `linear-gradient(135deg, ${stops.join(", ")})`;
  });
}

function readForm() {
  return normalizeSettings({
    autoHideTypes: [...form.querySelectorAll('input[name="autoHideTypes"]:checked')].map(
      (input) => input.value,
    ),
    burstCount: Number(form.elements.burstCount.value),
    burstInterval: Number(form.elements.burstInterval.value),
    captureDelay: Number(form.elements.captureDelay.value),
    defaultAction: form.elements.defaultAction.value,
    fileNamePrefix: prefixInput.value,
    format: form.elements.format.value,
    frame: form.elements.frame.checked,
    frameBackground: form.elements.frameBackground.value,
    frameColor: form.elements.frameColor.value,
    framePadding: Number(form.elements.framePadding.value),
    frameRadius: Number(form.elements.frameRadius.value),
    frameShadow: form.elements.frameShadow.checked,
    roundedCorners: form.elements.roundedCorners.checked,
    watchLimit: Number(form.elements.watchLimit.value),
  });
}

function fillForm(settings) {
  for (const input of form.querySelectorAll('input[name="autoHideTypes"]')) {
    input.checked = settings.autoHideTypes.includes(input.value);
  }
  form.elements.burstCount.value = String(settings.burstCount);
  form.elements.burstInterval.value = String(settings.burstInterval);
  form.elements.watchLimit.value = String(settings.watchLimit);
  form.elements.captureDelay.value = String(settings.captureDelay);
  form.elements.defaultAction.value = settings.defaultAction;
  form.elements.format.value = settings.format;
  form.elements.roundedCorners.checked = settings.roundedCorners;
  form.elements.frame.checked = settings.frame;
  form.elements.frameBackground.value = settings.frameBackground;
  form.elements.frameColor.value = settings.frameColor;
  form.elements.framePadding.value = String(settings.framePadding);
  form.elements.frameRadius.value = String(settings.frameRadius);
  form.elements.frameShadow.checked = settings.frameShadow;
  prefixInput.value = settings.fileNamePrefix;
  showExample(settings);
}

function showExample(settings) {
  example.textContent = buildFileName(settings, new Date());
}

function showStatus(message, isError = false) {
  statusLabel.textContent = message;
  statusLabel.classList.toggle("is-error", isError);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusLabel.textContent = "";
  }, 2000);
}

async function save(settings) {
  showExample(settings);
  try {
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    showStatus(t("optionsSaved"));
  } catch (error) {
    console.error("Region Snap could not save settings:", error);
    showStatus(t("optionsSaveError"), true);
  }
}

async function load() {
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    fillForm(normalizeSettings(stored?.[SETTINGS_KEY]));
  } catch (error) {
    console.error("Region Snap could not load settings:", error);
    fillForm(normalizeSettings(null));
  }
}

form.addEventListener("submit", (event) => event.preventDefault());
form.addEventListener("change", () => {
  const settings = readForm();
  // Show the cleaned prefix so the field matches what was stored.
  prefixInput.value = settings.fileNamePrefix;
  save(settings);
});
prefixInput.addEventListener("input", () => showExample(readForm()));
// Picking a colour picks the solid background it is for; the change that follows saves both.
form.elements.frameColor.addEventListener("input", () => {
  form.elements.frameBackground.value = "solid";
});
document.getElementById("reset").addEventListener("click", () => {
  const settings = { ...DEFAULT_SETTINGS };
  fillForm(settings);
  save(settings);
});

prefixInput.maxLength = FILE_NAME_PREFIX_MAX_LENGTH;
localizeDocument();
paintFrameSwatches();
load();
