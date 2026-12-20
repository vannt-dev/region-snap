/*! SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0 | Copyright (c) 2026 vannt-dev | github.com/vannt-dev/region-snap */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("regionSnapDesktop", {
  cancel: () => ipcRenderer.send("cancel-capture"),
  captureSources: (selection) => ipcRenderer.invoke("capture-sources", selection),
  copyText: (dataUrl) => ipcRenderer.invoke("copy-text", dataUrl),
  pin: (dataUrl) => ipcRenderer.invoke("pin-capture", dataUrl),
  onCaptureReady: (callback) => {
    ipcRenderer.once("capture-ready", (_event, payload) => callback(payload));
  },
  restore: () => ipcRenderer.send("restore-capture"),
  save: (dataUrl) => ipcRenderer.invoke("save-capture", dataUrl),
});
