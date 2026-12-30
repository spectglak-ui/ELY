'use strict';
// Bunny sur le bureau : ses réglages (companion.json) et le placement de sa fenêtre.
// Ce fichier ne dépend pas d'Electron, pour pouvoir être testé seul.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('./config');
const { EngineError } = require('./engine');
const { normalizeUrl } = require('./engine-openai');

const FILE = 'companion.json';

const SIZES = { s: 104, m: 140, l: 188 };
const ACCESSORIES = ['none', 'bowtie', 'glasses', 'hat', 'scarf', 'headphones', 'crown'];
const VOICE_ENGINES = ['system', 'piper', 'server'];
const RESOURCES_DIR = path.join(__dirname, '..', 'resources');

const PIPER_VOICES = [
  { id: 'siwis', label: 'Siwis — Voix féminine (français)', file: 'fr_FR-siwis-medium.onnx' },
  { id: 'tom', label: 'Tom — Voix masculine (français)', file: 'fr_FR-tom-medium.onnx' },
  { id: 'upmc', label: 'UPMC — Voix studio (français)', file: 'fr_FR-upmc-medium.onnx' },
  { id: 'custom', label: 'Fichier personnalisé (.onnx)…', file: '' },
];
const PIPER_PRESET_IDS = PIPER_VOICES.map((v) => v.id);

const DEFAULTS = {
  enabled: false,
  name: 'Bunny',
  fur: '#ffffff',
  eyes: '#0b0d12',
  accent: '#c6f24e',
  accessory: 'none',
  size: 'm',
  personality: '',
  shortcut: true,          // Ctrl/Cmd + Maj + B ouvre le petit chat
  voice_enabled: true,
  voice_engine: 'system',  // system (voix de l'ordinateur) | piper | server
  voice_name: '',          // voix système choisie
  voice_rate: 1,
  voice_pitch: 1,
  volume: 0.9,
  piper_preset: 'siwis',   // siwis | tom | upmc | custom
  piper_path: '',          // programme piper
  piper_voice: '',         // modèle de voix .onnx
  tts_url: '',             // serveur de voix local compatible OpenAI
  tts_model: '',
  tts_voice: '',
  whisper_path: '',        // programme whisper-cli (pour parler à Bunny)
  whisper_model: '',
  whisper_lang: 'fr',
  vad_enabled: true,       // arrêt automatique du micro après un silence
  x: null,                 // position de Bunny à l'écran
  y: null,
};

// Les programmes et modèles ne se choisissent qu'avec la boîte de dialogue du système : la page ne peut pas
// écrire un chemin, sinon elle pourrait faire lancer n'importe quel programme.
const PATH_KEYS = ['piper_path', 'piper_voice', 'whisper_path', 'whisper_model'];

const COLOR = /^#[0-9a-f]{6}$/i;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function cleanText(value, max, multiline = false) {
  const controls = multiline ? /[\u0000-\u0008\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g;
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(controls, ' ').trim().slice(0, max);
}

/** Applique des changements venus de l'interface. Les valeurs incorrectes sont refusées. */
function update(current, changes) {
  const next = { ...current };
  const has = (key) => changes && Object.prototype.hasOwnProperty.call(changes, key);
  if (has('enabled')) next.enabled = !!changes.enabled;
  if (has('shortcut')) next.shortcut = !!changes.shortcut;
  if (has('voice_enabled')) next.voice_enabled = !!changes.voice_enabled;
  if (has('vad_enabled')) next.vad_enabled = !!changes.vad_enabled;
  if (has('name')) next.name = cleanText(changes.name, 24) || DEFAULTS.name;
  if (has('personality')) next.personality = cleanText(changes.personality, 600, true);
  for (const key of ['fur', 'eyes', 'accent']) {
    if (!has(key)) continue;
    if (!COLOR.test(String(changes[key]))) throw new EngineError('Couleur non valide.');
    next[key] = String(changes[key]).toLowerCase();
  }
  const oneOf = (key, list) => {
    if (!has(key)) return;
    if (!list.includes(changes[key])) throw new EngineError('Choix non prévu.');
    next[key] = changes[key];
  };
  oneOf('accessory', ACCESSORIES);
  oneOf('size', Object.keys(SIZES));
  oneOf('voice_engine', VOICE_ENGINES);
  oneOf('piper_preset', PIPER_PRESET_IDS);
  if (has('piper_preset') && changes.piper_preset !== 'custom') next.piper_voice = '';
  oneOf('whisper_lang', ['auto', 'fr', 'en', 'es', 'de', 'it', 'pt']);
  const number = (key, min, max) => {
    if (!has(key)) return;
    const value = Number(changes[key]);
    if (!Number.isFinite(value)) throw new EngineError('Nombre non valide.');
    next[key] = Math.round(clamp(value, min, max) * 100) / 100;
  };
  number('voice_rate', 0.6, 1.8);
  number('voice_pitch', 0.6, 1.8);
  number('volume', 0, 1);
  if (has('voice_name')) next.voice_name = cleanText(changes.voice_name, 200);
  if (has('tts_model')) next.tts_model = cleanText(changes.tts_model, 200);
  if (has('tts_voice')) next.tts_voice = cleanText(changes.tts_voice, 200);
  if (has('tts_url')) {
    const url = cleanText(changes.tts_url, 300);
    // Même règle que pour le moteur d'IA : uniquement la machine ou le réseau local.
    next.tts_url = url ? normalizeUrl(url) : '';
  }
  // Un chemin ne peut qu'être effacé depuis l'interface.
  for (const key of PATH_KEYS) if (has(key) && changes[key] === '') next[key] = '';
  return next;
}

function load() {
  const stored = config.load(FILE, {});
  const settings = { ...DEFAULTS };
  if (!stored || typeof stored !== 'object') return settings;
  for (const key of Object.keys(DEFAULTS)) {
    if (!(key in stored)) continue;
    const expected = DEFAULTS[key] === null ? 'number' : typeof DEFAULTS[key];
    if (typeof stored[key] === expected) settings[key] = stored[key];
  }
  if (!SIZES[settings.size]) settings.size = DEFAULTS.size;
  if (!ACCESSORIES.includes(settings.accessory)) settings.accessory = DEFAULTS.accessory;
  if (!VOICE_ENGINES.includes(settings.voice_engine)) settings.voice_engine = DEFAULTS.voice_engine;
  if (!PIPER_PRESET_IDS.includes(settings.piper_preset)) settings.piper_preset = DEFAULTS.piper_preset;
  if (stored.piper_voice && !stored.piper_preset) settings.piper_preset = 'custom';
  for (const key of ['fur', 'eyes', 'accent']) if (!COLOR.test(settings[key])) settings[key] = DEFAULTS[key];
  return settings;
}

const save = (settings) => config.save(FILE, settings);

const isExistingFile = (p) => {
  try {
    return !!p && fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Trouve le programme Piper : choix explicite, venv ELY, binaire intégré ou installation système. */
function detectPiperProgram(settings = {}) {
  if (settings.piper_path) {
    return {
      found: isExistingFile(settings.piper_path),
      path: settings.piper_path,
      source: 'custom',
    };
  }
  const exe = process.platform === 'win32' ? 'piper.exe' : 'piper';
  const venvBin = path.join(config.dataDir(), 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', exe);
  if (isExistingFile(venvBin)) return { found: true, path: venvBin, source: 'venv' };
  if (process.platform === 'win32') {
    const bundled = path.join(RESOURCES_DIR, 'piper', 'piper.exe');
    if (isExistingFile(bundled)) return { found: true, path: bundled, source: 'bundled' };
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    if (isExistingFile(candidate)) return { found: true, path: candidate, source: 'system' };
  }
  if (process.platform === 'win32') {
    const roots = [
      path.join(process.env.APPDATA || '', 'Python'),
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python'),
    ];
    for (const root of roots) {
      try {
        for (const entry of fs.readdirSync(root)) {
          const candidate = path.join(root, entry, 'Scripts', 'piper.exe');
          if (isExistingFile(candidate)) return { found: true, path: candidate, source: 'system' };
        }
      } catch { /* absent */ }
    }
  } else {
    const homeBin = path.join(os.homedir(), '.local', 'bin', 'piper');
    if (isExistingFile(homeBin)) return { found: true, path: homeBin, source: 'system' };
  }
  return { found: false, path: '', source: 'none' };
}

function builtinVoicePath(id) {
  const entry = PIPER_VOICES.find((v) => v.id === id && v.file);
  if (!entry) return '';
  const target = path.join(RESOURCES_DIR, 'voices', entry.file);
  return isExistingFile(target) ? target : '';
}

function resolvePiperVoice(settings = {}) {
  const preset = settings.piper_preset || 'siwis';
  if (preset === 'custom') return settings.piper_voice || '';
  if (settings.piper_voice && !PIPER_PRESET_IDS.includes(settings.piper_preset)) return settings.piper_voice;
  if (settings.piper_voice && !builtinVoicePath(preset)) return settings.piper_voice;
  return builtinVoicePath(preset) || settings.piper_voice || '';
}

/** Ce que les pages reçoivent : les chemins sont montrés, avec l'indication qu'ils existent. */
function publicView(settings) {
  const files = {};
  for (const key of PATH_KEYS) files[key] = !!settings[key] && fs.existsSync(settings[key]);
  const piperProgram = detectPiperProgram(settings);
  const piperPresets = PIPER_VOICES.map((v) => ({
    id: v.id,
    label: v.label,
    builtin: !!v.file,
    ready: v.file ? !!builtinVoicePath(v.id) : files.piper_voice,
  }));
  const presetObj = PIPER_VOICES.find((v) => v.id === (settings.piper_preset || 'siwis'));
  const voiceLabel = settings.piper_preset !== 'custom' && presetObj && builtinVoicePath(presetObj.id)
    ? presetObj.label
    : (settings.piper_voice ? path.basename(settings.piper_voice, '.onnx') : '');
  return {
    ...settings,
    pixels: SIZES[settings.size],
    files,
    piper_program: piperProgram,
    piper_presets: piperPresets,
    voice_label: voiceLabel,
    mic_ready: files.whisper_path && files.whisper_model,
  };
}

/** Consignes ajoutées quand on parle à Bunny depuis le bureau. */
function persona(settings) {
  let text = '\nLa demande vient de toi en tant que compagnon sur le bureau : réponds de façon naturelle et courte, '
    + 'comme dans une conversation parlée, sans longues listes sauf si on te les demande.';
  if (settings.name && settings.name !== DEFAULTS.name) {
    text += `\nL\u2019utilisateur t\u2019a donné le nom « ${settings.name} » : présente-toi sous ce nom.`;
  }
  if (settings.personality) text += `\nPersonnalité choisie par l\u2019utilisateur :\n${settings.personality}`;
  return text;
}

// ------------------------------------------------------------------ placement
const PANEL_WIDTH = 340;
const WINDOW_WIDTH = 380;
const WINDOW_HEIGHT = 660;
const PAD = 12;   // marge autour de Bunny (oreilles, accessoires, ombre)
const GAP = 10;

/** Garde Bunny entièrement visible dans la zone de travail d'un écran. */
function clampAnchor(anchor, size, area) {
  const fallback = { x: area.x + area.width - size - 40, y: area.y + area.height - size - 24 };
  const x = Number.isFinite(anchor && anchor.x) ? anchor.x : fallback.x;
  const y = Number.isFinite(anchor && anchor.y) ? anchor.y : fallback.y;
  return {
    x: Math.round(clamp(x, area.x, area.x + area.width - size)),
    y: Math.round(clamp(y, area.y, area.y + area.height - size)),
  };
}

/**
 * Calcule la fenêtre transparente autour de Bunny. Le chat s'ouvre du côté où il y a de la place :
 * au-dessus ou en dessous, vers la gauche ou vers la droite. La fenêtre reste dans l'écran.
 * @returns {{bounds, bunny:{x,y,size}, panel:{x,y,width,height}, side, vert}}
 */
function layout(anchor, size, area, force = {}) {
  const width = Math.min(WINDOW_WIDTH, area.width);
  const height = Math.min(WINDOW_HEIGHT, area.height);
  const side = force.side || (anchor.x + size / 2 > area.x + area.width / 2 ? 'right' : 'left');
  const above = anchor.y - area.y;
  const below = area.y + area.height - (anchor.y + size);
  const vert = force.vert || (above >= below ? 'up' : 'down');

  const wantedX = side === 'right' ? anchor.x + size + PAD - width : anchor.x - PAD;
  const wantedY = vert === 'up' ? anchor.y + size + PAD - height : anchor.y - PAD;
  const bounds = {
    x: Math.round(clamp(wantedX, area.x, area.x + area.width - width)),
    y: Math.round(clamp(wantedY, area.y, area.y + area.height - height)),
    width: Math.round(width),
    height: Math.round(height),
  };
  const bunny = { x: Math.round(anchor.x - bounds.x), y: Math.round(anchor.y - bounds.y), size };

  const panelWidth = Math.min(PANEL_WIDTH, width - 2 * PAD);
  const panelX = side === 'right' ? bunny.x + size - panelWidth : bunny.x;
  const top = vert === 'up' ? PAD : bunny.y + size + GAP;
  const bottom = vert === 'up' ? bunny.y - GAP : height - PAD;
  const panel = {
    x: Math.round(clamp(panelX, PAD, width - panelWidth - PAD)),
    y: Math.round(top),
    width: Math.round(panelWidth),
    height: Math.round(Math.max(0, bottom - top)),
  };
  return { bounds, bunny, panel, side, vert };
}

/** Le curseur (en coordonnées de la fenêtre) est-il sur une partie visible ? */
function hits(rects, point) {
  return rects.some((r) => point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height);
}

function cleanRects(rects) {
  if (!Array.isArray(rects)) return [];
  return rects.slice(0, 80)
    .map((r) => ({ x: Math.round(Number(r && r.x)), y: Math.round(Number(r && r.y)), width: Math.round(Number(r && r.width)), height: Math.round(Number(r && r.height)) }))
    .filter((r) => [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0);
}

// ---------------------------------------------------------------- Linux sous Wayland
// Wayland ne laisse pas une application se placer à l'écran ni lire la position du curseur : Bunny a
// besoin des deux. ELY y passe donc par XWayland.
function isWayland(platform, env) {
  return platform === 'linux' && (env.XDG_SESSION_TYPE === 'wayland' || !!env.WAYLAND_DISPLAY);
}

/**
 * Faut-il relancer ELY sous XWayland ? L'option n'est lue qu'au démarrage du programme.
 * @returns {null | {file: string, args: string[]}}
 */
function x11Relaunch({ platform, env, argv, execPath, isPackaged }) {
  if (!isWayland(platform, env) || !env.DISPLAY) return null;
  if (argv.some((arg) => arg.startsWith('--ozone-platform'))) return null; // choix déjà fait
  // Une AppImage se relance par son fichier. APPIMAGE peut venir d'un autre programme (un terminal, un
  // éditeur) : on ne s'y fie que si ELY tourne bien depuis le dossier monté.
  const appImage = isPackaged && env.APPIMAGE && env.APPDIR && execPath.startsWith(env.APPDIR);
  return { file: appImage ? env.APPIMAGE : execPath, args: [...argv.slice(1), '--ozone-platform=x11'] };
}

/**
 * Sous XWayland, les clics traversants ne peuvent pas suivre le curseur : on découpe la fenêtre autour de ce
 * qui est dessiné. La marge garde les ombres, les oreilles et les « zzz ».
 */
function shape(rects, bunny, bounds) {
  const grow = (r, by) => {
    const x = Math.max(0, Math.round(r.x - by));
    const y = Math.max(0, Math.round(r.y - by));
    return {
      x, y,
      width: Math.min(bounds.width, Math.round(r.x + r.width + by)) - x,
      height: Math.min(bounds.height, Math.round(r.y + r.height + by)) - y,
    };
  };
  const body = { x: bunny.x, y: bunny.y, width: bunny.size, height: bunny.size };
  return [grow(body, bunny.size * 0.3), ...rects.map((r) => grow(r, 24))].filter((r) => r.width > 0 && r.height > 0);
}

module.exports = {
  DEFAULTS, SIZES, ACCESSORIES, VOICE_ENGINES, PATH_KEYS, PIPER_VOICES, PIPER_PRESET_IDS,
  update, load, save, publicView, persona, clampAnchor, layout, hits, cleanRects, isWayland, x11Relaunch, shape,
  detectPiperProgram, resolvePiperVoice, builtinVoicePath,
};
