'use strict';
// Processus principal d'Electron : la fenêtre d'ELY, Bunny sur le bureau et le pont avec le moteur.
const { app, BrowserWindow, Menu, clipboard, desktopCapturer, dialog, screen, session, shell, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { App } = require('./src/app');
const { CompanionWindow } = require('./src/companion-window');
const { x11Relaunch } = require('./src/companion');

const RENDERER = path.join(__dirname, 'renderer');
const PAGE = pathToFileURL(path.join(RENDERER, 'index.html')).href;
const ICON = path.join(__dirname, 'renderer', 'icon.png');
const COMPANION_PAGE = pathToFileURL(path.join(RENDERER, 'companion.html')).href;
const PRELOAD = path.join(__dirname, 'preload.js');

app.setAppUserModelId('fr.ely.atelier');
if (process.env.ELY_NO_SANDBOX === '1') app.commandLine.appendSwitch('no-sandbox');
// ELY reste local : aucune connexion de fond de Chromium (mises à jour de composants, tests de connectivité…).
for (const flag of ['disable-background-networking', 'disable-component-update', 'disable-sync', 'no-pings', 'no-default-browser-check']) {
  app.commandLine.appendSwitch(flag);
}
app.commandLine.appendSwitch('disable-features', 'OptimizationHints,MediaRouter,Translate,NetworkTimeServiceQuerying,CertificateTransparencyComponentUpdater');

let win = null;
let core = null;
let bunny = null;
let quitting = false;

const host = {
  send(channel, payload) {
    if (win && !win.isDestroyed()) win.webContents.send('ely:event', channel, payload);
    if (bunny) bunny.send(channel, payload);
  },
  companionChanged: () => { if (bunny) bunny.sync(); },
  companionReset: () => { if (bunny) bunny.resetPosition(); },
  async chooseFile(key, current) {
    const titles = {
      piper_path: 'Choisir le programme Piper', piper_voice: 'Choisir une voix Piper (.onnx)',
      whisper_path: 'Choisir le programme whisper-cli', whisper_model: 'Choisir un modèle Whisper',
    };
    let filters = [];
    if (key === 'piper_voice') filters = [{ name: 'Voix Piper', extensions: ['onnx'] }];
    else if (key === 'whisper_model') filters = [{ name: 'Modèle Whisper', extensions: ['bin', 'gguf'] }];
    else if (process.platform === 'win32') filters = [{ name: 'Programme', extensions: ['exe'] }];
    const result = await dialog.showOpenDialog(win, { title: titles[key], defaultPath: current || undefined, properties: ['openFile'], filters });
    return result.canceled ? null : result.filePaths[0];
  },
  openExternal(url) {
    // Seule la page de téléchargement d'Ollama peut être ouverte depuis ELY.
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname === 'ollama.com') shell.openExternal(parsed.href);
  },
  openPath: (target) => shell.openPath(target),
  copy: (text) => clipboard.writeText(String(text)),
  async chooseFolder(defaultPath, title = 'Choisir le dossier de travail de Bunny') {
    const result = await dialog.showOpenDialog(win, { title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  },
  async chooseLocalModel() {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choisir un modèle IA déjà téléchargé',
      properties: ['openFile'],
      filters: [
        { name: 'Modèles IA (.gguf, .basalt)', extensions: ['gguf', 'basalt'] },
        { name: 'Tous les fichiers', extensions: ['*'] },
      ],
    });
    return result.canceled ? null : result.filePaths[0];
  },
  async chooseLora({ folder = false } = {}) {
    const result = await dialog.showOpenDialog(win, {
      title: folder ? 'Choisir un dossier LoRA PEFT (adapter_config.json)' : 'Choisir un adaptateur LoRA (.gguf)',
      properties: [folder ? 'openDirectory' : 'openFile'],
      filters: folder ? undefined : [{ name: 'Adaptateur LoRA (.gguf)', extensions: ['gguf'] }],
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
  async captureScreen(targetPath) {
    try {
      const display = screen.getPrimaryDisplay();
      const scale = display.scaleFactor || 1;
      const w = Math.min(1920, Math.round(display.size.width * scale));
      const h = Math.min(1080, Math.round(display.size.height * scale));
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: w, height: h } });
      if (!sources.length) return null;
      const png = sources[0].thumbnail.toPNG();
      if (!png || !png.length) return null;
      fs.writeFileSync(targetPath, png);
      const size = sources[0].thumbnail.getSize();
      return { path: targetPath, base64: png.toString('base64'), width: size.width, height: size.height };
    } catch {
      return null;
    }
  },
  quit: () => app.quit(),
};

function trusted(event) {
  const url = event.senderFrame && event.senderFrame.url;
  return typeof url === 'string' && url.startsWith(pathToFileURL(RENDERER).href);
}

function registerIpc() {
  const mainApi = core.api();
  mainApi.copy = ({ text }) => host.copy(text);
  // Bunny sur le bureau a sa propre liste d'actions, plus courte.
  const bunnyApi = {
    ...core.companionApi(),
    copy: ({ text }) => host.copy(text),
    layout: () => bunny.layoutView(),
    hitRects: ({ rects }) => bunny.setHitRects(rects),
    dragStart: () => bunny.dragStart(),
    dragEnd: () => bunny.dragEnd(),
    menu: () => bunny.showMenu(),
    openMain: ({ page }) => openMain(page === 'settings' ? 'settings' : 'agent'),
  };
  ipcMain.handle('ely:call', async (event, name, args) => {
    if (!trusted(event)) return { ok: false, error: 'Appel refusé.' };
    let api = null;
    if (win && !win.isDestroyed() && event.sender === win.webContents) api = mainApi;
    else if (bunny.owns(event.sender)) api = bunnyApi;
    if (!api) return { ok: false, error: 'Appel refusé.' };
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
      preload: PRELOAD,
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

/** Ouvre la fenêtre d'ELY (ou la ramène devant), éventuellement sur une page précise. */
function openMain(page) {
  if (!win || win.isDestroyed()) createWindow();
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  if (!page) return;
  const go = () => win && win.webContents.send('ely:event', 'navigate', { page });
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go);
  else go();
}

/** Toutes les permissions sont refusées, sauf le micro pour Bunny quand la reconnaissance vocale est configurée. */
function micAllowed(contents, permission, types) {
  return permission === 'media' && !!bunny && bunny.owns(contents)
    && core.companionView().mic_ready && types.length > 0 && types.every((type) => type === 'audio');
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

const relaunch = x11Relaunch({
  platform: process.platform, env: process.env, argv: process.argv,
  execPath: process.execPath, isPackaged: app.isPackaged,
});

if (relaunch) {
  // Linux sous Wayland : on redémarre sous XWayland, sinon Bunny ne peut ni se placer ni recevoir les clics.
  spawn(relaunch.file, relaunch.args, { detached: true, stdio: 'inherit' }).unref();
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (core) openMain(); });

  app.whenReady().then(() => {
    // Aucune permission demandée par une page n'est accordée (caméra, position…), hormis le micro pour Bunny.
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => callback(
      micAllowed(contents, permission, (details && details.mediaTypes) || [])));
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => (
      micAllowed(contents, permission, [details && details.mediaType])));
    // Pas de correcteur orthographique : Chromium téléchargerait ses dictionnaires depuis un serveur de Google.
    session.defaultSession.setSpellCheckerEnabled(false);
    session.defaultSession.setSpellCheckerLanguages([]);
    session.defaultSession.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
    core = new App({ host });
    core.startScheduler();
    bunny = new CompanionWindow({ core, page: COMPANION_PAGE, preload: PRELOAD, icon: ICON, openMain, quit: () => app.quit() });
    registerIpc();
    buildMenu();
    createWindow();
    // Sous Linux, une fenêtre transparente créée trop tôt s'affiche avec un fond noir.
    setTimeout(() => bunny.sync(), process.platform === 'linux' ? 400 : 0);
    app.on('activate', () => { if (!win) createWindow(); });
  });

  // Ne se déclenche que si la fenêtre d'ELY ET Bunny sont fermés.
  app.on('window-all-closed', () => app.quit());

  app.on('before-quit', (event) => {
    if (quitting || !core) return;
    event.preventDefault();
    quitting = true;
    core.shutdown().catch(() => {}).finally(() => app.exit(0));
  });
}
