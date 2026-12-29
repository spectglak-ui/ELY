'use strict';
// Environnement Python isolé d'ELY (~/.ely/venv) pour installer et exécuter les librairies IA
// (sentence-transformers, PaddleOCR, spaCy, Diffusers, piper-tts…) sans toucher au Python global.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const config = require('./config');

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

/** Cherche un interpréteur Python 3 installé sur la machine. */
function findSystemPython() {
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
        if (/Python 3\./i.test(version)) return { command: cmd, args: prefix, version };
      }
    } catch { /* absent */ }
  }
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
  const sys = findSystemPython();
  if (!sys) throw new Error('Python 3 est requis pour ce module mais n\u2019a pas été trouvé sur ta machine.');
  onProgress(`Création de l\u2019environnement isolé ELY (${sys.version})…`);
  await runCommand(sys.command, [...sys.args, '-m', 'venv', venvDir()], { onProgress, signal, timeout: 120000 });
  if (!venvReady()) throw new Error('L\u2019environnement Python ELY n\u2019a pas pu être créé.');
  return venvPython();
}

async function installPackages(packages, { onProgress = () => {}, signal } = {}) {
  if (!Array.isArray(packages) || !packages.length) return;
  const py = await ensureVenv({ onProgress, signal });
  onProgress(`Installation des librairies : ${packages.join(', ')}…`);
  await runCommand(py, ['-m', 'pip', 'install', '--upgrade', ...packages], { onProgress, signal, timeout: 1800000 });
}

async function uninstallPackages(packages, { onProgress = () => {}, signal } = {}) {
  if (!venvReady() || !Array.isArray(packages) || !packages.length) return;
  await runCommand(venvPython(), ['-m', 'pip', 'uninstall', '-y', ...packages], { onProgress, signal, timeout: 180000 });
}

function listInstalledSync() {
  if (!venvReady()) return new Set();
  try {
    const res = spawnSync(venvPython(), ['-m', 'pip', 'list', '--format=json'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
    });
    if (res.status !== 0) return new Set();
    const list = JSON.parse(res.stdout || '[]');
    return new Set(list.map((item) => String(item.name || '').toLowerCase()));
  } catch {
    return new Set();
  }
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

module.exports = {
  venvDir,
  venvPython,
  venvReady,
  findSystemPython,
  ensureVenv,
  installPackages,
  uninstallPackages,
  listInstalledSync,
  status,
};
