/*! SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0 | Copyright (c) 2026 vannt-dev | github.com/vannt-dev/region-snap */
(() => {
  const api = globalThis.regionSnapSettings;
  const { translate } = globalThis.RegionSnapI18n;
  const form = document.getElementById("settings-form");
  const shortcut = document.getElementById("shortcut");
  const pinShortcut = document.getElementById("pin-shortcut");
  const outputDirectory = document.getElementById("output-directory");
  const copyToClipboard = document.getElementById("copy-to-clipboard");
  const openAtLogin = document.getElementById("open-at-login");
  const chooseDirectory = document.getElementById("choose-directory");
  const loginNote = document.getElementById("login-note");
  const status = document.getElementById("status");

  function showStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle("error", error);
  }

  function render(settings) {
    shortcut.value = settings.shortcut;
    pinShortcut.value = settings.pinShortcut;
    outputDirectory.value = settings.outputDirectory;
    copyToClipboard.checked = settings.copyToClipboard;
    openAtLogin.checked = settings.openAtLogin;
    loginNote.hidden = settings.packaged;
  }

  chooseDirectory.addEventListener("click", async () => {
    const directory = await api.chooseOutputDirectory();
    if (directory) outputDirectory.value = directory;
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showStatus(translate("saving"));
    try {
      const saved = await api.save({
        shortcut: shortcut.value,
        pinShortcut: pinShortcut.value,
        outputDirectory: outputDirectory.value,
        copyToClipboard: copyToClipboard.checked,
        openAtLogin: openAtLogin.checked,
      });
      render(saved);
      showStatus(translate("saved"));
    } catch (error) {
      showStatus(error?.message || translate("saveFailed"), true);
    }
  });

  api
    .get()
    .then(render)
    .catch((error) => showStatus(error?.message, true));
})();
