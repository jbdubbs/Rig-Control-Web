// electron/preload.ts
var import_electron = require("electron");
import_electron.contextBridge.exposeInMainWorld("electron", {
  resizeWindow: (width, height) => {
    import_electron.ipcRenderer.send("resize-window", { width, height });
  },
  // UI scale (issue #123). webFrame is available in the sandboxed preload, so
  // no main-process IPC is needed; the zoom resets per navigation and the
  // renderer re-applies its stored scale on mount.
  setZoomFactor: (factor) => {
    if (Number.isFinite(factor) && factor > 0) import_electron.webFrame.setZoomFactor(factor);
  },
  isElectron: true,
  onOutboundAudio: (callback) => {
    import_electron.ipcRenderer.on("outbound-audio-data", (_event, data) => {
      callback(new Uint8Array(data));
    });
  },
  saveTextFile: (content, defaultFilename) => {
    return import_electron.ipcRenderer.invoke("save-text-file", { content, defaultFilename });
  }
});
