'use strict';
// Dialogue avec Ollama, le moteur qui exécute les modèles sur la machine.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const hardware = require('./hardware');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,150}(:[A-Za-z0-9._-]{1,80})?$/;

class EngineError extends Error {}

/** Les modèles « cloud » d'Ollama s'exécutent sur des serveurs distants : ELY les écarte. */
function isCloud(name) {
  const tag = name.includes(':') ? name.slice(name.lastIndexOf(':') + 1) : '';
  return tag === 'cloud' || tag.endsWith('-cloud');
}

function checkName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name.includes('..')) {
    throw new EngineError('Nom de modèle non valide.');
  }
  if (isCloud(name)) {
    throw new EngineError('ELY n\u2019installe que des modèles locaux (pas de modèle « cloud »).');
  }
  return name;
}

class Ollama {
  constructor(base) {
    this.base = (base || process.env.ELY_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.process = null;
    this.kind = 'ollama';
    this.name = 'Ollama';
    this.processNames = ['ollama'];
  }

  checkModel(name) {
    return checkName(name);
  }

  /** Ouvre une requête. Les appels locaux ne passent jamais par un proxy (fetch de Node n'en utilise pas). */
  async open(route, body, { method, timeout = 30000, signal } = {}) {
    const signals = [AbortSignal.timeout(timeout)];
    if (signal) signals.push(signal);
    let response;
    try {
      response = await fetch(this.base + route, {
        method: method || (body === undefined ? 'GET' : 'POST'),
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any(signals),
      });
    } catch (err) {
      if (signal && signal.aborted) throw err;
      const reason = (err && err.cause && err.cause.code) || (err && err.name === 'TimeoutError' ? 'délai dépassé' : err && err.message);
      throw new EngineError(`Le moteur Ollama ne répond pas (${reason}).`);
    }
    if (!response.ok) {
      let message = '';
      try {
        message = (await response.json()).error || '';
      } catch { /* pas de détail */ }
      throw new EngineError(message || `Erreur du moteur (${response.status}).`);
    }
    return response;
  }

  async json(route, body, options) {
    const response = await this.open(route, body, options);
    const raw = await response.text();
    return raw.trim() ? JSON.parse(raw) : {};
  }

  /** Flux de lignes JSON. L'itération s'arrête proprement si `signal` est annulé. */
  async* stream(route, body, { timeout = 900000, signal } = {}) {
    const response = await this.open(route, body, { timeout, signal });
    const decoder = new TextDecoder();
    let pending = '';
    try {
      for await (const chunk of response.body) {
        pending += decoder.decode(chunk, { stream: true });
        let cut;
        while ((cut = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, cut).trim();
          pending = pending.slice(cut + 1);
          if (!line) continue;
          const item = JSON.parse(line);
          if (item.error) throw new EngineError(item.error);
          yield item;
        }
      }
      if (pending.trim()) {
        const item = JSON.parse(pending);
        if (item.error) throw new EngineError(item.error);
        yield item;
      }
    } catch (err) {
      if (err instanceof EngineError || (signal && signal.aborted)) throw err;
      throw new EngineError(`Connexion au moteur interrompue (${err.message}).`);
    }
  }

  // ------------------------------------------------------------ état
  async version() {
    try {
      return (await this.json('/api/version', undefined, { timeout: 2000 })).version || '?';
    } catch {
      return null;
    }
  }

  async installedModels() {
    const data = await this.json('/api/tags');
    const models = [];
    for (const item of data.models || []) {
      const name = item.model || item.name || '';
      if (!name || isCloud(name) || item.remote_host || item.remote_model) continue;
      models.push({ name, size_gb: Math.round((item.size || 0) / 1e8) / 10, size_bytes: item.size || 0, digest: item.digest || '' });
    }
    return models;
  }

  async capabilities(name) {
    return (await this.json('/api/show', { model: name })).capabilities || [];
  }

  async running() {
    return (await this.json('/api/ps')).models || [];
  }

  async remove(name) {
    await this.json('/api/delete', { model: checkName(name) }, { method: 'DELETE' });
  }

  /** Décharge un modèle de la mémoire sans le supprimer. */
  async unload(name) {
    await this.json('/api/generate', { model: name, keep_alive: 0 });
  }

  pull(name, signal) {
    return this.stream('/api/pull', { model: checkName(name), stream: true }, { timeout: 6 * 3600 * 1000, signal });
  }

  /** Crée un modèle Ollama à partir d'un Modelfile local (import GGUF ou modèle + ADAPTER LoRA). */
  createFromModelfile(tag, lines, { signal, onProgress = () => {} } = {}) {
    const cleanTag = checkName(tag);
    const binary = this.findBinary();
    if (!binary) return Promise.reject(new EngineError('Le programme Ollama est introuvable pour importer ce fichier.'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-modelfile-'));
    const file = path.join(dir, 'Modelfile');
    fs.writeFileSync(file, Array.isArray(lines) ? lines.join('\n') : String(lines), 'utf8');
    return new Promise((resolve, reject) => {
      const child = spawn(binary, ['create', cleanTag, '-f', file], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, OLLAMA_HOST: this.base },
      });
      let lastLine = '';
      let errors = '';
      let done = false;
      const finish = (err) => {
        if (done) return;
        done = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nettoyé */ }
        if (err) reject(err);
        else resolve(cleanTag);
      };
      const onAbort = () => {
        try { child.kill('SIGKILL'); } catch { /* arrêté */ }
        finish(new EngineError('Import annulé.'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const handleChunk = (chunk, isErr) => {
        const text = chunk.toString('utf8').replace(/\r/g, '\n');
        for (const raw of text.split('\n')) {
          const line = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
          if (!line) continue;
          lastLine = line;
          if (isErr) errors = (errors + '\n' + line).slice(-1500);
          onProgress(line);
        }
      };
      child.stdout.on('data', (c) => handleChunk(c, false));
      child.stderr.on('data', (c) => handleChunk(c, true));
      child.on('error', (err) => finish(new EngineError(`Import impossible : ${err.message}`)));
      child.on('close', (code) => {
        if (code === 0) return finish();
        finish(new EngineError(lastLine || errors.trim().split('\n').pop() || `Import échoué (code ${code}).`));
      });
    });
  }

  chatStream(payload, signal) {
    return this.stream('/api/chat', { ...payload, stream: true }, { signal });
  }

  chat(payload, signal) {
    return this.json('/api/chat', { ...payload, stream: false }, { timeout: 900000, signal });
  }

  // ------------------------------------------------------------ installation et démarrage
  findBinary() {
    const names = process.platform === 'win32' ? ['ollama.exe', 'ollama.cmd', 'ollama.bat'] : ['ollama'];
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!dir) continue;
      for (const name of names) {
        const file = path.join(dir, name);
        if (isFile(file)) return file;
      }
    }
    const candidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
      '/Applications/Ollama.app/Contents/Resources/ollama',
      '/opt/homebrew/bin/ollama',
      '/usr/local/bin/ollama',
      '/usr/bin/ollama',
      path.join(os.homedir(), '.local', 'bin', 'ollama'),
    ];
    return candidates.find((file) => path.isAbsolute(file) && isFile(file)) || null;
  }

  /** Vrai si ce processus d'ELY a lancé le moteur (donc peut l'arrêter). */
  get owned() {
    return !!(this.process && this.process.exitCode === null && !this.process.killed);
  }

  start() {
    const binary = this.findBinary();
    if (!binary) throw new EngineError('Ollama n\u2019est pas installé.');
    const child = spawn(binary, ['serve'], { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
    child.on('error', () => { /* signalé par l'état « moteur absent » */ });
    this.process = child;
  }

  async stop() {
    const child = this.process;
    this.process = null;
    if (!child || child.exitCode !== null) return;
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
      } else {
        process.kill(-child.pid, 'SIGTERM');
      }
    } catch { /* déjà arrêté */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  /** Lance l'installation officielle. Renvoie le message à afficher. */
  install({ openExternal }) {
    const system = hardware.osName();
    if (system === 'Windows' && this.whichWinget()) {
      const child = spawn('cmd.exe', ['/c', 'start', '"Installation d\u2019Ollama"', 'winget', 'install', '-e', '--id', 'Ollama.Ollama'],
        // Sans cette option, Node échappe les guillemets du titre d'une façon que cmd.exe ne comprend pas.
        { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
      child.unref();
      return 'Installation lancée dans une nouvelle fenêtre. Suis ses instructions, puis reviens ici.';
    }
    openExternal('https://ollama.com/download');
    if (system === 'Linux') {
      return 'Dans un terminal, exécute : curl -fsSL https://ollama.com/install.sh | sh puis reviens ici.';
    }
    return 'La page de téléchargement d\u2019Ollama s\u2019est ouverte. Installe-le puis reviens ici.';
  }

  whichWinget() {
    return (process.env.PATH || '').split(path.delimiter).some((dir) => dir && isFile(path.join(dir, 'winget.exe')))
      || isFile(path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'winget.exe'));
  }
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

module.exports = { Ollama, EngineError, checkName, isCloud };
