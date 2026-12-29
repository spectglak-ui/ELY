'use strict';
// Compétences et outils ajoutés par l'utilisateur, dans ~/.ely/extensions.
//   competences/<nom>.md : des consignes que Bunny charge quand il en a besoin ;
//   outils/<nom>.json    : un programme que Bunny peut lancer, avec des paramètres déclarés.
// Relus à chaque message : pas besoin de redémarrer ELY.
const fs = require('node:fs');
const path = require('node:path');

const config = require('./config');
const tools = require('./tools');
const web = require('./web');

const EXAMPLES = path.join(__dirname, 'exemples');
const SKILL_NAME = /^[\p{L}\p{N}_-]{1,40}$/u;
const TOOL_NAME = /^[a-z][a-z0-9_]{1,39}$/;
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const TYPES = { texte: 'string', nombre: 'number', booleen: 'boolean', chemin: 'string' };
const RESERVED = new Set([...tools.agentDefinitions().map((d) => d.function.name), ...web.NAMES, 'use_skill']);
const MAX_SKILL = 12000; // caractères : au-delà, un petit modèle n'a plus de place pour travailler
const MAX_SKILLS = 40;
const MAX_TOOLS = 20;

function ensureFolders() {
  const root = path.join(config.dataDir(), 'extensions');
  const folders = { root, skills: path.join(root, 'competences'), tools: path.join(root, 'outils') };
  for (const dir of Object.values(folders)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return folders;
}

const filesIn = (dir, ext) => fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith(ext) && !n.startsWith('.')).sort();
const readClean = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function parseSkill(file) {
  const text = readClean(file);
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text);
  const meta = {};
  for (const line of header ? header[1].split('\n') : []) {
    const cut = line.indexOf(':');
    if (cut > 0) meta[line.slice(0, cut).trim().toLowerCase()] = line.slice(cut + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  const name = meta.nom || meta.name || path.basename(file).replace(/\.md$/i, '');
  const description = (meta.description || '').slice(0, 300);
  const body = (header ? header[2] : text).trim();
  if (!SKILL_NAME.test(name)) throw new Error('Nom non valide : lettres, chiffres, « _ » ou « - », sans espace.');
  if (!description) throw new Error('Ajoute une ligne « description: … » entre deux lignes « --- » en tête du fichier.');
  if (!body) throw new Error('La compétence est vide.');
  if (body.length > MAX_SKILL) throw new Error(`Compétence trop longue (${body.length} caractères, maximum ${MAX_SKILL}).`);
  return { name, description, body };
}

/** Empêche qu'un argument choisi par le modèle soit exécuté comme du code. */
function checkCommand(command, parameters) {
  if (!Array.isArray(command) || !command.length || !command.every((part) => typeof part === 'string' && part)) {
    throw new Error('« commande » doit être une liste, par exemple ["python", "{dossier}/script.py", "{fichier}"].');
  }
  const used = (part) => [...part.matchAll(PLACEHOLDER)].map((m) => m[1]);
  command.forEach((part, i) => {
    for (const key of used(part)) {
      if (key === 'dossier' || (key === 'node' && i === 0 && part === '{node}')) continue;
      if (!Object.prototype.hasOwnProperty.call(parameters, key)) throw new Error(`« {${key}} » n\u2019est pas un paramètre déclaré.`);
    }
  });
  const first = command.findIndex((part) => used(part).some((key) => Object.prototype.hasOwnProperty.call(parameters, key)));
  if (first < 0) return;
  if (first === 0) throw new Error('Le nom du programme ne peut pas venir d\u2019un paramètre.');
  const program = command[0] === '{node}' ? 'node' : path.basename(command[0].replace(/\\/g, '/')).toLowerCase();
  const base = program.replace(/\.exe$/, '');
  if (/\.(cmd|bat)$/.test(program) || ['cmd', 'env', 'sudo', 'xargs', 'wsl'].includes(base)) {
    throw new Error(`« ${program} » réinterprète ses arguments : il ne peut pas recevoir de paramètre.`);
  }
  if (base === 'powershell' || base === 'pwsh') {
    const at = command.findIndex((part) => part.toLowerCase() === '-file');
    if (at < 0 || first <= at + 1) throw new Error('Avec PowerShell, les paramètres doivent suivre « -File script.ps1 ».');
  } else if (/^(sh|bash|zsh|dash|fish|ksh|node|deno|bun|py|python[\d.]*|perl|ruby|php)$/.test(base)) {
    if (first < 2 || command[1].startsWith('-')) {
      throw new Error(`Avec « ${base} », le script doit être le premier argument, avant les paramètres (pas de -c ni -e).`);
    }
  }
}

function parseTool(file) {
  let raw;
  try {
    raw = JSON.parse(readClean(file));
  } catch (err) {
    throw new Error(`JSON non valide : ${err.message}`);
  }
  const name = String((raw && raw.nom) || '');
  if (!TOOL_NAME.test(name)) throw new Error('« nom » : minuscules, chiffres et « _ » (2 à 40 caractères).');
  if (RESERVED.has(name)) throw new Error(`« ${name} » est déjà un outil d\u2019ELY.`);
  if (typeof raw.description !== 'string' || !raw.description.trim()) throw new Error('« description » manquante.');
  const parameters = {};
  for (const [key, spec] of Object.entries(raw.parametres || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key === 'dossier' || key === 'node') throw new Error(`Nom de paramètre non valide : ${key}.`);
    const type = (spec && spec.type) || 'texte';
    if (!Object.prototype.hasOwnProperty.call(TYPES, type)) throw new Error(`Type inconnu pour « ${key} » : texte, nombre, booleen ou chemin.`);
    parameters[key] = { type, description: String((spec && spec.description) || ''), required: !!(spec && spec.obligatoire) };
  }
  checkCommand(raw.commande, parameters);
  const delay = Number(raw.delai_s === undefined ? 60 : raw.delai_s);
  if (!Number.isFinite(delay) || delay < 1 || delay > 600) throw new Error('« delai_s » : entre 1 et 600 secondes.');
  return {
    name, description: raw.description.trim().slice(0, 500), parameters, command: raw.commande,
    timeout: delay * 1000, confirm: raw.accord !== false, folder: path.dirname(file),
  };
}

const quote = (part) => (/^[\p{L}\p{N}_.,:/\\=@+-]+$/u.test(part) ? part : `"${part.replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`);

function valueOf(key, spec, value, ws) {
  const text = String(value);
  if (text.includes('\0') || text.length > 8000) throw new Error(`Valeur non valide pour « ${key} ».`);
  if (spec.type === 'chemin') return ws.resolve(text); // reste dans le dossier de travail
  if (spec.type === 'nombre' && (!text.trim() || !Number.isFinite(Number(text)))) throw new Error(`« ${key} » doit être un nombre.`);
  if (spec.type === 'booleen' && text !== 'true' && text !== 'false') throw new Error(`« ${key} » doit valoir true ou false.`);
  return text;
}

class Extensions {
  constructor(folder) {
    this.folder = folder;
    this.skills = [];
    this.tools = new Map();
    this.errors = [];
  }

  has(name) {
    return this.tools.has(name);
  }

  confirms(name) {
    return this.tools.get(name).confirm;
  }

  /** Définitions envoyées au modèle, au même format que les outils intégrés. */
  definitions() {
    const tool = (name, description, properties, required) => ({
      type: 'function', function: { name, description, parameters: { type: 'object', properties, required } },
    });
    const list = [...this.tools.values()].map((t) => tool(t.name, t.description,
      Object.fromEntries(Object.entries(t.parameters).map(([k, p]) => [k, { type: TYPES[p.type], description: p.description }])),
      Object.keys(t.parameters).filter((k) => t.parameters[k].required)));
    if (this.skills.length) {
      list.unshift(tool('use_skill', 'Charge les consignes d\u2019une compétence ajoutée par l\u2019utilisateur.',
        { name: { type: 'string', enum: this.skills.map((s) => s.name), description: 'Nom de la compétence' } }, ['name']));
    }
    return list;
  }

  useSkill(args) {
    const wanted = String((args && args.name) || '').replace(/^\//, '');
    const skill = this.skills.find((s) => s.name === wanted);
    if (skill) return { ok: true, text: skill.body };
    return { ok: false, text: `Erreur : compétence inconnue « ${wanted} ». Disponibles : ${this.skills.map((s) => s.name).join(', ')}.` };
  }

  /** « /nom demande » : joint les consignes de la compétence au message. */
  expand(text) {
    const match = /^\/([\p{L}\p{N}_-]+)(?:\s+([\s\S]*))?$/u.exec(text);
    const skill = match && this.skills.find((s) => s.name === match[1]);
    if (!skill) return text;
    return `L\u2019utilisateur demande la compétence « ${skill.name} ». Consignes à suivre :\n${skill.body}\n\nDemande : ${match[2] || '(applique la compétence)'}`;
  }

  /** Construit la commande exacte avant de demander l'accord. Lance une erreur si un argument est refusé. */
  prepare(name, args, ws) {
    const tool = this.tools.get(name);
    const values = { dossier: tool.folder };
    for (const [key, spec] of Object.entries(tool.parameters)) {
      const value = args ? args[key] : undefined;
      if (value === undefined || value === null || value === '') {
        if (spec.required) throw new Error(`Paramètre manquant : ${key}.`);
        values[key] = '';
      } else values[key] = valueOf(key, spec, value, ws);
    }
    const argv = [];
    tool.command.forEach((template, i) => {
      if (i === 0 && template === '{node}') {
        argv.push(process.execPath);
        return;
      }
      const alone = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(template);
      if (alone && values[alone[1]] === '') return; // paramètre facultatif absent : l'argument disparaît
      const filled = template.replace(PLACEHOLDER, (whole, key) => (key in values ? values[key] : whole));
      const start = /^\{([A-Za-z_][A-Za-z0-9_]*)\}/.exec(template);
      const spec = start && tool.parameters[start[1]];
      if (spec && spec.type === 'texte' && filled.startsWith('-') && !argv.includes('--')) {
        throw new Error(`Valeur refusée pour « ${start[1]} » : elle serait prise pour une option du programme.`);
      }
      argv.push(filled);
    });
    const node = tool.command[0] === '{node}';
    return {
      argv,
      // {node} : le Node.js embarqué dans ELY, pour des outils qui marchent sans rien installer.
      env: node ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : undefined,
      timeout: tool.timeout,
      display: (node ? ['node', ...argv.slice(1)] : argv).map(quote).join(' '),
    };
  }

  async run(prepared, ws, { cancelled } = {}) {
    try {
      const child = tools.spawnIn(ws, prepared.argv[0], prepared.argv.slice(1), { env: prepared.env });
      return await tools.collectProcess(child, { cancelled, timeout: prepared.timeout });
    } catch (err) {
      return { ok: false, text: `Erreur : ${err.message}` };
    }
  }

  summary() {
    return {
      folder: this.folder,
      skills: this.skills.map(({ name, description }) => ({ name, description })),
      tools: [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, confirm: t.confirm, command: t.command.join(' ') })),
      errors: this.errors,
    };
  }
}

/** Lit tout le dossier. Un fichier en erreur est signalé et ignoré, les autres restent utilisables. */
function load() {
  let folders;
  try {
    folders = ensureFolders();
  } catch (err) {
    const empty = new Extensions('');
    empty.errors.push({ file: 'extensions', error: err.message });
    return empty;
  }
  const found = new Extensions(folders.root);
  const each = (dir, ext, label, add) => {
    let names = [];
    try {
      names = filesIn(dir, ext);
    } catch (err) {
      found.errors.push({ file: label, error: err.message });
    }
    for (const name of names) {
      try {
        add(path.join(dir, name));
      } catch (err) {
        found.errors.push({ file: `${label}/${name}`, error: err.message });
      }
    }
  };
  each(folders.skills, '.md', 'competences', (file) => {
    const skill = parseSkill(file);
    if (found.skills.length >= MAX_SKILLS) throw new Error(`Maximum ${MAX_SKILLS} compétences.`);
    if (found.skills.some((s) => s.name === skill.name)) throw new Error(`Le nom « ${skill.name} » est déjà pris.`);
    found.skills.push(skill);
  });
  each(folders.tools, '.json', 'outils', (file) => {
    const tool = parseTool(file);
    if (found.tools.size >= MAX_TOOLS) throw new Error(`Maximum ${MAX_TOOLS} outils.`);
    if (found.tools.has(tool.name)) throw new Error(`Le nom « ${tool.name} » est déjà pris.`);
    found.tools.set(tool.name, tool);
  });
  return found;
}

/** Copie les exemples fournis, sans jamais remplacer un fichier existant. */
function installExamples() {
  const folders = ensureFolders();
  let added = 0;
  for (const [from, to] of [['competences', folders.skills], ['outils', folders.tools]]) {
    for (const name of fs.readdirSync(path.join(EXAMPLES, from))) {
      try {
        fs.copyFileSync(path.join(EXAMPLES, from, name), path.join(to, name), fs.constants.COPYFILE_EXCL);
        added += 1;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
  }
  return added;
}

module.exports = { load, installExamples, ensureFolders };
