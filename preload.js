const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('localShareDesktop', {
  isDesktop: true,
  openDownloads: () => ipcRenderer.invoke('open-downloads'),
  chooseDownloadsDir: () => ipcRenderer.invoke('choose-downloads-dir'),
  showFile: (fileId) => ipcRenderer.invoke('show-file', fileId),
  notify: (payload) => ipcRenderer.invoke('notify', payload),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  onNavigate: (callback) => {
    const handler = (_event, tab) => callback(tab);
    ipcRenderer.on('navigate-tab', handler);
    return () => ipcRenderer.removeListener('navigate-tab', handler);
  }
});