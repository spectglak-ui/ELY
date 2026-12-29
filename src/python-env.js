'use strict';
// Environnement Python isolé d'ELY (~/.ely/venv) pour installer et exécuter les librairies IA
// (sentence-transformers, PaddleOCR, spaCy, Diffusers, piper-tts…) sans toucher au Python global.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const config = require('./config');

let systemPythonCache = undefined; // undefined = pas encore cherché
let installedCache = null;         // { time, packages: Set<string> } | null
let installedPending = null;
const CACHE_TTL_MS = 60000;

function invalidateCache() {
  systemPythonCache = undefined;
  installedCache = null;
}

function venvDir() {
  return path.join(config.dataDir(), 'venv');
}

function venvPython() {
  const dir = venvDir();
  return process.platform === 'win32'
    ? path.join(dir, 'Scripts', 'python.exe')
    : path.join(dir, 'bin', 'python');
}

function venvReady() {
  try {
    return fs.statSync(venvPython()).isFile();
  } catch {
    return false;
  }
}

function runQuiet(cmd, args, timeout = 5000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: code, stdout: out, stderr: err });
    };
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return resolve({ status: -1, stdout: '', stderr: '' });
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignoré */ }
      finish(-1);
    }, timeout);
    child.stdout.on('data', (c) => { if (out.length < 200000) out += c.toString('utf8'); });
    child.stderr.on('data', (c) => { if (err.length < 20000) err += c.toString('utf8'); });
    child.on('error', () => finish(-1));
    child.on('close', (code) => finish(code ?? -1));
  });
}

/** Cherche un interpréteur Python 3 installé sur la machine (résultat mis en cache). */
function findSystemPython(force = false) {
  if (!force && systemPythonCache !== undefined) return systemPythonCache;
  const candidates = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [cmd, prefix] of candidates) {
    try {
      const res = spawnSync(cmd, [...prefix, '--version'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      });
      if (res.status === 0) {
        const version = `${res.stdout || ''} ${res.stderr || ''}`.trim();
        if (/Python 3\./i.test(version)) {
          systemPythonCache = { command: cmd, args: prefix, version };
          return systemPythonCache;
        }
      }
    } catch { /* absent */ }
  }
  systemPythonCache = null;
  return null;
}

async function findSystemPythonAsync(force = false) {
  if (!force && systemPythonCache !== undefined) return systemPythonCache;
  const candidates = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [cmd, prefix] of candidates) {
    const res = await runQuiet(cmd, [...prefix, '--version'], 4000);
    if (res.status === 0) {
      const version = `${res.stdout || ''} ${res.stderr || ''}`.trim();
      if (/Python 3\./i.test(version)) {
        systemPythonCache = { command: cmd, args: prefix, version };
        return systemPythonCache;
      }
    }
  }
  systemPythonCache = null;
  return null;
}

function runCommand(cmd, args, { onProgress = () => {}, signal, timeout = 900000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' },
    });
    let out = '';
    let err = '';
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(out);
    };
    const kill = (msg) => {
      try { child.kill('SIGKILL'); } catch { /* déjà arrêté */ }
      finish(new Error(msg));
    };
    const onAbort = () => kill('Installation annulée.');
    const timer = setTimeout(() => kill('Délai dépassé pendant l\u2019installation Python.'), timeout);
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const pushLines = (chunk, isErr) => {
      const text = chunk.toString('utf8');
      if (isErr) err = (err + text).slice(-4000);
      else out = (out + text).slice(-100000);
      for (const line of text.replace(/\r/g, '\n').split('\n')) {
        const clean = line.trim();
        if (clean) onProgress(clean.slice(0, 140));
      }
    };
    child.stdout.on('data', (c) => pushLines(c, false));
    child.stderr.on('data', (c) => pushLines(c, true));
    child.on('error', (e) => finish(new Error(`Impossible de lancer Python : ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return finish();
      const tail = err.trim().split('\n').pop() || `code ${code}`;
      finish(new Error(`Échec Python : ${tail.slice(0, 260)}`));
    });
  });
}

async function ensureVenv({ onProgress = () => {}, signal } = {}) {
  if (venvReady()) return venvPython();
  const sys = await findSystemPythonAsync();
  if (!sys) throw new Error('Python 3 est requis pour ce module mais n\u2019a pas été trouvé sur ta machine.');
  onProgress(`Création de l\u2019environnement isolé ELY (${sys.version})…`);
  await runCommand(sys.command, [...sys.args, '-m', 'venv', venvDir()], { onProgress, signal, timeout: 120000 });
  if (!venvReady()) throw new Error('L\u2019environnement Python ELY n\u2019a pas pu être créé.');
  invalidateCache();
  return venvPython();
}

async function installPackages(packages, { onProgress = () => {}, signal } = {}) {
  if (!Array.isArray(packages) || !packages.length) return;
  const py = await ensureVenv({ onProgress, signal });
  onProgress(`Installation des librairies : ${packages.join(', ')}…`);
  try {
    await runCommand(py, ['-m', 'pip', 'install', '--upgrade', ...packages], { onProgress, signal, timeout: 1800000 });
  } finally {
    installedCache = null;
  }
}

async function uninstallPackages(packages, { onProgress = () => {}, signal } = {}) {
  if (!venvReady() || !Array.isArray(packages) || !packages.length) return;
  try {
    await runCommand(venvPython(), ['-m', 'pip', 'uninstall', '-y', ...packages], { onProgress, signal, timeout: 180000 });
  } finally {
    installedCache = null;
  }
}

function listInstalledSync() {
  if (installedCache && Date.now() - installedCache.time < CACHE_TTL_MS) return installedCache.packages;
  if (!venvReady()) return new Set();
  try {
    const res = spawnSync(venvPython(), ['-m', 'pip', 'list', '--format=json'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
    });
    if (res.status !== 0) return new Set();
    const list = JSON.parse(res.stdout || '[]');
    const packages = new Set(list.map((item) => String(item.name || '').toLowerCase()));
    installedCache = { time: Date.now(), packages };
    return packages;
  } catch {
    return new Set();
  }
}

/** Liste les paquets installés dans le venv de façon asynchrone et mise en cache (ne bloque jamais l'interface). */
async function listInstalled(force = false) {
  if (!venvReady()) {
    installedCache = { time: Date.now(), packages: new Set() };
    return installedCache.packages;
  }
  if (!force && installedCache && Date.now() - installedCache.time < CACHE_TTL_MS) {
    return installedCache.packages;
  }
  if (installedPending) return installedPending;
  installedPending = (async () => {
    try {
      const res = await runQuiet(venvPython(), ['-m', 'pip', 'list', '--format=json'], 8000);
      if (res.status !== 0) return installedCache ? installedCache.packages : new Set();
      const list = JSON.parse(res.stdout || '[]');
      const packages = new Set(list.map((item) => String(item.name || '').toLowerCase()));
      installedCache = { time: Date.now(), packages };
      return packages;
    } catch {
      return installedCache ? installedCache.packages : new Set();
    } finally {
      installedPending = null;
    }
  })();
  return installedPending;
}

function status() {
  const sys = findSystemPython();
  return {
    system_python: sys ? sys.version : '',
    system_found: !!sys,
    venv_ready: venvReady(),
    venv_dir: venvDir(),
  };
}

async function statusAsync(force = false) {
  const sys = await findSystemPythonAsync(force);
  return {
    system_python: sys ? sys.version : '',
    system_found: !!sys,
    venv_ready: venvReady(),
    venv_dir: venvDir(),
  };
}

module.exports = {
  venvDir,
  venvPython,
  venvReady,
  findSystemPython,
  findSystemPythonAsync,
  ensureVenv,
  installPackages,
  uninstallPackages,
  listInstalledSync,
  listInstalled,
  invalidateCache,
  status,
  statusAsync,
};
