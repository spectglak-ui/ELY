'use strict';
// Les outils de l'agent. La lecture est libre dans le dossier de travail ;
// toute écriture et toute commande dépendent de la politique d'autorisation.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_OUTPUT = 12000;
const SENSITIVE = ['write_file', 'edit_file', 'run_command'];

class ToolError extends Error {}

const str = (description) => ({ type: 'string', description });
const tool = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const DEFINITIONS = [
  tool('list_files', 'Liste les fichiers d\u2019un dossier du dossier de travail.', { path: str('Dossier relatif, \'.\' pour la racine') }, []),
  tool('read_file', 'Lit un fichier texte du dossier de travail.',
    { path: str('Chemin relatif du fichier'), offset: { type: 'integer', description: 'Position de départ, en caractères' } }, ['path']),
  tool('search_files', 'Cherche un texte dans les fichiers du dossier de travail.', { query: str('Texte à chercher') }, ['query']),
  tool('write_file', 'Crée ou remplace un fichier texte. L\u2019utilisateur peut devoir accepter.',
    { path: str('Chemin relatif du fichier'), content: str('Contenu complet') }, ['path', 'content']),
  tool('edit_file', 'Remplace un passage d\u2019un fichier existant. L\u2019utilisateur peut devoir accepter.',
    { path: str('Chemin relatif du fichier'), old_text: str('Passage exact à remplacer, présent une seule fois'), new_text: str('Nouveau passage') },
    ['path', 'old_text', 'new_text']),
  tool('run_command', 'Exécute une commande du système dans le dossier de travail. L\u2019utilisateur peut devoir accepter.',
    { command: str('Commande à exécuter') }, ['command']),
  tool('system_info', 'Donne les caractéristiques de cette machine.', {}, []),
  tool('current_time', 'Donne la date et l\u2019heure locales.', {}, []),
];

/** Chemin réel d'un chemin qui n'existe peut-être pas encore (les liens symboliques sont suivis). */
function realpathLoose(target, depth = 0) {
  target = path.resolve(target);
  try {
    return fs.realpathSync.native(target);
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
  }
  const parent = path.dirname(target);
  if (parent === target) return target;
  const realParent = realpathLoose(parent, depth + 1);
  const candidate = path.join(realParent, path.basename(target));
  try {
    if (fs.lstatSync(candidate).isSymbolicLink()) {
      if (depth > 40) throw new ToolError('Trop de liens symboliques.');
      return realpathLoose(path.resolve(realParent, fs.readlinkSync(candidate)), depth + 1);
    }
  } catch (err) {
    if (err instanceof ToolError) throw err;
    if (err.code !== 'ENOENT') throw err;
  }
  return candidate;
}

const fold = (p) => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);

class Workspace {
  constructor(root) {
    root = String(root || '');
    if (root === '~' || root.startsWith('~/') || root.startsWith('~\\')) root = path.join(os.homedir(), root.slice(1));
    fs.mkdirSync(root, { recursive: true });
    this.root = realpathLoose(root);
    if (path.dirname(this.root) === this.root) throw new ToolError('Le dossier de travail ne peut pas être la racine du disque.');
  }

  /** Chemin réel, en refusant tout ce qui sort du dossier de travail. */
  resolve(relative) {
    if (typeof relative !== 'string' || relative.includes('\0')) throw new ToolError('Chemin non valide.');
    const target = realpathLoose(path.resolve(this.root, relative || '.'));
    const rel = path.relative(fold(this.root), fold(target));
    const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (!inside) throw new ToolError('Accès refusé : ce chemin sort du dossier de travail.');
    return target;
  }

  relative(target) {
    return path.relative(this.root, target) || '.';
  }
}

function textOf(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new ToolError('Fichier introuvable.');
  }
  if (!stat.isFile()) throw new ToolError('Fichier introuvable.');
  if (stat.size > 5_000_000) throw new ToolError('Fichier trop volumineux (plus de 5 Mo).');
  const data = fs.readFileSync(file);
  if (data.subarray(0, 4096).includes(0)) throw new ToolError('Ce fichier n\u2019est pas un fichier texte.');
  return data.toString('utf8');
}

function required(args, key) {
  if (typeof args[key] !== 'string') throw new ToolError(`Paramètre manquant : ${key}.`);
  return args[key];
}

function listFiles(ws, args) {
  const folder = ws.resolve(args.path || '.');
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    throw new ToolError('Dossier introuvable.');
  }
  entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const lines = entries.slice(0, 200).map((entry) => {
    if (entry.isDirectory()) return entry.name + '/';
    try {
      return `${entry.name} (${fs.statSync(path.join(folder, entry.name)).size} octets)`;
    } catch {
      return entry.name;
    }
  });
  if (entries.length > 200) lines.push(`… ${entries.length - 200} autres éléments`);
  return lines.join('\n') || '(dossier vide)';
}

function readFile(ws, args) {
  const text = textOf(ws.resolve(required(args, 'path')));
  const offset = Math.max(0, parseInt(args.offset, 10) || 0);
  let part = text.slice(offset, offset + MAX_OUTPUT);
  if (offset + part.length < text.length) part += `\n… (suite avec offset=${offset + part.length})`;
  return part || '(vide)';
}

function searchFiles(ws, args) {
  const query = required(args, 'query').toLowerCase();
  if (!query) throw new ToolError('Texte à chercher vide.');
  const hits = [];
  const skip = new Set(['.git', 'node_modules', '__pycache__', '.venv']);
  const deadline = Date.now() + 15000;
  let seen = 0;
  const stopped = () => hits.concat(['(recherche interrompue : trop de résultats ou de fichiers)']).join('\n');
  const walk = (folder) => {
    let entries;
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue;
        const inner = walk(full);
        if (inner) return inner;
        continue;
      }
      seen += 1;
      if (seen > 3000 || Date.now() > deadline || hits.length >= 40) return stopped();
      const relative = path.relative(ws.root, full);
      let text;
      try {
        const real = ws.resolve(relative);
        if (fs.statSync(real).size > 1_000_000) continue;
        text = textOf(real);
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(query)) {
          hits.push(`${relative}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
          if (hits.length >= 40) break;
        }
      }
    }
    return null;
  };
  const early = walk(ws.root);
  return early || hits.join('\n') || 'Aucun résultat.';
}

function writeFile(ws, args) {
  const target = ws.resolve(required(args, 'path'));
  const content = required(args, 'content');
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) throw new ToolError('Ce chemin désigne un dossier.');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return `Fichier enregistré : ${ws.relative(target)} (${content.length} caractères).`;
}

function countOf(text, part) {
  if (!part) return 0;
  let count = 0;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length)) count += 1;
  return count;
}

function editFile(ws, args) {
  const target = ws.resolve(required(args, 'path'));
  const oldText = required(args, 'old_text');
  const newText = required(args, 'new_text');
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) throw new ToolError('Fichier introuvable.');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(target));
  } catch {
    throw new ToolError('Fichier non UTF-8 : modification refusée pour ne pas l\u2019abîmer.');
  }
  const count = countOf(text, oldText);
  if (count !== 1) throw new ToolError(`Le passage à remplacer doit apparaître une seule fois (trouvé ${count} fois).`);
  const at = text.indexOf(oldText);
  fs.writeFileSync(target, text.slice(0, at) + newText + text.slice(at + oldText.length), 'utf8');
  return `Fichier modifié : ${ws.relative(target)}.`;
}

function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch { /* déjà terminé */ }
}

function runCommand(ws, args, { cancelled = () => false, timeout = 60000 } = {}) {
  const command = required(args, 'command');
  // Sous Windows, on force l'UTF-8 pour que les accents de la sortie soient lisibles.
  const line = process.platform === 'win32' ? 'chcp 65001>nul & ' + command : command;
  return new Promise((resolve) => {
    const child = spawn(line, {
      shell: true, cwd: ws.root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      detached: process.platform !== 'win32',
    });
    let output = '';
    let note = '';
    const collect = (chunk) => {
      output += chunk.toString('utf8');
      if (output.length > MAX_OUTPUT * 4) output = output.slice(-MAX_OUTPUT * 2);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const finish = (code) => {
      clearInterval(poll);
      clearTimeout(timer);
      const text = output.length > MAX_OUTPUT ? output.slice(-MAX_OUTPUT) : output;
      resolve(`Code de sortie : ${code}\n${text || '(aucune sortie)'}${note}`);
    };
    const timer = setTimeout(() => {
      note = `\n(arrêtée après ${Math.round(timeout / 1000)} s)`;
      killTree(child);
    }, timeout);
    const poll = setInterval(() => {
      if (cancelled() && !note) {
        note = '\n(commande arrêtée)';
        killTree(child);
      }
    }, 100);
    child.on('error', (err) => {
      note = `\n(${err.message})`;
      finish(null);
    });
    child.on('close', (code) => finish(code === null ? 'interrompu' : code));
  });
}

function timeString() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
}

async function execute(name, args, ws, hardwareInfo, options = {}) {
  args = args && typeof args === 'object' ? args : {};
  try {
    if (name === 'system_info') return JSON.stringify(hardwareInfo || {});
    if (name === 'current_time') return timeString();
    if (name === 'run_command') return await runCommand(ws, args, options);
    const handler = { list_files: listFiles, read_file: readFile, search_files: searchFiles, write_file: writeFile, edit_file: editFile }[name];
    if (!handler) return `Erreur : outil inconnu « ${name} ».`;
    return handler(ws, args);
  } catch (err) {
    return `Erreur : ${err instanceof ToolError ? err.message : (err.code ? `${err.code} ${err.message}` : err.message)}`;
  }
}

module.exports = { DEFINITIONS, SENSITIVE, Workspace, ToolError, execute, runCommand, realpathLoose };
