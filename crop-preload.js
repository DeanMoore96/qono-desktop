"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("qonoCrop", {
  onImage: (fn) => {
    ipcRenderer.on("qono-crop-image", (_event, dataUrl) => {
      if (typeof fn === "function") fn(dataUrl);
    });
  },
  send: (rect) => ipcRenderer.invoke("qono-crop-send", rect),
  click: (rect) => ipcRenderer.invoke("qono-crop-click", rect),
  cancel: () => ipcRenderer.invoke("qono-crop-cancel"),
});
