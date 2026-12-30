const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('localShareDesktop', {
  isDesktop: true,
  openDownloads: () => ipcRenderer.invoke('open-downloads'),
  showFile: (fileId) => ipcRenderer.invoke('show-file', fileId)
});