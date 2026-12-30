const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, Notification, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { startServer } = require('./server');

let mainWindow = null;
let serverInstance = null;
let tray = null;
let isQuitting = false;

if (process.platform === 'win32') {
  app.setAppUserModelId('com.localshare.app');
}

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(createApp);
}

function showMainWindow(tab) {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (tab) {
    mainWindow.webContents.send('navigate-tab', tab);
  }
}

function createTray(iconPath, defaultDownloadsDir) {
  if (tray) return;

  let trayIcon;
  if (iconPath && fs.existsSync(iconPath)) {
    trayIcon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  } else {
    trayIcon = nativeImage.createEmpty();
  }

  tray = new Tray(trayIcon);
  tray.setToolTip('LocalShare — Rede Local');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Abrir LocalShare',
      click: () => showMainWindow('receive')
    },
    {
      label: 'Ver Histórico',
      click: () => showMainWindow('history')
    },
    {
      label: 'Abrir pasta de destino',
      click: async () => {
        const dir = serverInstance?.getDownloadsDir?.() || defaultDownloadsDir;
        await shell.openPath(dir);
      }
    },
    { type: 'separator' },
    {
      label: 'Encerrar LocalShare',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => showMainWindow('receive'));
}

async function createApp() {
  const defaultDownloadsDir = path.join(app.getPath('downloads'), 'LocalShare');
  const dataDir = app.getPath('userData');
  fs.mkdirSync(defaultDownloadsDir, { recursive: true });

  try {
    serverInstance = await startServer({
      port: 53317,
      downloadsDir: defaultDownloadsDir,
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
    const dir = serverInstance.getDownloadsDir?.() || defaultDownloadsDir;
    await shell.openPath(dir);
  });

  ipcMain.handle('choose-downloads-dir', async () => {
    const currentDir = serverInstance.getDownloadsDir?.() || defaultDownloadsDir;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Escolher pasta para salvar arquivos recebidos',
      defaultPath: currentDir,
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths?.[0]) return null;
    const chosen = result.filePaths[0];
    return serverInstance.setDownloadsDir(chosen);
  });

  ipcMain.handle('show-file', async (_event, fileId) => {
    const filePath = serverInstance.getFilePathById(fileId);
    const dir = serverInstance.getDownloadsDir?.() || defaultDownloadsDir;
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    await shell.openPath(dir);
    return false;
  });

  ipcMain.handle('notify', async (_event, { title, body, tab }) => {
    if (!Notification.isSupported()) return false;
    const iconPath = path.join(__dirname, 'icon.png');
    const note = new Notification({
      title: title || 'LocalShare',
      body: body || 'Nova transferência recebida.',
      icon: fs.existsSync(iconPath) ? iconPath : undefined
    });
    note.on('click', () => showMainWindow(tab || 'history'));
    note.show();
    return true;
  });

  ipcMain.handle('copy-text', async (_event, text) => {
    if (typeof text === 'string' && text) {
      clipboard.writeText(text);
      return true;
    }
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

  createTray(iconPath, defaultDownloadsDir);

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://127.0.0.1:${serverInstance.port}`);
}

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  if (serverInstance?.close) serverInstance.close();
  if (tray) {
    tray.destroy();
    tray = null;
  }
  if (process.platform !== 'darwin') app.quit();
});