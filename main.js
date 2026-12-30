const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { startServer } = require('./server');

let mainWindow = null;
let serverInstance = null;

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(createApp);
}

async function createApp() {
  const downloadsDir = path.join(app.getPath('downloads'), 'LocalShare');
  const dataDir = app.getPath('userData');
  fs.mkdirSync(downloadsDir, { recursive: true });

  try {
    serverInstance = await startServer({
      port: 53317,
      downloadsDir,
      dataDir
    });
  } catch (err) {
    dialog.showErrorBox(
      'Não foi possível iniciar o servidor local',
      err?.code === 'EADDRINUSE'
        ? 'A porta 53317 já está em uso. Feche qualquer terminal rodando o LocalShare antes de abrir o aplicativo.'
        : `Erro ao iniciar: ${err?.message || err}`
    );
    app.quit();
    return;
  }

  ipcMain.handle('open-downloads', async () => {
    await shell.openPath(downloadsDir);
  });

  ipcMain.handle('show-file', async (_event, fileId) => {
    const filePath = serverInstance.getFilePathById(fileId);
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    await shell.openPath(downloadsDir);
    return false;
  });

  const iconPath = path.join(__dirname, 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 820,
    minHeight: 580,
    title: 'LocalShare',
    autoHideMenuBar: true,
    backgroundColor: '#09061a',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  // Abre links externos (GitHub Releases ou outros PCs descobertos na rede) no navegador padrão
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://127.0.0.1:${serverInstance.port}`);
}

app.on('window-all-closed', () => {
  if (serverInstance?.close) serverInstance.close();
  if (process.platform !== 'darwin') app.quit();
});