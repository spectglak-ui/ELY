'use strict';
// Agenda de rappels et tâches planifiées d'ELY (~/.ely/schedules.json) :
// au démarrage, ponctuel (date/heure), tous les jours ou certains jours de la semaine.
const crypto = require('node:crypto');

const config = require('./config');

const FILE = 'schedules.json';
const NAMES = ['schedule_create', 'schedule_list', 'schedule_delete'];
const SENSITIVE = ['schedule_create', 'schedule_delete'];
const CADENCES = ['startup', 'once', 'daily', 'weekly'];
const ACTIONS = ['reminder', 'agent', 'media'];

const tool = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

function definitions() {
  return [
    tool('schedule_create', 'Crée un rappel ou une tâche planifiée dans l\u2019agenda ELY (au démarrage, à une heure précise, tous les jours ou certains jours).', {
      title: { type: 'string', description: 'Titre court du rappel ou de la tâche' },
      cadence: { type: 'string', enum: CADENCES, description: 'startup (au démarrage), once (une fois), daily (tous les jours), weekly (jours précis)' },
      time: { type: 'string', description: 'Heure HH:MM (ex. 08:30), ou vide pour startup' },
      date: { type: 'string', description: 'Pour cadence=once : date AAAA-MM-JJ' },
      days: { type: 'array', items: { type: 'integer' }, description: 'Pour cadence=weekly : jours 0=dimanche .. 6=samedi (ex. [1,2,3,4,5])' },
      action: { type: 'string', enum: ACTIONS, description: 'reminder (notification/voix), agent (consigne exécutée par Bunny), media (musique Spotify/plateforme)' },
      payload: { type: 'string', description: 'Message du rappel, consigne pour Bunny, ou nom de playlist/musique pour media' },
    }, ['title', 'cadence', 'action']),
    tool('schedule_list', 'Liste tous les rappels et tâches planifiées de l\u2019agenda ELY.', {}, []),
    tool('schedule_delete', 'Supprime une tâche planifiée par son identifiant.', {
      id: { type: 'string', description: 'Identifiant de la tâche' },
    }, ['id']),
  ];
}

function load() {
  const list = config.load(FILE, []);
  return Array.isArray(list) ? list : [];
}

function save(list) {
  config.save(FILE, list);
  return list;
}

function normalizeTime(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const m = /^(\d{1,2})[h:](\d{2})$/i.exec(text);
  if (!m) throw new Error('Heure invalide : utilise le format HH:MM (ex. 08:30).');
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) throw new Error('Heure hors limites (00:00 à 23:59).');
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function normalizeDate(raw) {
  const text = String(raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error('Date invalide : utilise le format AAAA-MM-JJ.');
  return text;
}

function createTask(input = {}) {
  const title = String(input.title || '').trim().slice(0, 120);
  if (!title) throw new Error('Titre manquant.');
  const cadence = CADENCES.includes(input.cadence) ? input.cadence : 'daily';
  const action = ACTIONS.includes(input.action) ? input.action : 'reminder';
  const time = cadence === 'startup' ? '' : normalizeTime(input.time || '09:00');
  const date = cadence === 'once' ? normalizeDate(input.date || new Date().toISOString().slice(0, 10)) : '';
  const days = cadence === 'weekly'
    ? [...new Set((Array.isArray(input.days) ? input.days : [1]).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
    : [];
  if (cadence === 'weekly' && !days.length) throw new Error('Indique au moins un jour (0=dim .. 6=sam).');
  const payload = String(input.payload || title).trim().slice(0, 1500);
  const entry = {
    id: crypto.randomUUID().slice(0, 8),
    title,
    cadence,
    time,
    date,
    days,
    action,
    payload,
    enabled: true,
    last_run: '',
    created_at: new Date().toISOString(),
  };
  const list = load();
  list.push(entry);
  save(list);
  return entry;
}

function toggleTask(id, enabled) {
  const list = load().map((t) => (t.id === id ? { ...t, enabled: !!enabled } : t));
  save(list);
  return list;
}

function deleteTask(id) {
  const before = load();
  const next = before.filter((t) => t.id !== id);
  if (next.length === before.length) throw new Error('Tâche planifiée introuvable.');
  save(next);
  return next;
}

function dateKey(now) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function timeKey(now) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(now.getHours())}:${p(now.getMinutes())}`;
}

/** Retourne les tâches qui doivent se déclencher à l'instant `now` (ou au démarrage si `isStartup`). */
function collectDue(now = new Date(), { isStartup = false } = {}) {
  const today = dateKey(now);
  const hhmm = timeKey(now);
  const dow = now.getDay();
  const stamp = `${today} ${hhmm}`;
  const list = load();
  const due = [];
  let dirty = false;

  for (const task of list) {
    if (!task.enabled) continue;
    if (task.cadence === 'startup') {
      if (isStartup) {
        due.push(task);
        task.last_run = stamp;
        dirty = true;
      }
      continue;
    }
    if (task.time !== hhmm) continue;
    if (task.last_run === stamp) continue;
    if (task.cadence === 'once') {
      if (task.date === today) {
        due.push(task);
        task.last_run = stamp;
        task.enabled = false;
        dirty = true;
      }
    } else if (task.cadence === 'daily') {
      due.push(task);
      task.last_run = stamp;
      dirty = true;
    } else if (task.cadence === 'weekly' && Array.isArray(task.days) && task.days.includes(dow)) {
      due.push(task);
      task.last_run = stamp;
      dirty = true;
    }
  }
  if (dirty) save(list);
  return due;
}

function prepare(name, args) {
  args = args && typeof args === 'object' ? args : {};
  if (name === 'schedule_list') return { name, display: 'Lire l\u2019agenda et les tâches planifiées' };
  if (name === 'schedule_delete') return { name, id: String(args.id || ''), display: `Supprimer la tâche #${args.id || ''}` };
  if (name === 'schedule_create') {
    const title = String(args.title || '').trim() || 'Rappel';
    const when = args.cadence === 'startup' ? 'au démarrage'
      : args.cadence === 'once' ? `le ${args.date || 'aujourd\u2019hui'} à ${args.time || '09:00'}`
        : `${args.cadence || 'daily'} à ${args.time || '09:00'}`;
    return { name, input: args, display: `Planifier « ${title} » (${when}, action ${args.action || 'reminder'})` };
  }
  throw new Error(`Outil agenda inconnu : ${name}`);
}

function execute(name, prep) {
  try {
    if (name === 'schedule_list') {
      const list = load();
      if (!list.length) return { ok: true, text: 'Aucune tâche planifiée dans l\u2019agenda.' };
      return {
        ok: true,
        text: list.map((t) => `- [${t.id}] ${t.title} (${t.cadence}${t.time ? ' ' + t.time : ''}${t.date ? ' ' + t.date : ''}, ${t.action}, ${t.enabled ? 'actif' : 'inactif'}) : ${t.payload}`).join('\n'),
      };
    }
    if (name === 'schedule_create') {
      const created = createTask(prep.input);
      return { ok: true, text: `Tâche planifiée créée [${created.id}] : ${created.title} (${created.cadence} ${created.time || ''}).` };
    }
    if (name === 'schedule_delete') {
      deleteTask(prep.id);
      return { ok: true, text: `Tâche [${prep.id}] supprimée.` };
    }
    return { ok: false, text: `Erreur : outil inconnu ${name}` };
  } catch (err) {
    return { ok: false, text: `Erreur : ${err.message}` };
  }
}

module.exports = {
  NAMES,
  SENSITIVE,
  CADENCES,
  ACTIONS,
  definitions,
  load,
  save,
  createTask,
  toggleTask,
  deleteTask,
  collectDue,
  prepare,
  execute,
};
