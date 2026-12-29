'use strict';
// « Ouvrir » : une application, un fichier, un dossier ou une adresse web. Ce qui est ouvert reste ouvert.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_ARGS = 30;
const WAIT = 20000;
const SCHEME = /^[a-z][a-z0-9+.-]+:/i; // « C:\ » (une seule lettre) n'est pas une adresse
const RUNNABLE = new Set(['', '.sh', '.appimage', '.run', '.bin']);

/** Script PowerShell sans guillemets doubles : la cible et les arguments passent par l'environnement. */
const WINDOWS_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'try { $i = New-Object System.Diagnostics.ProcessStartInfo; $i.FileName = $env:ELY_TARGET; if ($env:ELY_ARGS) { $i.Arguments = $env:ELY_ARGS }; '
    + '$i.WorkingDirectory = $env:ELY_CWD; $i.UseShellExecute = $true; $env:ELY_TARGET = $null; $env:ELY_ARGS = $null; $env:ELY_CWD = $null; '
    + '[void][System.Diagnostics.Process]::Start($i) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
].join('; ');

function clean(value, label) {
  if (typeof value !== 'string' || value.length > 1000 || /[\0\r\n]/.test(value)) throw new Error(`${label} non valide.`);
  return value;
}

const shown = (arg) => (/^[\p{L}\p{N}_.,:/\\=@+-]+$/u.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`);

/**
 * Vérifie la demande avant l'accord : ce qui est affiché est exactement ce qui sera ouvert.
 * Renvoie { kind: 'app' | 'file' | 'folder' | 'url', target, args, url, display }.
 */
function prepare(input, ws) {
  const wanted = clean(input.target || '', 'Cible').trim();
  if (!wanted) throw new Error('Paramètre manquant : target.');
  let args = input.args === undefined || input.args === null || input.args === '' ? [] : input.args;
  if (!Array.isArray(args)) args = [args];
  if (args.length > MAX_ARGS) throw new Error('Trop d\u2019arguments.');
  args = args.map((arg) => clean(typeof arg === 'number' ? String(arg) : arg, 'Argument'));
  const listed = args.length ? `\narguments : ${args.map(shown).join(' ')}` : '';

  if (/^https?:\/\//i.test(wanted)) {
    let address;
    try {
      address = new URL(wanted);
    } catch {
      throw new Error('Adresse non valide.');
    }
    if (args.length) throw new Error('Une adresse s\u2019ouvre sans argument.');
    return { kind: 'url', target: address.href, args, url: true, display: `adresse : ${address.href}` };
  }
  if (SCHEME.test(wanted)) throw new Error('Seules les adresses http et https peuvent être ouvertes.');
  const url = args.some((arg) => /https?:\/\/|^www\./i.test(arg));

  const isPath = /[\\/]/.test(wanted) || wanted === '~' || wanted === '.' || wanted === '..';
  let found = null;
  try {
    const { target } = ws.locate(wanted);
    if (fs.existsSync(target)) found = target;
  } catch (err) {
    if (isPath) throw err;
  }
  if (found) {
    const folder = fs.statSync(found).isDirectory();
    const kind = folder ? 'folder' : 'file';
    return { kind, target: found, args, url, display: `${folder ? 'dossier' : 'fichier'} : ${found}${listed}` };
  }
  if (isPath) throw new Error('Fichier ou dossier introuvable.');
  if (wanted.startsWith('-') || /[*?"<>|:]/.test(wanted)) throw new Error('Nom d\u2019application non valide.');
  return { kind: 'app', target: wanted, args, url, display: `application : ${wanted}${listed}` };
}

/**
 * Une ligne d'arguments que les programmes Windows redécoupent à l'identique.
 * Une application nommée sans extension peut être un script .cmd : cmd y interprète & | < > ^.
 */
function windowsArguments(args) {
  const line = args.join(' ');
  // Un guillemet décale la protection pour cmd, et « %VAR:~…% » peut en fabriquer un.
  if ((line.includes('"') && /[&|<>^]/.test(line)) || /%[^%]*:~[^%]*%|%cmdcmdline/i.test(line)) {
    throw new Error('Arguments refusés : des guillemets mêlés à & | < > ^, ou une variable %…% découpée, pourraient lancer une autre commande.');
  }
  return args.map((arg) => {
    if (arg && !/[\s"&|<>^()]/.test(arg)) return arg;
    return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  }).join(' ');
}

/** Vrai si ce fichier est un programme à lancer (Linux et macOS), et non un document à ouvrir. */
function isProgram(file) {
  try {
    return !!(fs.statSync(file).mode & 0o111) && RUNNABLE.has(path.extname(file).toLowerCase());
  } catch {
    return false;
  }
}

/** Le programme à lancer pour ouvrir la demande. `wait` : il rend la main une fois la chose ouverte. */
function commandFor(request, platform = process.platform) {
  const { kind, target, args } = request;
  if (platform === 'win32') {
    const system = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    return {
      program: path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      argv: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT],
      env: { ELY_TARGET: target, ELY_ARGS: windowsArguments(args), ELY_CWD: kind === 'file' ? path.win32.dirname(target) : system },
      wait: true,
    };
  }
  const direct = { program: target, argv: args, wait: false };
  if (kind === 'file' && (isProgram(target))) return direct;
  if (kind === 'file' && args.length) throw new Error('Ce fichier n\u2019est pas un programme : il s\u2019ouvre sans argument.');
  if (platform === 'darwin') {
    if (kind === 'app') return { program: '/usr/bin/open', argv: ['-a', target, ...(args.length ? ['--args', ...args] : [])], wait: true };
    return { program: '/usr/bin/open', argv: [target, ...(args.length ? ['--args', ...args] : [])], wait: true };
  }
  if (kind === 'app') return direct;
  return { program: 'xdg-open', argv: [target], wait: true };
}

function start({ program, argv, env, wait }, cwd, request) {
  const full = { ...process.env, ...env };
  delete full.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const failed = (err) => reject(new Error(err.code === 'ENOENT'
      ? (program === 'xdg-open' ? 'xdg-open n\u2019est pas installé sur cette machine.' : `Application introuvable : ${request.target}.`)
      : err.message));
    let child;
    try {
      child = spawn(program, argv, { cwd, env: full, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'ignore', wait ? 'pipe' : 'ignore'] });
    } catch (err) {
      failed(err);
      return;
    }
    let errors = '';
    let timer = null;
    const done = (code) => {
      clearTimeout(timer);
      // L'application garde sa vie : ELY ne l'attend pas et ne la ferme jamais.
      child.unref();
      if (child.stderr) child.stderr.destroy();
      if (code) reject(new Error(errors.trim().slice(0, 500) || `Impossible d\u2019ouvrir (code ${code}).`));
      else resolve();
    };
    if (child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-2000); });
    }
    child.on('error', failed);
    child.on('exit', (code) => done(code));
    // Un lancement direct qui survit un instant est réussi ; un lanceur trop lent aussi.
    child.on('spawn', () => { timer = setTimeout(() => done(0), wait ? WAIT : 700); });
  });
}

/** Ouvre la demande préparée. */
async function run(request) {
  const cwd = request.kind === 'file' ? path.dirname(request.target) : os.homedir();
  await start(commandFor(request), cwd, request);
  const what = { app: 'Application lancée', file: 'Fichier ouvert', folder: 'Dossier ouvert', url: 'Adresse ouverte' }[request.kind];
  return `${what} : ${request.target}.`;
}

module.exports = { WINDOWS_SCRIPT, prepare, run, commandFor, windowsArguments };
