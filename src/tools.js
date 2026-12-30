'use strict';
// Les outils de l'agent. La lecture est libre dans le dossier de travail et les dossiers autorisés ;
// ailleurs elle demande un accord. Toute écriture, commande ou ouverture dépend de la politique d'autorisation.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('./config');
const documents = require('./documents');
const launch = require('./launch');

const MAX_OUTPUT = 12000;
const MAX_TEXT = 50_000_000;    // fichier texte lu par morceaux
const MAX_SEARCHED = 5_000_000; // au-delà, un fichier n'est pas fouillé par search_files
const PAGE_ENTRIES = 200;
const SENSITIVE = ['write_file', 'edit_file', 'run_command', 'open_item'];
const FILE_TOOLS = ['list_files', 'read_file', 'search_files', 'find_files', 'write_file', 'edit_file'];
// Dossiers techniques que les recherches ignorent.
const SKIPPED = new Set(['.git', 'node_modules', '__pycache__', '.venv', '$recycle.bin', 'system volume information']);
const SYSTEM_ROOTS = process.platform === 'linux' ? ['/proc', '/sys', '/dev'] : [];
const isSystem = (p) => SYSTEM_ROOTS.some((root) => contains(root, p));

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

/** Les outils proposés à Bunny. DEFINITIONS reste la liste de base : le test des modèles (/100) s'en sert. */
function agentDefinitions() {
  const path_ = str('Chemin relatif au dossier de travail, ou chemin complet');
  const id = { type: 'integer', description: 'Numéro donné au lancement' };
  const base = Object.fromEntries(DEFINITIONS.map((d) => [d.function.name, d]));
  return [
    tool('list_files', 'Liste le contenu d\u2019un dossier.',
      { path: str('Dossier : relatif au dossier de travail (\'.\' pour sa racine), ou chemin complet'), offset: { type: 'integer', description: 'Pour la suite d\u2019une longue liste' } }, []),
    tool('read_file', 'Lit un fichier : texte, PDF, Word (.docx) ou Excel (.xlsx).',
      { path: path_, offset: { type: 'integer', description: 'Position de départ en caractères ; négative : à partir de la fin' } }, ['path']),
    tool('search_files', 'Cherche un texte dans les fichiers texte du dossier de travail et des dossiers autorisés, ou du dossier indiqué.',
      { query: str('Texte à chercher'), path: str('Dossier où chercher (facultatif)') }, ['query']),
    tool('find_files', 'Cherche des fichiers et des dossiers par leur nom, dans le dossier de travail et les dossiers autorisés, ou le dossier indiqué.',
      { name: str('Nom ou partie du nom ; * et ? acceptés'), path: str('Dossier où chercher (facultatif)') }, ['name']),
    tool('write_file', 'Crée ou remplace un fichier texte. L\u2019utilisateur peut devoir accepter.',
      { path: path_, content: str('Contenu complet') }, ['path', 'content']),
    tool('edit_file', 'Remplace un passage d\u2019un fichier texte existant. L\u2019utilisateur peut devoir accepter.',
      { path: path_, old_text: str('Passage exact à remplacer, présent une seule fois'), new_text: str('Nouveau passage') },
      ['path', 'old_text', 'new_text']),
    tool('run_command', 'Exécute une commande du système dans le dossier de travail. Coupée après timeout_s (60 s par défaut, max 300 s), sauf en arrière-plan. '
      + 'Pour ouvrir une application ou un fichier à l\u2019écran, utilise open_item. L\u2019utilisateur peut devoir accepter.',
    {
      command: str('Commande à exécuter'),
      background: { type: 'boolean', description: 'true pour une commande longue (installation, serveur)' },
      timeout_s: { type: 'integer', description: 'Délai maximum en secondes avant coupure (10 à 300, défaut 60)' },
    }, ['command']),
    tool('check_command', 'Donne l\u2019état et la nouvelle sortie d\u2019une commande lancée en arrière-plan (peut attendre wait_seconds).',
      { id, wait_seconds: { type: 'integer', description: 'Attente max en secondes (0 à 25) avant de répondre si la commande tourne encore' } }, ['id']),
    tool('stop_command', 'Arrête une commande lancée en arrière-plan.', { id }, ['id']),
    tool('open_item', 'Ouvre à l\u2019écran une application, un fichier, un dossier ou une adresse web ; cela reste ouvert. L\u2019utilisateur peut devoir accepter.',
      {
        target: str('Nom d\u2019application (notepad, chrome, excel…), chemin d\u2019un fichier ou d\u2019un dossier, ou adresse http(s)'),
        args: { type: 'array', items: { type: 'string' }, description: 'Arguments de l\u2019application (facultatif)' },
      }, ['target']),
    base.system_info,
    base.current_time,
  ];
}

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

/** Vrai si `child` est `parent` lui-même ou se trouve dedans. */
function contains(parent, child) {
  const rel = path.relative(fold(parent), fold(child));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

const expandHome = (p) => (p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? path.join(os.homedir(), p.slice(1)) : p);
const isNetwork = (p) => process.platform === 'win32' && /^[\\/]{2}/.test(p);
const dataFolder = () => realpathLoose(config.dataDir());

/** Vrai pour un disque entier, le dossier personnel ou un dossier qui le contient. */
function isBroad(folder) {
  return path.dirname(folder) === folder || contains(folder, realpathLoose(os.homedir()));
}

/** Vérifie un dossier que l'utilisateur ajoute aux dossiers autorisés. Renvoie son chemin réel. */
function checkFolder(input, write) {
  const wanted = expandHome(String(input || ''));
  if (!wanted || !path.isAbsolute(wanted)) throw new ToolError('Chemin de dossier non valide.');
  let real = null;
  try {
    real = realpathLoose(wanted);
    if (!fs.statSync(real).isDirectory()) real = null;
  } catch {
    real = null;
  }
  if (!real) throw new ToolError('Dossier introuvable.');
  if (contains(dataFolder(), real)) throw new ToolError('Les réglages d\u2019ELY sont protégés.');
  if (write && isBroad(real)) throw new ToolError('Un disque entier ou ton dossier personnel ne peuvent être ajoutés qu\u2019en lecture seule.');
  return real;
}

class Workspace {
  /** `folders` : dossiers autorisés en plus, [{ path, write }]. Ceux qui n'existent plus sont ignorés. */
  constructor(root, folders = []) {
    root = expandHome(String(root || ''));
    fs.mkdirSync(root, { recursive: true });
    this.root = realpathLoose(root);
    if (path.dirname(this.root) === this.root) throw new ToolError('Le dossier de travail ne peut pas être la racine du disque.');
    // « Vider l'atelier » déplace tout le contenu : un dossier trop large mettrait en danger tes documents.
    if (contains(this.root, realpathLoose(os.homedir()))) {
      throw new ToolError('Le dossier de travail ne peut pas être ton dossier personnel (ni un dossier qui le contient). Choisis un sous-dossier.');
    }
    const data = dataFolder();
    if (contains(this.root, data) || contains(data, this.root)) {
      throw new ToolError('Le dossier de travail ne peut pas contenir les réglages d\u2019ELY, ni s\u2019y trouver.');
    }
    this.folders = [];
    for (const folder of folders) {
      try {
        this.folders.push({ root: checkFolder(folder.path, !!folder.write), write: !!folder.write });
      } catch { /* dossier disparu (clé USB, disque réseau) */ }
    }
  }

  /**
   * Chemin réel demandé par Bunny, et sa zone : 'atelier', 'folder' (dossier autorisé) ou 'outside'.
   * Les réglages d'ELY, qui contiennent les clés, sont toujours refusés.
   */
  locate(input, { write = false } = {}) {
    if (typeof input !== 'string' || input.includes('\0')) throw new ToolError('Chemin non valide.');
    const wanted = path.resolve(this.root, expandHome(input || '.'));
    const roots = [this.root, ...this.folders.map((folder) => folder.root)];
    // Un chemin réseau contacte un autre ordinateur : seulement dans un dossier que tu as ajouté.
    const network = (p) => isNetwork(p) && !roots.some((root) => contains(root, p));
    const refused = 'Chemin réseau refusé : il faut d\u2019abord ajouter ce dossier aux dossiers autorisés.';
    if (process.platform === 'win32') {
      // « fichier:flux » désigne un flux caché de Windows.
      if (wanted.slice(path.parse(wanted).root.length).includes(':')) throw new ToolError('Chemin non valide.');
      if (network(wanted)) throw new ToolError(refused);
    }
    const target = realpathLoose(wanted);
    if (network(target)) throw new ToolError(refused);
    if (contains(dataFolder(), target)) throw new ToolError('Accès refusé : les réglages d\u2019ELY (et tes clés) sont protégés.');
    if (isSystem(target)) throw new ToolError('Accès refusé : dossier du système.');
    let zone = 'outside';
    let writable = false;
    if (contains(this.root, target)) {
      zone = 'atelier';
      writable = true;
    } else {
      // Le dossier autorisé le plus précis décide des droits.
      const folder = this.folders.filter((f) => contains(f.root, target)).sort((a, b) => b.root.length - a.root.length)[0];
      if (folder) {
        zone = 'folder';
        writable = folder.write;
      }
    }
    if (write && !writable) {
      throw new ToolError(zone === 'folder' ? 'Accès refusé : ce dossier est autorisé en lecture seule.'
        : 'Accès refusé : ce chemin sort du dossier de travail. L\u2019utilisateur peut ajouter le dossier en modification dans Réglages → Fichiers et commandes.');
    }
    return { target, zone, writable };
  }

  /** Chemin réel dans l'atelier seulement (outils ajoutés par l'utilisateur). */
  resolve(relative) {
    if (typeof relative !== 'string' || relative.includes('\0')) throw new ToolError('Chemin non valide.');
    const target = realpathLoose(path.resolve(this.root, relative || '.'));
    if (!contains(this.root, target)) throw new ToolError('Accès refusé : ce chemin sort du dossier de travail.');
    return target;
  }

  /** L'atelier et les dossiers autorisés, sans ceux déjà compris dans un autre. */
  roots() {
    const all = [this.root, ...this.folders.map((folder) => folder.root)];
    return all.filter((root, i) => !all.some((other, j) => j !== i && contains(other, root) && (!contains(root, other) || j < i)));
  }

  relative(target) {
    return path.relative(this.root, target) || '.';
  }

  /** Relatif dans l'atelier, complet ailleurs : ce qu'il faut redonner à un outil. */
  display(target) {
    return contains(this.root, target) ? this.relative(target) : target;
  }
}

/**
 * Ce qu'un outil de fichiers va toucher, pour la demande d'accord. null si rien n'est à vérifier.
 * `content` : le contenu des fichiers sera lu ; `tree` : les sous-dossiers aussi.
 */
function access(name, args, ws) {
  if (!FILE_TOOLS.includes(name)) return null;
  if (name === 'write_file' || name === 'edit_file') return { ...ws.locate(required(args, 'path'), { write: true }), write: true };
  const searching = name === 'search_files' || name === 'find_files';
  if (searching && !args.path) return null; // atelier et dossiers autorisés seulement
  const located = ws.locate(name === 'read_file' ? required(args, 'path') : String(args.path || '.'));
  return { ...located, write: false, content: name === 'read_file' || name === 'search_files', tree: searching };
}

/** Vrai si un accord déjà donné dans la conversation couvre cette lecture. */
function granted(grants, wanted) {
  return grants.some((grant) => (grant.content || !wanted.content)
    && (grant.path === wanted.target ? grant.tree || !wanted.tree : grant.tree && contains(grant.path, wanted.target)));
}

/** Le chemin réel à lire : hors des dossiers autorisés, il faut qu'il ait été accepté (`approved`). */
function readable(ws, input, { approved } = {}) {
  const { target, zone } = ws.locate(input);
  if (zone === 'outside' && approved !== target) throw new ToolError('Accès refusé : ce chemin sort du dossier de travail.');
  return target;
}

async function textOf(file, options = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new ToolError('Fichier introuvable.');
  }
  if (!stat.isFile()) throw new ToolError('Fichier introuvable.');
  if (documents.kindOf(file)) return documents.extract(file, options);
  if (/\.(doc|xls|ppt)$/i.test(file)) throw new ToolError('Ancien format Office : il faut d\u2019abord l\u2019enregistrer en .docx ou .xlsx.');
  if (stat.size > MAX_TEXT) throw new ToolError('Fichier trop volumineux (plus de 50 Mo).');
  const text = documents.decodeText(fs.readFileSync(file));
  if (text === null) throw new ToolError('Ce fichier n\u2019est pas un fichier texte.');
  return text;
}

function required(args, key) {
  if (typeof args[key] !== 'string') throw new ToolError(`Paramètre manquant : ${key}.`);
  return args[key];
}

function listFiles(ws, args, options) {
  const folder = readable(ws, String(args.path || '.'), options);
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    throw new ToolError('Dossier introuvable.');
  }
  entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const from = Math.max(0, parseInt(args.offset, 10) || 0);
  const lines = entries.slice(from, from + PAGE_ENTRIES).map((entry) => {
    if (entry.isDirectory()) return entry.name + '/';
    try {
      return `${entry.name} (${fs.statSync(path.join(folder, entry.name)).size} octets)`;
    } catch {
      return entry.name;
    }
  });
  const rest = entries.length - from - PAGE_ENTRIES;
  if (rest > 0) lines.push(`… ${rest} autres éléments (suite avec offset=${from + PAGE_ENTRIES})`);
  return lines.join('\n') || '(dossier vide)';
}

async function readFile(ws, args, options) {
  const text = await textOf(readable(ws, required(args, 'path'), options), options);
  let offset = parseInt(args.offset, 10) || 0;
  offset = offset < 0 ? Math.max(0, text.length + offset) : offset;
  let part = text.slice(offset, offset + MAX_OUTPUT);
  if (offset + part.length < text.length) part += `\n… (suite avec offset=${offset + part.length})`;
  return part || '(vide)';
}

/**
 * Parcourt un dossier sans sortir de lui ni entrer dans les réglages d'ELY.
 * `visit(chemin, estUnDossier)` renvoie true pour arrêter.
 */
async function walk(root, state, visit) {
  const data = dataFolder();
  const home = realpathLoose(os.homedir());
  const inside = async (folder) => {
    let entries;
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (state.stopped()) return true;
      // On rend la main régulièrement : la fenêtre et le bouton Arrêter restent réactifs.
      if (Date.now() - state.pause > 30) {
        await new Promise((resume) => setImmediate(resume));
        state.pause = Date.now();
      }
      let full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        const name = entry.name.toLowerCase();
        // Les dossiers cachés des programmes, directement dans le dossier personnel, sont énormes.
        if (SKIPPED.has(name) || (folder === home && (name === 'appdata' || name === 'library')) || contains(data, full) || isSystem(full)) continue;
        if (visit(full, true) || await inside(full)) return true;
        continue;
      }
      // Un lien (ou une jonction Windows) n'est suivi que vers un fichier du dossier parcouru.
      if (entry.isSymbolicLink()) {
        try {
          full = fs.realpathSync.native(full);
          if (!fs.statSync(full).isFile()) continue;
        } catch {
          continue;
        }
        if (!contains(root, full) || contains(data, full) || isSystem(full)) continue;
      }
      state.seen += 1;
      if (visit(full, false)) return true;
    }
    return false;
  };
  if (fs.statSync(root).isFile()) return visit(root, false);
  return inside(root);
}

function walkState(maxFiles, cancelled = () => false) {
  const deadline = Date.now() + 20000;
  const state = { seen: 0, pause: Date.now(), interrupted: false };
  state.stopped = () => {
    if (state.seen >= maxFiles || Date.now() > deadline || cancelled()) state.interrupted = true;
    return state.interrupted;
  };
  return state;
}

const searchRoots = (ws, args, options) => (args.path ? [readable(ws, String(args.path), options)] : ws.roots());
const INTERRUPTED = '(recherche interrompue : trop de résultats ou de fichiers)';

async function searchFiles(ws, args, options = {}) {
  const query = required(args, 'query').toLowerCase();
  if (!query) throw new ToolError('Texte à chercher vide.');
  const hits = [];
  const state = walkState(20000, options.cancelled);
  const look = (file, directory) => {
    if (directory) return false;
    let text = null;
    try {
      const stat = fs.statSync(file);
      if (stat.isFile() && stat.size <= MAX_SEARCHED) text = documents.decodeText(fs.readFileSync(file));
    } catch { /* illisible */ }
    if (text === null) return false;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < 40; i++) {
      if (lines[i].toLowerCase().includes(query)) hits.push(`${ws.display(file)}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
    }
    if (hits.length >= 40) state.interrupted = true;
    return state.interrupted;
  };
  try {
    for (const root of searchRoots(ws, args, options)) if (await walk(root, state, look)) break;
  } catch (err) {
    if (err.code === 'ENOENT') throw new ToolError('Dossier introuvable.');
    throw err;
  }
  if (state.interrupted) return hits.concat([INTERRUPTED]).join('\n');
  return hits.join('\n') || 'Aucun résultat.';
}

const plain = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** « * » et « ? » comme dans un explorateur de fichiers, sans expression régulière (temps borné). */
function glob(pattern, text) {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p += 1;
      t += 1;
    } else if (pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (pattern[p] === '*') p += 1;
  return p === pattern.length;
}

async function findFiles(ws, args, options = {}) {
  const wanted = plain(required(args, 'name').trim());
  if (!wanted || wanted.length > 100) throw new ToolError('Nom à chercher vide ou trop long.');
  const matches = /[*?]/.test(wanted) ? (name) => glob(wanted, plain(name)) : (name) => plain(name).includes(wanted);
  const hits = [];
  const state = walkState(200000, options.cancelled);
  const look = (file, directory) => {
    if (matches(path.basename(file))) {
      let size = '';
      try {
        if (!directory) size = ` (${fs.statSync(file).size} octets)`;
      } catch { /* disparu */ }
      hits.push(ws.display(file) + (directory ? path.sep : size));
      if (hits.length >= 100) state.interrupted = true;
    }
    return state.interrupted;
  };
  try {
    for (const root of searchRoots(ws, args, options)) if (await walk(root, state, look)) break;
  } catch (err) {
    if (err.code === 'ENOENT') throw new ToolError('Dossier introuvable.');
    throw err;
  }
  if (state.interrupted) return hits.concat([INTERRUPTED]).join('\n');
  return hits.join('\n') || 'Aucun résultat.';
}

function writeFile(ws, args) {
  const { target } = ws.locate(required(args, 'path'), { write: true });
  const content = required(args, 'content');
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) throw new ToolError('Ce chemin désigne un dossier.');
  // Écrire dans un tube nommé figerait ELY en attendant un lecteur.
  if (fs.existsSync(target) && !fs.statSync(target).isFile()) throw new ToolError('Ce chemin ne désigne pas un fichier.');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return `Fichier enregistré : ${ws.display(target)} (${content.length} caractères).`;
}

function countOf(text, part) {
  if (!part) return 0;
  let count = 0;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length)) count += 1;
  return count;
}

function editFile(ws, args) {
  const { target } = ws.locate(required(args, 'path'), { write: true });
  const oldText = required(args, 'old_text');
  const newText = required(args, 'new_text');
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) throw new ToolError('Fichier introuvable.');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(target));
  } catch {
    throw new ToolError('Fichier non UTF-8 : modification refusée pour ne pas l\u2019abîmer.');
  }
  let from = oldText;
  let to = newText;
  // Fichier Windows (CRLF) : les modèles écrivent des fins de ligne simples.
  if (!countOf(text, from) && text.includes('\r\n')) {
    from = oldText.replace(/\r?\n/g, '\r\n');
    to = newText.replace(/\r?\n/g, '\r\n');
  }
  const count = countOf(text, from);
  if (count !== 1) throw new ToolError(`Le passage à remplacer doit apparaître une seule fois (trouvé ${count} fois).`);
  const at = text.indexOf(from);
  fs.writeFileSync(target, text.slice(0, at) + to + text.slice(at + from.length), 'utf8');
  return `Fichier modifié : ${ws.display(target)}.`;
}

/** Arrête un processus et tous ceux qu'il a lancés. `sync` : ELY se ferme juste après. */
function killTree(child, { sync = false } = {}) {
  try {
    if (process.platform === 'win32') {
      (sync ? spawnSync : spawn)('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch { /* déjà terminé */ }
}

/** Attend la fin d'un processus : sortie limitée, délai maximal, arrêt à la demande. */
function collectProcess(child, { cancelled = () => false, timeout = 60000, hint = '' } = {}) {
  return new Promise((resolve) => {
    let output = '';
    let note = '';
    let done = false;
    let grace = null;
    const collect = (chunk) => {
      output += chunk;
      if (output.length > MAX_OUTPUT * 4) output = output.slice(-MAX_OUTPUT * 2);
    };
    // setEncoding recolle les accents coupés entre deux blocs.
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', collect);
    }
    const finish = (code) => {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      const text = (output.length > MAX_OUTPUT ? output.slice(-MAX_OUTPUT) : output).replace(/^\ufeff/, '');
      resolve({ ok: code === 0 && !note, text: `Code de sortie : ${code}\n${text || '(aucune sortie)'}${note}` });
    };
    const timer = setTimeout(() => {
      note = `\n(arrêtée après ${Math.round(timeout / 1000)} s)${hint}`;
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
    // Un processus détaché peut garder la sortie ouverte : on ne l'attend pas indéfiniment.
    child.on('exit', (code) => {
      grace = setTimeout(() => {
        killTree(child);
        finish(code === null ? 'interrompu' : code);
      }, 500);
    });
  });
}

/** Lance un programme dans le dossier de travail. Sans `shell`, les arguments ne sont jamais interprétés. */
function spawnIn(ws, program, argv, { shell = false, env } = {}) {
  return spawn(program, argv, {
    shell, env, cwd: ws.root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    detached: process.platform !== 'win32',
  });
}

/**
 * La commande est passée par une variable d'environnement : aucun guillemet à échapper.
 * Le script ne contient pas de guillemets doubles (ligne de commande Windows).
 */
const POWERSHELL_SCRIPT = [
  "$ProgressPreference='SilentlyContinue'",
  'try { [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false; $OutputEncoding=[Console]::OutputEncoding } catch {}',
  '$__ely=$env:ELY_COMMAND',
  '$env:ELY_COMMAND=$null',
  '$global:__elyOk=$true',
  "try { & ([ScriptBlock]::Create($__ely + [Environment]::NewLine + '$global:__elyOk=$?')) } catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }",
  'if ($LASTEXITCODE) { exit $LASTEXITCODE }',
  'if (-not $global:__elyOk) { exit 1 }',
].join('; ');

const powershellPath = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** Lance une ligne de commande dans le terminal choisi : sh, ou sous Windows PowerShell ou cmd. */
function spawnShell(ws, command, shell) {
  if (process.platform !== 'win32') return spawnIn(ws, command, [], { shell: true });
  // cmd cherche d'abord les programmes dans le dossier courant : on l'en empêche,
  // sinon un « chcp.bat » déposé dans l'atelier s'exécuterait.
  const env = { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' };
  if (shell === 'cmd') {
    // On force l'UTF-8 pour que les accents de la sortie soient lisibles.
    return spawnIn(ws, '"%SystemRoot%\\System32\\chcp.com" 65001>nul & ' + command, [], { shell: true, env });
  }
  return spawnIn(ws, powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_SCRIPT], { env: { ...env, ELY_COMMAND: command } });
}

async function runShell(ws, args, options = {}) {
  const command = required(args, 'command');
  if (command.length > 30000) throw new ToolError('Commande trop longue.');
  if (args.background === true || args.background === 'true') {
    if (!options.jobs) throw new ToolError('Les commandes en arrière-plan ne sont pas disponibles ici.');
    return options.jobs.start(ws, command, options.shell);
  }
  const timeoutS = args.timeout_s !== undefined ? Math.min(300, Math.max(10, Math.round(Number(args.timeout_s) || 60))) : null;
  const timeout = timeoutS ? timeoutS * 1000 : options.timeout;
  return collectProcess(spawnShell(ws, command, options.shell), {
    ...options,
    ...(timeout ? { timeout } : {}),
    hint: options.jobs ? ' Pour une commande longue, relance avec « background: true » ou « timeout_s » (jusqu\u2019à 300 s).' : '',
  });
}

async function runCommand(ws, args, options) {
  return (await runShell(ws, args, options)).text;
}

function timeString() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
}

/** Exécute un outil intégré. `ok` dit s'il a réussi, sans avoir à deviner d'après le texte. */
async function executeDetailed(name, args, ws, hardwareInfo, options = {}) {
  args = args && typeof args === 'object' ? args : {};
  try {
    if (name === 'system_info') return { ok: true, text: JSON.stringify(hardwareInfo || {}) };
    if (name === 'current_time') return { ok: true, text: timeString() };
    if (name === 'run_command') return await runShell(ws, args, options);
    if (name === 'check_command' || name === 'stop_command') {
      if (!options.jobs) return { ok: false, text: 'Erreur : aucune commande en arrière-plan ici.' };
      if (name === 'stop_command') return options.jobs.stop(args.id);
      const waitS = Math.min(25, Math.max(0, Math.round(Number(args.wait_seconds) || 0)));
      if (waitS > 0) {
        const deadline = Date.now() + waitS * 1000;
        while (Date.now() < deadline && !(options.cancelled && options.cancelled())) {
          const job = options.jobs.find(args.id);
          if (!job || !job.running) break;
          await new Promise((r) => setTimeout(r, 350));
        }
      }
      return options.jobs.check(args.id);
    }
    // La demande déjà préparée (celle qui a été montrée) est exécutée telle quelle.
    if (name === 'open_item') return { ok: true, text: await launch.run(options.prepared || launch.prepare(args, ws)) };
    const handler = {
      list_files: listFiles, read_file: readFile, search_files: searchFiles, find_files: findFiles, write_file: writeFile, edit_file: editFile,
    }[name];
    if (!handler) return { ok: false, text: `Erreur : outil inconnu « ${name} ».` };
    return { ok: true, text: await handler(ws, args, options) };
  } catch (err) {
    const known = err instanceof ToolError || err instanceof documents.DocumentError;
    return { ok: false, text: `Erreur : ${!known && err.code ? `${err.code} ${err.message}` : err.message}` };
  }
}

async function execute(name, args, ws, hardwareInfo, options) {
  return (await executeDetailed(name, args, ws, hardwareInfo, options)).text;
}

module.exports = {
  DEFINITIONS, SENSITIVE, FILE_TOOLS, POWERSHELL_SCRIPT, Workspace, ToolError, agentDefinitions, access, granted, checkFolder, isBroad, glob,
  execute, executeDetailed, runCommand, collectProcess, spawnIn, spawnShell, killTree, realpathLoose, contains,
};
