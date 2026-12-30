'use strict';
// Pont Node <-> binaire natif Rust (resources/native/ely-native.exe).
// Permet d'exécuter souris, clavier Unicode, lecture de fenêtre active, URI et mémoire système en <5 ms,
// avec repli transparent sur PowerShell si le binaire n'est pas présent.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

function binaryPath() {
  if (process.platform !== 'win32') return null;
  const target = path.join(__dirname, '..', 'resources', 'native', 'ely-native.exe');
  try {
    return fs.statSync(target).isFile() ? target : null;
  } catch {
    return null;
  }
}

class NativeBridge {
  constructor() {
    this.child = null;
    this.rl = null;
    this.pending = new Map();
    this.seq = 0;
  }

  available() {
    return !!binaryPath();
  }

  isRunning() {
    return !!(this.child && this.child.exitCode === null && !this.child.killed);
  }

  ensure() {
    if (this.isRunning()) return true;
    const bin = binaryPath();
    if (!bin) return false;
    const child = spawn(bin, [], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.child = child;
    child.unref();
    if (child.stdin && child.stdin.unref) child.stdin.unref();
    if (child.stdout && child.stdout.unref) child.stdout.unref();
    this.rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (this.pending.size === 0 && child.stdout && child.stdout.unref) child.stdout.unref();
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg);
      else entry.reject(new Error(msg.error || 'Erreur native Rust'));
    });
    const cleanup = (reason) => {
      if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
      if (this.child === child) this.child = null;
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };
    child.on('error', (err) => cleanup(`Pont natif arrêté (${err.message})`));
    child.on('close', () => cleanup('Pont natif fermé.'));
    return true;
  }

  call(task, params = {}, { timeout = 8000 } = {}) {
    if (!this.ensure()) return Promise.reject(new Error('Binaire natif indisponible.'));
    const id = ++this.seq;
    if (this.child && this.child.stdout && this.child.stdout.ref) this.child.stdout.ref();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.pending.size === 0 && this.child && this.child.stdout && this.child.stdout.unref) this.child.stdout.unref();
        reject(new Error(`Délai dépassé dans ely-native (${task}).`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify({ id, task, ...params })}\n`, 'utf8');
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  stop() {
    if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
    if (this.child && this.child.exitCode === null) {
      try { this.child.kill('SIGKILL'); } catch { /* ignoré */ }
    }
    this.child = null;
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
  }
}

const native = new NativeBridge();
module.exports = { NativeBridge, native, binaryPath };
