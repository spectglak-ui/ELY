'use strict';
// La fenêtre de Bunny sur le bureau : transparente, sans cadre, toujours au premier plan.
// Seuls Bunny et ses bulles captent la souris ; partout ailleurs, les clics passent au bureau.
const { app, BrowserWindow, Menu, Tray, globalShortcut, nativeImage, screen } = require('electron');

const companion = require('./companion');

const SHORTCUT = 'CommandOrControl+Shift+B';
const POLL_MS = 33;

class CompanionWindow {
  /**
   * @param {object} options
   * @param {App} options.core
   * @param {string} options.page adresse de companion.html
   * @param {string} options.preload
   * @param {string} options.icon
   * @param {() => void} options.openMain ouvre la fenêtre d'ELY, avec une page éventuelle
   * @param {() => void} options.quit
   */
  constructor({ core, page, preload, icon, openMain, quit }) {
    Object.assign(this, { core, page, preload, icon, openMain, quit });
    this.win = null;
    this.tray = null;
    this.timer = null;
    this.hitRects = [];
    this.anchor = null;
    this.place = null;
    this.drag = null;
    this.ignoring = null;
    this.shaped = companion.isWayland(process.platform, process.env);
    this.lastCursor = '';
    this.ticks = 0;
    this.shortcutOn = false;
    this.closing = false;
    app.once('before-quit', () => { this.closing = true; });
    screen.on('display-removed', () => this.relayout());
    screen.on('display-metrics-changed', () => this.relayout());
  }

  get settings() {
    return this.core.companion;
  }

  get size() {
    return companion.SIZES[this.settings.size];
  }

  get alive() {
    return !!this.win && !this.win.isDestroyed();
  }

  owns(sender) {
    return this.alive && sender === this.win.webContents;
  }

  send(channel, payload) {
    if (this.alive) this.win.webContents.send('ely:event', channel, payload);
  }

  /** Accorde la fenêtre, l'icône de notification et le raccourci avec les réglages. */
  sync() {
    const { enabled, shortcut } = this.settings;
    if (enabled && !this.alive) this.create();
    if (!enabled && this.alive) this.destroy();
    if (enabled && this.alive) {
      this.win.setTitle(this.settings.name);
      this.relayout();
    }
    this.syncTray(enabled);
    this.syncShortcut(enabled && shortcut);
  }

  create() {
    const saved = { x: this.settings.x, y: this.settings.y };
    const reference = Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? screen.getDisplayNearestPoint({ x: saved.x, y: saved.y }) : screen.getPrimaryDisplay();
    this.anchor = companion.clampAnchor(saved, this.size, reference.workArea);
    this.place = companion.layout(this.anchor, this.size, reference.workArea);
    const win = new BrowserWindow({
      ...this.place.bounds,
      frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, show: false, acceptFirstMouse: true,
      title: this.settings.name, icon: this.icon,
      webPreferences: {
        preload: this.preload,
        contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
        spellcheck: false, devTools: process.env.ELY_DEVTOOLS === '1',
        autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false,
      },
    });
    this.win = win;
    this.hitRects = [];
    this.ignoring = null;
    this.drag = null;
    win.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    if (this.shaped) this.applyShape();
    else this.setIgnore(true);
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.showInactive();
      win.setBounds(this.place.bounds);
    });
    // Alt+F4 sur Bunny le masque, comme « Masquer Bunny ».
    win.on('close', (event) => {
      if (this.closing) return;
      event.preventDefault();
      this.hide();
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
      this.stopPolling();
    });
    win.loadURL(this.page);
    this.startPolling();
  }

  destroy() {
    this.stopPolling();
    this.core.stopSpeaking();
    if (this.alive) this.win.destroy(); // destroy() ne passe pas par l'événement « close »
    this.win = null;
  }

  /** Masque Bunny. La fenêtre d'ELY s'ouvre si c'était la dernière : l'application ne disparaît pas sans prévenir. */
  hide() {
    this.openMain();
    this.core.updateCompanion({ enabled: false });
  }

  // ---------------------------------------------------------------- place à l'écran
  relayout(force) {
    if (!this.alive) return;
    const size = this.size;
    const display = screen.getDisplayNearestPoint({ x: Math.round(this.anchor.x + size / 2), y: Math.round(this.anchor.y + size / 2) });
    this.anchor = companion.clampAnchor(this.anchor, size, display.workArea);
    this.place = companion.layout(this.anchor, size, display.workArea, force);
    this.win.setBounds(this.place.bounds);
    if (this.shaped) this.applyShape();
    this.send('companion-layout', this.layoutView());
  }

  layoutView() {
    if (!this.place) return null;
    const { bunny, panel, side, vert } = this.place;
    return { bunny, panel, side, vert, dragging: !!this.drag };
  }

  resetPosition() {
    this.anchor = { x: null, y: null };
    const area = screen.getPrimaryDisplay().workArea;
    this.anchor = companion.clampAnchor(this.anchor, this.size, area);
    this.relayout();
    this.savePosition();
  }

  savePosition() {
    this.core.companion = { ...this.core.companion, x: this.anchor.x, y: this.anchor.y };
    companion.save(this.core.companion);
  }

  // ---------------------------------------------------------------- souris
  setIgnore(ignore) {
    if (!this.alive || this.ignoring === ignore) return;
    this.ignoring = ignore;
    this.win.setIgnoreMouseEvents(ignore);
  }

  setHitRects(rects) {
    this.hitRects = companion.cleanRects(rects);
    if (this.shaped) this.applyShape();
  }

  applyShape() {
    if (this.alive) this.win.setShape(companion.shape(this.hitRects, this.place.bunny, this.place.bounds));
  }

  startPolling() {
    this.stopPolling();
    this.timer = setInterval(() => this.tick(), POLL_MS);
  }

  stopPolling() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Suit le curseur : clics qui traversent ou non, déplacement de Bunny, regard. */
  tick() {
    if (!this.alive) return;
    const cursor = screen.getCursorScreenPoint();
    if (this.drag) {
      // Sécurité : un relâchement de souris perdu ne laisse pas Bunny collé au curseur.
      if (Date.now() - this.drag.time > 30000) return this.dragEnd();
      this.anchor = { x: this.drag.anchor.x + cursor.x - this.drag.cursor.x, y: this.drag.anchor.y + cursor.y - this.drag.cursor.y };
      this.relayout({ side: this.drag.side, vert: this.drag.vert });
      return undefined;
    }
    const bounds = this.win.getBounds();
    const point = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
    if (!this.shaped) this.setIgnore(!companion.hits(this.hitRects, point));
    this.ticks += 1;
    const key = `${point.x},${point.y}`;
    if (this.ticks % 3 === 0 && key !== this.lastCursor) {
      this.lastCursor = key;
      this.send('companion-cursor', point);
    }
    return undefined;
  }

  dragStart() {
    if (!this.alive || this.drag) return;
    this.drag = {
      cursor: screen.getCursorScreenPoint(), anchor: { ...this.anchor },
      side: this.place.side, vert: this.place.vert, time: Date.now(),
    };
    if (!this.shaped) this.setIgnore(false);
  }

  dragEnd() {
    if (!this.drag) return;
    this.drag = null;
    this.relayout();
    this.savePosition();
  }

  // ---------------------------------------------------------------- menus et raccourci
  openChat() {
    if (!this.alive) return;
    this.win.show();
    this.win.focus();
    this.send('companion-command', { name: 'toggle' });
  }

  command(name) {
    this.send('companion-command', { name });
  }

  menuTemplate() {
    const s = this.settings;
    const size = (value, label) => ({
      label, type: 'radio', checked: s.size === value, click: () => this.core.updateCompanion({ size: value }),
    });
    return [
      { label: 'Ouvrir le petit chat', click: () => this.openChat() },
      { label: 'Nouvelle conversation', click: () => this.command('new') },
      { label: 'Bunny parle à voix haute', type: 'checkbox', checked: s.voice_enabled, click: () => this.core.updateCompanion({ voice_enabled: !s.voice_enabled }) },
      { label: 'Taille', submenu: [size('s', 'Petit'), size('m', 'Moyen'), size('l', 'Grand')] },
      { type: 'separator' },
      { label: 'Personnaliser…', click: () => this.openMain('settings') },
      { label: 'Ouvrir ELY', click: () => this.openMain() },
      { type: 'separator' },
      { label: 'Masquer Bunny', click: () => this.hide() },
      { label: 'Quitter ELY', click: () => this.quit() },
    ];
  }

  showMenu() {
    if (this.alive) Menu.buildFromTemplate(this.menuTemplate()).popup({ window: this.win });
  }

  syncTray(wanted) {
    if (!wanted) {
      if (this.tray) this.tray.destroy();
      this.tray = null;
      return;
    }
    try {
      if (!this.tray) {
        const image = nativeImage.createFromPath(this.icon).resize({ width: process.platform === 'darwin' ? 18 : 32 });
        this.tray = new Tray(image);
        this.tray.on('click', () => this.openChat());
      }
      this.tray.setToolTip(`${this.settings.name} — ELY`);
      this.tray.setContextMenu(Menu.buildFromTemplate(this.menuTemplate()));
    } catch {
      this.tray = null; // certains bureaux Linux n'ont pas de zone de notification
    }
  }

  syncShortcut(wanted) {
    if (wanted === this.shortcutOn) return;
    if (wanted) this.shortcutOn = globalShortcut.register(SHORTCUT, () => this.openChat());
    else {
      globalShortcut.unregister(SHORTCUT);
      this.shortcutOn = false;
    }
  }
}

module.exports = { CompanionWindow, SHORTCUT };
