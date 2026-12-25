'use strict';
// Processus principal d'Electron : la fenêtre d'ELY et le pont avec le moteur.
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { App } = require('./src/app');

const RENDERER = path.join(__dirname, 'renderer');
const PAGE = pathToFileURL(path.join(RENDERER, 'index.html')).href;
const ICON = path.join(__dirname, 'renderer', 'icon.png');

app.setAppUserModelId('fr.ely.atelier');
if (process.env.ELY_NO_SANDBOX === '1') app.commandLine.appendSwitch('no-sandbox');
// ELY reste local : aucune connexion de fond de Chromium (mises à jour de composants, tests de connectivité…).
for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-sync', 'no-pings', 'no-default-browser-check']) {
  app.commandLine.appendSwitch(flag);
}
app.commandLine.appendSwitch('disable-features', 'OptimizationHints,MediaRouter,Translate,NetworkTimeServiceQuerying,CertificateTransparencyComponentUpdater');

let win = null;
let core = null;
let quitting = false;

const host = {
  send(channel, payload) {
    if (win && !win.isDestroyed()) win.webContents.send('ely:event', channel, payload);
  },
  openExternal(url) {
    // Seule la page de téléchargement d'Ollama peut être ouverte depuis ELY.
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname === 'ollama.com') shell.openExternal(parsed.href);
  },
  openPath: (target) => shell.openPath(target),
  copy: (text) => clipboard.writeText(String(text)),
  async chooseFolder(defaultPath) {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choisir le dossier de travail de Bunny', defaultPath, properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  },
  async saveText(name, text) {
    const safe = path.basename(name).replace(/[^\p{L}\p{N} ._-]/gu, '_') || 'ely.txt';
    const result = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), safe) });
    if (result.canceled || !result.filePath) return null;
    fs.writeFileSync(result.filePath, text, 'utf8');
    return result.filePath;
  },
  quit: () => app.quit(),
};

function trusted(event) {
  const url = event.senderFrame && event.senderFrame.url;
  return typeof url === 'string' && url.startsWith(pathToFileURL(RENDERER).href);
}

function registerIpc() {
  const api = core.api();
  api.copy = ({ text }) => host.copy(text);
  ipcMain.handle('ely:call', async (event, name, args) => {
    if (!trusted(event)) return { ok: false, error: 'Appel refusé.' };
    const action = Object.prototype.hasOwnProperty.call(api, name) ? api[name] : null;
    if (!action) return { ok: false, error: 'Action inconnue.' };
    try {
      const value = await action(args && typeof args === 'object' ? args : {});
      return { ok: true, value: value === undefined ? null : value };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 420, minHeight: 560,
    backgroundColor: '#07080b', title: 'ELY', icon: ICON, show: false, autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      spellcheck: false, devTools: process.env.ELY_DEVTOOLS === '1',
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => { win = null; });
  win.loadURL(PAGE);
}

function buildMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  // Sur macOS, la barre de menus est nécessaire pour copier/coller et quitter.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // Aucune permission demandée par la page n'est accordée (caméra, micro, position…).
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    // Pas de correcteur orthographique : Chromium téléchargerait ses dictionnaires depuis un serveur de Google.
    session.defaultSession.setSpellCheckerEnabled(false);
    session.defaultSession.setSpellCheckerLanguages([]);
    session.defaultSession.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
    core = new App({ host });
    registerIpc();
    buildMenu();
    createWindow();
    app.on('activate', () => { if (!win) createWindow(); });
  });

  app.on('window-all-closed', () => app.quit());

  app.on('before-quit', (event) => {
    if (quitting || !core) return;
    event.preventDefault();
    quitting = true;
    core.shutdown().catch(() => {}).finally(() => app.exit(0));
  });
}
