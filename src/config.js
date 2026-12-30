'use strict';
// Réglages et données d'ELY, stockés dans ~/.ely (ou ELY_DATA_DIR).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULTS = {
  workspace: path.join(os.homedir(), 'ELY-Atelier'),
  num_ctx: 0,            // 0 = choisi automatiquement
  think: false,          // réflexion approfondie
  usage: 'general',      // general | code | rapide
  model: '',             // modèle actif
  companion_model: '',   // modèle dédié à Bunny sur le bureau (facultatif)
  universal_tools: true, // mode ReAct de secours si le modèle n'a pas d'appels d'outils natifs
  temperature: 0.7,
  policy: 'ask',         // ask | auto (écritures sans demander) | all (tout sans demander)
  accent: 'lime',        // lime | carrot | violet | cyan
  density: 'comfort',    // comfort | compact
  animations: true,
  sounds: true,
  engine: 'ollama',      // ollama | openai (serveur compatible OpenAI : Basalt, llama.cpp, LM Studio, vLLM…)
  engine_url: 'http://127.0.0.1:8080',
  engine_key: '',        // clé API du serveur, si elle est demandée
  engine_model: '',      // nom du modèle, si le serveur ne le liste pas
  web: false,            // accès à internet pour Bunny (web_fetch, web_search)
  web_provider: 'ollama', // recherche : ollama (API web d'ollama.com) | searxng (ton instance)
  web_key: '',           // clé API Ollama, pour la recherche seulement
  web_url: 'http://127.0.0.1:8888', // adresse de ton instance SearXNG
  folders: [],           // dossiers autorisés en plus de l'atelier : { path, write }
  shell: 'powershell',   // terminal des commandes sous Windows : powershell | cmd
  max_steps: 25,         // nombre d'étapes avant que Bunny s'arrête
};

const SHELLS = ['powershell', 'cmd'];
const STEPS = [10, 25, 50, 100];

const ENGINES = ['ollama', 'openai'];

function dataDir() {
  const dir = process.env.ELY_DATA_DIR || path.join(os.homedir(), '.ely');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), name), 'utf8'));
  } catch {
    return fallback;
  }
}

function save(name, value) {
  const target = path.join(dataDir(), name);
  const temp = target + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, target);
}

function remove(name) {
  try {
    fs.rmSync(path.join(dataDir(), name), { force: true });
  } catch { /* rien à supprimer */ }
}

function loadSettings() {
  const stored = load('settings.json', {});
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (key in stored && typeof stored[key] === typeof DEFAULTS[key]) settings[key] = stored[key];
  }
  if (!ENGINES.includes(settings.engine)) settings.engine = DEFAULTS.engine;
  if (!['ollama', 'searxng', 'duckduckgo'].includes(settings.web_provider)) settings.web_provider = DEFAULTS.web_provider;
  settings.folders = (Array.isArray(settings.folders) ? settings.folders : [])
    .filter((folder) => folder && typeof folder.path === 'string')
    .map((folder) => ({ path: folder.path, write: folder.write === true }));
  if (!SHELLS.includes(settings.shell)) settings.shell = DEFAULTS.shell;
  if (!STEPS.includes(settings.max_steps)) settings.max_steps = DEFAULTS.max_steps;
  return settings;
}

module.exports = { DEFAULTS, ENGINES, SHELLS, STEPS, dataDir, load, save, remove, loadSettings };
