'use strict';
// Modèles IA déjà téléchargés sur la machine (.gguf, .basalt) :
// lecture de l'en-tête GGUF, détection de la famille/librairie, scan rapide et registre ~/.ely/local-models.json.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('./config');

const FILE = 'local-models.json';
const ALLOWED_EXT = new Set(['.gguf', '.basalt']);
const FAMILY_HINTS = [
  ['qwen', 'Qwen'],
  ['gemma', 'Gemma'],
  ['llama', 'Llama'],
  ['mistral', 'Mistral'],
  ['devstral', 'Devstral'],
  ['deepseek', 'DeepSeek'],
  ['phi', 'Phi'],
  ['lfm', 'LFM'],
  ['gpt-oss', 'GPT-OSS'],
  ['command', 'Cohere'],
  ['starcoder', 'StarCoder'],
];

function inferFamily(text) {
  const lower = String(text || '').toLowerCase();
  const match = FAMILY_HINTS.find(([prefix]) => lower.includes(prefix));
  return match ? match[1] : 'Autre';
}

function sanitizeTag(name) {
  const cleaned = String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || 'modele-local';
}

/** Lit quelques paires clé-valeur de l'en-tête binaire GGUF sans charger le fichier. */
function parseGgufHeader(filePath) {
  const info = { valid: false, version: 0, architecture: '', name: '', isAdapter: false, fileType: null };
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(131072); // 128 Ko suffisent largement pour les métadonnées générales
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead < 24 || buf.toString('ascii', 0, 4) !== 'GGUF') return info;
    const version = buf.readUInt32LE(4);
    if (version < 2 || version > 4) return info;
    info.valid = true;
    info.version = version;
    const kvCount = Number(buf.readBigUInt64LE(16));
    let pos = 24;

    const readStr = () => {
      if (pos + 8 > bytesRead) return null;
      const len = Number(buf.readBigUInt64LE(pos));
      pos += 8;
      if (!Number.isFinite(len) || len < 0 || len > 32768 || pos + len > bytesRead) return null;
      const s = buf.toString('utf8', pos, pos + len);
      pos += len;
      return s;
    };

    const skipValue = (type) => {
      const fixed = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
      if (type in fixed) {
        if (pos + fixed[type] > bytesRead) return false;
        pos += fixed[type];
        return true;
      }
      if (type === 8) return readStr() !== null;
      if (type === 9) {
        if (pos + 12 > bytesRead) return false;
        const elemType = buf.readUInt32LE(pos);
        const count = Number(buf.readBigUInt64LE(pos + 4));
        pos += 12;
        if (!Number.isFinite(count) || count < 0 || count > 2000) return false; // gros tableaux (ex. vocabulaire) : on s'arrête là
        for (let i = 0; i < count; i++) {
          if (!skipValue(elemType)) return false;
        }
        return true;
      }
      return false;
    };

    for (let i = 0; i < Math.min(kvCount, 64); i++) {
      const key = readStr();
      if (key === null || pos + 4 > bytesRead) break;
      const type = buf.readUInt32LE(pos);
      pos += 4;
      if (type === 8) {
        const val = readStr();
        if (val === null) break;
        if (key === 'general.architecture') info.architecture = val;
        if (key === 'general.name') info.name = val;
        if (key === 'general.type' && val === 'adapter') info.isAdapter = true;
      } else if (type === 4 && key === 'general.file_type' && pos + 4 <= bytesRead) {
        info.fileType = buf.readUInt32LE(pos);
        pos += 4;
      } else {
        if (!skipValue(type)) break;
      }
    }
  } catch {
    return info;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* déjà fermé */ }
    }
  }
  return info;
}

/** Inspecte un fichier modèle local (.gguf ou .basalt). */
function inspectModelFile(filePath) {
  const target = path.resolve(String(filePath || ''));
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    throw new Error(`Fichier introuvable : ${target}`);
  }
  if (!stat.isFile()) throw new Error('Choisis un fichier modèle (.gguf ou .basalt).');
  const ext = path.extname(target).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) throw new Error('Format non pris en charge. Formats acceptés : .gguf et .basalt.');

  const baseName = path.basename(target, ext);
  const sizeBytes = stat.size;
  const sizeGb = Math.round((sizeBytes / 1e9) * 10) / 10;

  if (ext === '.gguf') {
    const gguf = parseGgufHeader(target);
    const arch = gguf.architecture || '';
    const displayName = gguf.name || baseName;
    const family = inferFamily(`${arch} ${displayName} ${baseName}`);
    return {
      path: target,
      format: 'gguf',
      library: gguf.isAdapter ? 'GGUF LoRA' : 'GGUF',
      is_adapter: gguf.isAdapter,
      valid_header: gguf.valid,
      architecture: arch,
      family,
      name: displayName,
      suggested_tag: sanitizeTag(baseName),
      size_bytes: sizeBytes,
      size_gb: sizeGb,
      compatible_engines: gguf.isAdapter ? ['Ollama (ADAPTER)', 'llama.cpp (--lora)'] : ['Ollama', 'llama.cpp', 'LM Studio'],
    };
  }

  // .basalt
  const dir = path.dirname(target);
  let basaltConfig = null;
  const cfgCandidate = path.join(dir, 'basalt_config.json');
  if (fs.existsSync(cfgCandidate)) {
    try {
      basaltConfig = JSON.parse(fs.readFileSync(cfgCandidate, 'utf8'));
    } catch { /* ignoré */ }
  }
  const family = inferFamily(`${baseName} ${basaltConfig ? JSON.stringify(basaltConfig) : ''}`);
  return {
    path: target,
    format: 'basalt',
    library: 'Basalt',
    is_adapter: false,
    valid_header: true,
    architecture: 'basalt',
    family,
    name: baseName,
    suggested_tag: sanitizeTag(baseName),
    size_bytes: sizeBytes,
    size_gb: sizeGb,
    config_path: basaltConfig ? cfgCandidate : '',
    compatible_engines: ['Basalt (Serveur OpenAI)'],
  };
}

function load() {
  const data = config.load(FILE, []);
  return Array.isArray(data) ? data : [];
}

function save(list) {
  config.save(FILE, list);
  return list;
}

function addEntry({ filePath, name, ollamaTag = '', attach = true }) {
  const info = inspectModelFile(filePath);
  const list = load();
  const cleanName = String(name || info.name).trim().slice(0, 120) || info.name;
  const existing = list.find((m) => m.path.toLowerCase() === info.path.toLowerCase());
  const entry = {
    id: existing ? existing.id : crypto.randomUUID(),
    name: cleanName,
    path: info.path,
    format: info.format,
    library: info.library,
    architecture: info.architecture,
    family: info.family,
    size_gb: info.size_gb,
    size_bytes: info.size_bytes,
    ollama_tag: ollamaTag || (existing ? existing.ollama_tag : ''),
    config_path: info.config_path || '',
    adapters: existing && Array.isArray(existing.adapters) ? existing.adapters : [],
    added_at: existing ? existing.added_at : new Date().toISOString(),
  };
  const next = existing ? list.map((m) => (m.id === existing.id ? entry : m)) : [...list, entry];
  if (attach) save(next);
  return entry;
}

function removeEntry(id) {
  const list = load();
  const next = list.filter((m) => m.id !== id);
  save(next);
  return next;
}

function withAvailability() {
  return load().map((m) => ({
    ...m,
    exists: fs.existsSync(m.path),
  }));
}

/** Cherche rapidement des fichiers .gguf et .basalt dans les dossiers courants de l'utilisateur. */
function scanMachine({ extraDirs = [], maxDepth = 4, maxResults = 40 } = {}) {
  const home = os.homedir();
  const candidates = [
    path.join(home, 'Downloads'),
    path.join(home, 'Téléchargements'),
    path.join(home, 'Documents'),
    path.join(home, 'models'),
    path.join(home, 'Models'),
    path.join(home, '.cache', 'huggingface', 'hub'),
    path.join(home, '.lmstudio', 'models'),
    ...extraDirs,
  ];
  const seen = new Set();
  const found = [];
  const skip = new Set(['node_modules', '.git', '__pycache__', '.venv', 'blobs']);

  const walk = (dir, depth) => {
    if (depth > maxDepth || found.length >= maxResults) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= maxResults) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skip.has(entry.name) && !entry.name.startsWith('$')) walk(full, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_EXT.has(ext)) continue;
        const key = full.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const stat = fs.statSync(full);
          if (stat.size < 20 * 1024 * 1024) continue; // écarte les petits fichiers de test/vocabulaire
          const info = inspectModelFile(full);
          found.push(info);
        } catch { /* ignoré */ }
      }
    }
  };

  for (const dir of candidates) {
    if (!dir) continue;
    const norm = path.resolve(dir);
    if (seen.has(`dir:${norm.toLowerCase()}`)) continue;
    seen.add(`dir:${norm.toLowerCase()}`);
    if (fs.existsSync(norm)) walk(norm, 0);
  }
  return found;
}

module.exports = {
  inspectModelFile,
  parseGgufHeader,
  inferFamily,
  sanitizeTag,
  load,
  save,
  addEntry,
  removeEntry,
  withAvailability,
  scanMachine,
};
