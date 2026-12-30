'use strict';
/* ================= OUTILS ================= */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const uid = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmtInt = (n) => Math.round(n).toLocaleString('fr-FR');
const fmtDec = (n, d = 1) => Number(n).toFixed(d).replace('.', ',');
const fmtGo = (gb) => (gb >= 10 ? fmtInt(gb) : fmtDec(gb, 1)) + ' Go';
const fmtTime = (ts) => new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const clock = (s) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60].map((x) => String(x).padStart(2, '0')).join(':');

/** Met à jour le HTML d'un élément seulement s'il a changé (évite de relancer les animations). */
function setHTML(sel, html) {
  const el = typeof sel === 'string' ? $(sel) : sel;
  if (el && el.__html !== html) {
    el.innerHTML = html;
    el.__html = html;
  }
}

/* ================= APPELS AU PROGRAMME ================= */
const api = (name, args) => window.ely.call(name, args || {});
/** Appel qui affiche l'erreur dans une notification au lieu de la lancer.
 *  Renvoie `undefined` en cas d'échec, la valeur (ou `true` si elle est vide) en cas de succès. */
async function act(name, args, { quiet = false } = {}) {
  try {
    const value = await api(name, args);
    return value === undefined ? true : value;
  } catch (err) {
    if (!quiet) toast('err', esc(err.message));
    return undefined;
  }
}

/* ================= BUNNY (bunny.json v1) ================= */
const BUNNY = {
  version: 1, id: 'bunny', name: 'Bunny',
  body: { path: 'M50 40C68 40 80 50 80 64C80 78 68 86 50 86C32 86 20 78 20 64C20 50 32 40 50 40ZM30 46C26 36 24 24 26 16C28 10 34 10 37 15C40 22 42 34 42 44ZM58 44C58 34 61 22 66 15C69 10 76 11 76 17C76 25 74 36 70 46Z' },
  eyes: { x: 50, y: 62, spacing: 17, scale: 1.15 },
};
const BUNNY_FUR = '#ffffff';
const BUNNY_EYE = '#0b0d12';
const B_PARTS = BUNNY.body.path.match(/M[^M]+/g) || [BUNNY.body.path];
const B_HEAD = B_PARTS[0];
const B_EAR_L = B_PARTS[1] || '';
const B_EAR_R = B_PARTS[2] || '';
const E = {
  l: BUNNY.eyes.x - BUNNY.eyes.spacing / 2,
  r: BUNNY.eyes.x + BUNNY.eyes.spacing / 2,
  y: BUNNY.eyes.y,
  rx: +(3 * BUNNY.eyes.scale).toFixed(2),
  ry: +(4.6 * BUNNY.eyes.scale).toFixed(2),
};
function bunnyMini(size, bodyFill, eyeFill) {
  return '<svg viewBox="0 0 100 100" width="' + size + '" height="' + size + '" aria-hidden="true">'
    + '<path d="' + BUNNY.body.path + '" fill="' + (bodyFill || BUNNY_FUR) + '"/>'
    + '<ellipse cx="' + E.l + '" cy="' + E.y + '" rx="' + E.rx + '" ry="' + E.ry + '" fill="' + (eyeFill || BUNNY_EYE) + '"/>'
    + '<ellipse cx="' + E.r + '" cy="' + E.y + '" rx="' + E.rx + '" ry="' + E.ry + '" fill="' + (eyeFill || BUNNY_EYE) + '"/></svg>';
}
function mascotSVG() {
  const happyL = 'M ' + (E.l - 4.6) + ' ' + E.y + ' q 4.6 -6 9.2 0';
  const happyR = 'M ' + (E.r - 4.6) + ' ' + E.y + ' q 4.6 -6 9.2 0';
  return '<svg viewBox="0 0 100 100">'
    + '<defs><linearGradient id="bgradMain" gradientUnits="userSpaceOnUse" x1="50" y1="8" x2="50" y2="88">'
    + '<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dde3f0"/></linearGradient></defs>'
    + '<ellipse cx="50" cy="93" rx="22" ry="4" fill="#000" opacity=".45"/>'
    + '<g class="b-float"><g class="b-body">'
    + '<path class="b-ear b-ear-l" d="' + B_EAR_L + '" fill="url(#bgradMain)"/>'
    + '<path class="b-ear b-ear-r" d="' + B_EAR_R + '" fill="url(#bgradMain)"/>'
    + '<path class="b-head" d="' + B_HEAD + '" fill="url(#bgradMain)"/>'
    + '<g class="b-eyes-open"><ellipse cx="' + E.l + '" cy="' + E.y + '" rx="' + E.rx + '" ry="' + E.ry + '"/><ellipse cx="' + E.r + '" cy="' + E.y + '" rx="' + E.rx + '" ry="' + E.ry + '"/></g>'
    + '<g class="b-eyes-happy"><path d="' + happyL + '"/><path d="' + happyR + '"/></g>'
    + '</g>'
    + '<g class="b-dots"><circle cx="42" cy="6" r="2.6"/><circle cx="50" cy="3.5" r="2.6"/><circle cx="58" cy="6" r="2.6"/></g>'
    + '<g class="b-badge"><circle class="ping" r="11"/><circle class="ring" r="11"/>'
    + '<path d="M-5 -1 L5 -6 L1.5 7 Z" fill="var(--carrot)"/>'
    + '<path d="M4 -6 l3.5 -4 M4 -6 l5 -1" stroke="var(--green)" stroke-width="1.8" stroke-linecap="round" fill="none"/></g>'
    + '</g></svg>';
}
function bunnyStandaloneSVG() {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Bunny — modèle officiel bunny.json v' + BUNNY.version + ' (ELY) · pelage blanc, yeux noirs -->\n'
    + '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="512" height="512">'
    + '<path d="' + BUNNY.body.path + '" fill="' + BUNNY_FUR + '"/>'
    + '<ellipse cx="' + E.l + '" cy="' + E.y + '" rx="' + E.rx + '" ry="' + E.ry + '" fill="' + BUNNY_EYE + '"/>'
    + '<ellipse cx="' + E.r + '" cy="' + E.y + '" rx="' + E.rx + '" ry="' + E.ry + '" fill="' + BUNNY_EYE + '"/></svg>';
}

/* ================= ICÔNES ================= */
const IC = {
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="M4 12l5 5L20 7"/>',
  chevd: '<path d="M6 9l6 6 6-6"/>',
  chevr: '<path d="M9 6l6 6-6 6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  volume: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12"/>',
  mute: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M17 9l5 5M22 9l-5 5"/>',
  sparkles: '<path d="M12 3l1.8 4.6L18 9.4l-4.2 1.8L12 16l-1.8-4.8L6 9.4l4.2-1.8z"/><path d="M19 15l.9 2.3L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.7z"/>',
  cpu: '<rect x="7" y="7" width="10" height="10" rx="1.5"/><rect x="10.5" y="10.5" width="3" height="3"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  zap: '<path d="M13 2 4 14h6l-1 8 9-12h-6z"/>',
  ram: '<rect x="3" y="8" width="18" height="9" rx="1.5"/><path d="M7 8V5M12 8V5M17 8V5M6 12h2M11 12h2M16 12h2"/>',
  drive: '<rect x="3" y="13" width="18" height="8" rx="2"/><path d="M5 13l2.5-7h9L19 13"/><circle cx="17" cy="17" r="1" fill="currentColor"/>',
  terminal: '<path d="M4 17l6-5-6-5M12 19h8"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  box: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  sliders: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2.2"/><circle cx="9" cy="16" r="2.2"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  alert: '<path d="M12 3 22 21H2z"/><path d="M12 10v5"/><circle cx="12" cy="18" r=".5" fill="currentColor"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  activity: '<path d="M3 12h4l3 8 4-16 3 8h4"/>',
  layers: '<path d="M12 3 3 8l9 5 9-5z"/><path d="M3 13l9 5 9-5"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  play: '<path d="M8 5l12 7-12 7z" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".5" fill="currentColor"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  gauge: '<path d="M4 18a9 9 0 1 1 16 0"/><path d="M12 14l4-5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  expand: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>',
};
const ic = (n, sz = 16) => '<svg class="ic" width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (IC[n] || '') + '</svg>';
function paintIcons(root) {
  (root || document).querySelectorAll('[data-ic]').forEach((el) => {
    el.innerHTML = ic(el.dataset.ic, el.closest('.nav-btn') ? 17 : 16);
    el.style.display = 'inline-flex';
  });
}

/* ================= AFFICHAGE DES MESSAGES ET DES OUTILS ================= */
// Partagé entre le chat d'ELY et celui de Bunny sur le bureau.
/** Mini-Markdown : tout le texte est d'abord échappé, puis quelques balises sûres sont ajoutées. */
function mdLite(source) {
  const segments = String(source).split('```');
  return segments.map((seg, i) => {
    if (i % 2 === 1) {
      return '<pre class="md-code">' + esc(seg.replace(/^[A-Za-z0-9_+.-]*\n/, '').replace(/\n$/, '')) + '</pre>';
    }
    return esc(seg)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/^\s*[-*] /gm, '• ')
      .replace(/\n/g, '<br>');
  }).join('');
}
function hlJSON(obj) {
  let h = esc(JSON.stringify(obj, null, 2));
  h = h.replace(/&quot;([^&]+?)&quot;(\s*:)/g, '<span class="k">&quot;$1&quot;</span>$2')
    .replace(/(:\s*)&quot;([\s\S]*?)&quot;/g, '$1<span class="s">&quot;$2&quot;</span>');
  return h;
}
const TOOLS = {
  list_files: ['Lister un dossier', 'folder'],
  read_file: ['Lire un fichier', 'eye'],
  search_files: ['Chercher dans les fichiers', 'search'],
  write_file: ['Écrire un fichier', 'file'],
  edit_file: ['Modifier un fichier', 'file'],
  run_command: ['Exécuter une commande', 'terminal'],
  find_files: ['Chercher un fichier', 'search'],
  check_command: ['Suivre une commande', 'activity'],
  stop_command: ['Arrêter une commande', 'stop'],
  open_item: ['Ouvrir', 'expand'],
  web_search: ['Chercher sur le web', 'globe'],
  web_fetch: ['Lire une page web', 'globe'],
  system_info: ['Lire les infos de la machine', 'cpu'],
  current_time: ['Lire la date et l’heure', 'info'],
  use_skill: ['Charger une compétence', 'sparkles'],
  recherche_semantique: ['Recherche TF-IDF', 'search'],
  memoire_rag: ['Mémoire sémantique RAG', 'layers'],
  lire_image_ocr: ['Lecture OCR d’image', 'eye'],
  analyser_texte_nlp: ['Analyse NLP', 'activity'],
  chercher_image_clip: ['Recherche visuelle CLIP', 'eye'],
  regrouper_themes: ['Regroupement thématique', 'layers'],
  generer_image: ['Générer une image', 'sparkles'],
  analyser_audio: ['Analyser un fichier audio', 'volume'],
  capture_screen: ['Capture d’écran', 'eye'],
  desktop_state: ['État du bureau', 'activity'],
  desktop_sequence: ['Séquence bureau (lot)', 'layers'],
  mouse_control: ['Piloter la souris', 'zap'],
  keyboard_type: ['Saisie clavier', 'terminal'],
  play_media: ['Lancer une musique / média', 'play'],
  schedule_create: ['Créer un rappel / tâche', 'activity'],
  schedule_list: ['Lire l’agenda', 'activity'],
  schedule_delete: ['Supprimer un rappel', 'trash'],
  memory_save: ['Mémoriser (memory.md)', 'sparkles'],
  memory_read: ['Lire la mémoire', 'info'],
};
const toolMeta = (name) => TOOLS[name] || [name || 'Outil', 'terminal'];

function toolArgsHTML(t) {
  const a = t.args || {};
  const str = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  // Appel web : exactement ce qui part sur internet.
  if (t.name === 'web_fetch' || t.name === 'web_search' || t.name === 'open_item') return t.command ? esc(t.command) : hlJSON(a);
  if (t.command) return '$ ' + esc(t.command);
  // Hors de l'atelier, on montre le chemin réel (les liens sont suivis), pas celui écrit par le modèle.
  const file = '<span class="tw-file">' + esc(str(t.target || a.path || '')) + '</span>';
  if (t.name === 'write_file') return file + '\n\n' + esc(str(a.content ?? ''));
  if (t.name === 'edit_file') {
    const oldLines = String(a.old_text ?? '').split('\n').map((l) => '<span class="diff-del">- ' + esc(l) + '</span>').join('\n');
    const newLines = String(a.new_text ?? '').split('\n').map((l) => '<span class="diff-add">+ ' + esc(l) + '</span>').join('\n');
    return file + '\n\n' + oldLines + '\n' + newLines;
  }
  if (t.name === 'run_command') return '$ ' + esc(str(a.command ?? '')) + (isBackground(a) ? '\n(en arrière-plan : continue après la réponse)' : '');
  return (t.target ? file + '\n' : '') + hlJSON(a);
}
const isBackground = (a) => a.background === true || a.background === 'true';
function toolCopyText(t) {
  const a = t.args || {};
  if (t.command) return t.command;
  if (t.name === 'write_file') return String(t.target || a.path || '') + '\n\n' + String(a.content ?? '');
  if (t.name === 'run_command') return String(a.command ?? '');
  return JSON.stringify(a, null, 2);
}
function toolChip(status) {
  switch (status) {
    case 'pending': return '<span class="chip warn"><span class="cdot"></span>En attente</span>';
    case 'running': return '<span class="chip run"><span class="cdot"></span>En cours</span>';
    case 'ok': return '<span class="chip ok">' + ic('check', 11) + 'Terminé</span>';
    case 'refused': return '<span class="chip err">' + ic('x', 11) + 'Refusé</span>';
    default: return '<span class="chip err">' + ic('alert', 11) + 'Erreur</span>';
  }
}
function toolStatusOf(result) {
  if (/^Refus[ée]/i.test(result) || /^Annul[ée]/i.test(result)) return 'refused';
  if (/^Erreur/i.test(result)) return 'error';
  return 'ok';
}

/* ================= ÉTAT DE L'INTERFACE ================= */
const S = {
  page: 'agent', server: null, prev: null,
  thread: [], streaming: false, liveTps: 0, tokenTimes: [],
  numCtx: 8192, ctxUsed: 0, curModel: '',
  mFilter: 'all', mSort: 'score', mSearch: '',
  modTab: 'capability', modTarget: '', modData: null, modSig: '',
  pullTrack: {}, pullNotified: {}, pullWatch: {}, evalWatch: '', benchWatch: false, localImportWatch: false,
  drawerTag: null, drawerSig: '', modelsSig: '', settingsSig: '', modelChoiceSig: '',
  firstRun: false, stick: true, wsCount: 0, wsTruncated: false, streamStart: 0, engineBusy: '', uptime: null, loadedModel: '', hasGpu: false,
};
const UI_KEY = 'ely-ui';
function loadUi() {
  try {
    const saved = JSON.parse(localStorage.getItem(UI_KEY) || '{}');
    S.firstRun = !saved.page;
    if (['agent', 'machine', 'models', 'modules', 'settings'].includes(saved.page)) S.page = saved.page;
    if (['all', 'installed', 'available', 'downloading'].includes(saved.mFilter)) S.mFilter = saved.mFilter;
    if (['score', 'size-asc', 'size-desc', 'name'].includes(saved.mSort)) S.mSort = saved.mSort;
    if (['capability', 'lora'].includes(saved.modTab)) S.modTab = saved.modTab;
  } catch { /* stockage indisponible : valeurs par défaut */ }
}
function saveUi() {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify({ page: S.page, mFilter: S.mFilter, mSort: S.mSort, modTab: S.modTab }));
  } catch { /* stockage indisponible */ }
}
const settings = () => (S.server && S.server.settings) || {
  policy: 'ask', temperature: 0.7, num_ctx: 0, think: false, accent: 'lime', density: 'comfort', animations: true, sounds: true, workspace: '', model: '', web: false,
};
const installedList = () => (S.server ? S.server.installed : []);
const pendingTools = () => S.thread.filter((m) => m.role === 'tool' && m.tool.status === 'pending');

/* ================= SON ================= */
let actx = null;
let master = null;
function ensureAudio() {
  if (!settings().sounds) return null;
  try {
    if (!actx) {
      const A = window.AudioContext || window.webkitAudioContext;
      if (!A) return null;
      actx = new A();
      master = actx.createGain();
      master.gain.value = 0.5;
      master.connect(actx.destination);
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  } catch {
    return null;
  }
}
function tone(f, t, dur, type, vol, f2) {
  const o = actx.createOscillator();
  const g = actx.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  g.connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}
function sfx(n) {
  if (!settings().sounds) return;
  const c = ensureAudio();
  if (!c) return;
  const t = c.currentTime + 0.01;
  switch (n) {
    case 'send': tone(520, t, 0.1, 'triangle', 0.06); tone(780, t + 0.06, 0.14, 'triangle', 0.05); break;
    case 'done': tone(660, t, 0.12, 'sine', 0.055); tone(880, t + 0.09, 0.14, 'sine', 0.05); tone(1320, t + 0.18, 0.2, 'sine', 0.04); break;
    case 'ask': tone(440, t, 0.12, 'sine', 0.06); tone(560, t + 0.14, 0.18, 'sine', 0.06); break;
    case 'ok': tone(520, t, 0.16, 'triangle', 0.07, 780); break;
    case 'no': tone(300, t, 0.2, 'sawtooth', 0.035, 180); break;
    case 'stop': tone(400, t, 0.12, 'triangle', 0.05, 240); break;
    case 'tick': tone(900, t, 0.05, 'sine', 0.03); break;
    case 'err': tone(170, t, 0.22, 'square', 0.04, 120); break;
    case 'toggle': tone(700, t, 0.06, 'sine', 0.04); break;
    default: break;
  }
}
document.addEventListener('pointerdown', () => { if (settings().sounds) ensureAudio(); }, { once: true });

/* ================= NOTIFICATIONS ================= */
function toast(type, msg, undoFn) {
  const box = $('#toasts');
  while (box.children.length >= 4) box.firstChild.remove();
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  const iconName = type === 'ok' ? 'check' : (type === 'err' || type === 'warn') ? 'alert' : 'info';
  t.innerHTML = ic(iconName, 17) + '<span class="t-msg">' + msg + '</span>' + (undoFn ? '<button class="t-undo">Annuler</button>' : '')
    + '<button class="t-x" aria-label="Fermer">' + ic('x', 13) + '</button><span class="t-bar"></span>';
  const kill = () => {
    if (t.classList.contains('out')) return;
    t.classList.add('out');
    setTimeout(() => t.remove(), 240);
  };
  t.querySelector('.t-x').addEventListener('click', kill);
  if (undoFn) t.querySelector('.t-undo').addEventListener('click', () => { undoFn(); sfx('toggle'); kill(); });
  t.querySelector('.t-bar').addEventListener('animationend', kill);
  box.appendChild(t);
  sfx(type === 'err' ? 'err' : 'tick');
}

/* ================= CONFIRMATION ================= */
let modalFn = null;
let modalCancelFn = null;
function openConfirm(title, text, label, fn, onCancel) {
  $('#modalTitle').textContent = title;
  $('#modalText').textContent = text;
  $('#modalOk').innerHTML = ic('check', 14) + esc(label);
  modalFn = fn;
  modalCancelFn = onCancel || null;
  const w = $('#modalWrap');
  w.classList.add('open');
  w.setAttribute('aria-hidden', 'false');
  $('#modalOk').focus();
}
function closeModal(cancelled) {
  const w = $('#modalWrap');
  w.classList.remove('open');
  w.setAttribute('aria-hidden', 'true');
  if (cancelled && modalCancelFn) modalCancelFn();
  modalFn = null;
  modalCancelFn = null;
}

/* ================= PRESSE-PAPIERS ET ENREGISTREMENT ================= */
async function copyText(text) {
  if (await act('copy', { text }) !== undefined) toast('ok', 'Copié dans le presse-papiers.');
}
async function saveFile(name, text) {
  const res = await act('saveText', { name, text });
  if (res && res.saved) {
    sfx('done');
    toast('ok', 'Enregistré : <b>' + esc(res.saved) + '</b>');
  }
  return res;
}
