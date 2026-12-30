'use strict';
// Mémoire persistante de Bunny (~/.ely/memory.md) : faits et préférences conservés entre les conversations.
const fs = require('node:fs');
const path = require('node:path');

const config = require('./config');

const NAMES = ['memory_save', 'memory_read'];
const SENSITIVE = ['memory_save'];
const MAX_CHARS = 8000;

const tool = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

function definitions() {
  return [
    tool('memory_save', 'Enregistre ou met à jour une information durable dans la mémoire persistante de Bunny (~/.ely/memory.md). L\u2019utilisateur doit autoriser.', {
      fact: { type: 'string', description: 'Fait ou préférence à retenir (phrase courte)' },
      mode: { type: 'string', enum: ['append', 'replace'], description: 'append pour ajouter une ligne, replace pour remplacer toute la mémoire' },
    }, ['fact']),
    tool('memory_read', 'Lit la mémoire persistante actuelle de Bunny.', {}, []),
  ];
}

function memoryFile() {
  return path.join(config.dataDir(), 'memory.md');
}

function load() {
  try {
    return fs.readFileSync(memoryFile(), 'utf8').replace(/\r\n/g, '\n').trim().slice(0, MAX_CHARS);
  } catch {
    return '';
  }
}

function save(text) {
  const clean = String(text ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_CHARS);
  const file = memoryFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (!clean) {
    try { fs.rmSync(file, { force: true }); } catch { /* absent */ }
    return '';
  }
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, clean + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  return clean;
}

function appendFact(fact) {
  const line = String(fact || '').replace(/[\r\n]+/g, ' ').trim().replace(/^-+\s*/, '').slice(0, 400);
  if (!line) throw new Error('Information vide.');
  const current = load();
  const entry = `- ${line}`;
  const lines = current ? current.split('\n').filter(Boolean) : [];
  if (lines.includes(entry)) return current;
  lines.push(entry);
  let combined = lines.join('\n');
  while (combined.length > MAX_CHARS && lines.length > 1) {
    lines.shift();
    combined = lines.join('\n');
  }
  return save(combined);
}

function prepare(name, args) {
  args = args && typeof args === 'object' ? args : {};
  if (name === 'memory_read') return { name, display: 'Lire la mémoire persistante de Bunny' };
  if (name === 'memory_save') {
    const mode = args.mode === 'replace' ? 'replace' : 'append';
    const fact = String(args.fact || '').trim();
    if (!fact) throw new Error('Paramètre manquant : fact.');
    return { name, mode, fact, display: `${mode === 'replace' ? 'Remplacer la mémoire' : 'Mémoriser'} : ${fact.slice(0, 140)}` };
  }
  throw new Error(`Outil mémoire inconnu : ${name}`);
}

function execute(name, prep) {
  try {
    if (name === 'memory_read') {
      const content = load();
      return { ok: true, text: content || '(Mémoire vide pour le moment.)' };
    }
    if (name === 'memory_save') {
      if (prep.mode === 'replace') save(prep.fact);
      else appendFact(prep.fact);
      return { ok: true, text: `Mémorisé dans memory.md : ${prep.fact.slice(0, 140)}` };
    }
    return { ok: false, text: `Erreur : outil inconnu ${name}` };
  } catch (err) {
    return { ok: false, text: `Erreur : ${err.message}` };
  }
}

module.exports = {
  NAMES,
  SENSITIVE,
  MAX_CHARS,
  definitions,
  memoryFile,
  load,
  save,
  appendFact,
  prepare,
  execute,
};
