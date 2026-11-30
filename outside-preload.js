"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("qonoOutside", {
  drop: (payload) => ipcRenderer.invoke("qono-outside-drop", payload),
  crop: () => ipcRenderer.invoke("qono-outside-crop"),
  readScreen: () => ipcRenderer.invoke("qono-outside-read"),
  typeText: (text) => ipcRenderer.invoke("qono-outside-type", { text }),
  clickFocused: () => ipcRenderer.invoke("qono-outside-click"),
  stop: () => ipcRenderer.invoke("qono-outside-stop"),
  open: () => ipcRenderer.invoke("qono-outside-open"),
  onStatus: (fn) => {
    ipcRenderer.on("qono-outside-status", (_event, status) => {
      if (typeof fn === "function") fn(status);
    });
  },
});
