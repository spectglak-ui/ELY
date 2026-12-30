'use strict';
/* ================= RÉGLAGES ================= */
let savedT = null;
function savedFlash() {
  const p = $('#savedPill');
  p.classList.add('show');
  clearTimeout(savedT);
  savedT = setTimeout(() => p.classList.remove('show'), 1600);
}
function paintRange(el) {
  const min = +el.min;
  const max = +el.max;
  el.style.setProperty('--val', ((+el.value - min) / (max - min)) * 100 + '%');
}
function syncSoundBtns() {
  const on = settings().sounds;
  for (const id of ['#soundBtn', '#soundBtnM']) {
    const b = $(id);
    if (!b) continue;
    b.innerHTML = ic(on ? 'volume' : 'mute', 17);
    b.classList.toggle('off', !on);
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'Couper le son' : 'Activer le son');
    b.title = on ? 'Son activé — cliquer pour couper' : 'Son coupé — cliquer pour activer';
  }
  $('#swSound').setAttribute('aria-checked', String(on));
}
/** Reflète les réglages enregistrés dans toute l'interface. */
function applySettings() {
  const s = settings();
  document.documentElement.dataset.accent = s.accent;
  document.body.classList.toggle('compact', s.density === 'compact');
  document.body.classList.toggle('no-anim', !s.animations);
  $('#swAnim').setAttribute('aria-checked', String(s.animations));
  $('#swThinkDef').setAttribute('aria-checked', String(s.think));
  if ($('#swUniversalTools')) $('#swUniversalTools').setAttribute('aria-checked', String(s.universal_tools !== false));
  const cmpSel = $('#setCompanionModel');
  if (cmpSel && S.server) {
    const list = installedList();
    const html = '<option value="">Même modèle que l’atelier</option>' + list.map((m) => '<option value="' + esc(m.name) + '">' + esc(m.name) + '</option>').join('');
    setHTML(cmpSel, html);
    cmpSel.value = list.some((m) => m.name === s.companion_model) ? s.companion_model : '';
  }
  $('#setPolicy').value = s.policy;
  $('#setCtx').value = String(s.num_ctx);
  const temp = $('#setTemp');
  if (document.activeElement !== temp) {
    temp.value = s.temperature;
    $('#setTempVal').textContent = fmtDec(s.temperature, 2);
  }
  paintRange(temp);
  const dir = $('#setWorkdir');
  if (document.activeElement !== dir) dir.value = s.workspace;
  $$('.swatch[data-accent]').forEach((b) => b.classList.toggle('active', b.dataset.accent === s.accent));
  $$('.seg [data-density]').forEach((b) => b.classList.toggle('active', b.dataset.density === s.density));
  syncSoundBtns();
  updateWorkdir();
  updateWdHint();
  updateCtx();
  renderEngineSettings();
  renderWebSettings();
  renderFileSettings();
  if (S.server) updateModelSelect();
}
/** Enregistre un ou plusieurs réglages ; l'interface bouge tout de suite et revient en arrière en cas d'échec. */
async function saveSettings(changes, { flash = true } = {}) {
  if (!S.server) return false;
  const before = S.server.settings;
  S.server.settings = { ...before, ...changes };
  applySettings();
  const res = await act('settings', changes);
  if (res === undefined) {
    S.server.settings = before;
    applySettings();
    return false;
  }
  S.server.settings = res.settings;
  applySettings();
  if (flash) savedFlash();
  return true;
}

/* ---------- Moteur d'IA ---------- */
function renderEngineSettings() {
  const s = settings();
  const external = s.engine === 'openai';
  $$('[data-act="engine-kind"]').forEach((b) => b.classList.toggle('active', b.dataset.kind === s.engine));
  $('#engOpenai').hidden = !external;
  setHTML('#engHint', external ? 'ELY discute avec un serveur que tu lances toi-même.' : 'Ollama installe et lance les modèles pour toi.');
  const url = $('#setEngUrl');
  if (document.activeElement !== url) url.value = s.engine_url || '';
  const model = $('#setEngModel');
  if (document.activeElement !== model) model.value = s.engine_model || '';
  $('#setEngKey').placeholder = s.engine_key_set ? 'Clé enregistrée — écris-en une autre pour la remplacer' : 'Aucune clé';
  $('#engKeyClear').hidden = !s.engine_key_set;
}
const PROBE_ICON = { ok: 'check', warn: 'alert', fail: 'x' };
function probeSummary(steps) {
  const by = Object.fromEntries(steps.map((step) => [step.id, step.status]));
  if (by.reach === 'fail' || by.stream === 'fail') return { level: 'err', text: 'Le serveur ne peut pas être utilisé tel quel.' };
  if (by.tools === 'fail') return { level: 'warn', text: 'Bunny pourra discuter, mais pas utiliser d’outils.' };
  if (by.tools === 'warn') return { level: 'warn', text: 'Le serveur répond, mais l’appel d’outils n’est pas confirmé.' };
  return { level: 'ok', text: 'Ton serveur est prêt pour Bunny.' };
}
function renderEngineTest() {
  const job = S.server.engine_test || { running: false, done: false, steps: [], error: '' };
  const btn = $('#engTestBtn');
  btn.disabled = job.running || S.server.engine.kind !== 'openai' || S.server.chat_busy || S.server.eval_job.running;
  setHTML('#engTestTxt', job.running ? 'Test en cours…' : job.steps.length ? 'Tester à nouveau' : 'Tester la connexion');
  $('#engTestCancel').hidden = !job.running;
  setHTML('#engTestList', job.steps.map((step) => '<div class="p ' + step.status + '">'
    + (step.status === 'run' ? '<span class="cdot"></span>' : ic(PROBE_ICON[step.status], 16))
    + '<div><b>' + esc(step.label) + '</b>' + (step.detail ? '<span class="d">' + esc(step.detail) + '</span>' : '') + '</div></div>').join(''));
  setHTML('#engTestNote', esc(job.error || (job.done && !job.running && job.steps.length ? probeSummary(job.steps).text : '')));
}
async function setEngineKind(kind) {
  if (settings().engine === kind) return;
  if (await saveSettings({ engine: kind })) {
    sfx('toggle');
    await refreshState();
    toast('ok', kind === 'openai' ? 'ELY utilise ton serveur compatible OpenAI.' : 'ELY utilise Ollama.');
  }
}
async function changeEngineField(input, field) {
  const value = input.value.trim();
  if (value !== (settings()[field] || '')) await saveSettings({ [field]: value });
  input.value = settings()[field] || '';
  await refreshState();
}
async function usePreset(url) {
  if (await saveSettings({ engine_url: url })) {
    $('#setEngUrl').value = settings().engine_url;
    await refreshState();
  }
}
/** La clé part directement au programme : elle n'est jamais gardée dans l'interface. */
async function saveEngineKey(input) {
  const value = input.value.trim();
  input.value = '';
  if (!value) return;
  if (await act('settings', { engine_key: value }) !== undefined) {
    await refreshState();
    savedFlash();
    toast('ok', 'Clé API enregistrée sur cet ordinateur.');
  }
}
async function clearEngineKey() {
  if (await act('settings', { engine_key: '' }) !== undefined) {
    await refreshState();
    savedFlash();
    toast('info', 'Clé API effacée.');
  }
}
async function runEngineTest() {
  if (await act('engineTest', {}) !== undefined) {
    sfx('toggle');
    await refreshState();
  }
}

/* ---------- Fichiers et commandes ---------- */
function renderFileSettings() {
  const s = settings();
  const rows = (s.folders || []).map((folder) => '<div class="folder-row"><span class="p-path">' + esc(folder.path) + '</span>'
    + '<span class="selectwrap"><select data-path="' + esc(folder.path) + '" aria-label="Droits sur ce dossier">'
    + '<option value="read"' + (folder.write ? '' : ' selected') + '>Lecture seule</option>'
    + '<option value="write"' + (folder.write ? ' selected' : '') + '>Lecture et modification</option></select>' + ic('chevd', 14) + '</span>'
    + '<button class="btn icon sm" data-act="folder-remove" data-path="' + esc(folder.path) + '" aria-label="Retirer ce dossier" title="Retirer">' + ic('x', 13) + '</button></div>');
  setHTML('#folderList', rows.join('') || '<span class="empty">Aucun : seul l’atelier est lu sans demander.</span>');
  $('#shellRow').hidden = !S.server || S.server.platform !== 'win32';
  $$('[data-act="shell"]').forEach((b) => b.classList.toggle('active', b.dataset.shell === s.shell));
  $('#setSteps').value = String(s.max_steps);
}
async function changeFolders(action, args) {
  const res = await act(action, args);
  // Refusé : la liste affichée revient à ce qui est enregistré.
  if (res === undefined) $('#folderList').__html = '';
  else if (res.settings) {
    S.server.settings = res.settings;
    savedFlash();
  }
  applySettings();
}

/* ---------- Accès web ---------- */
function renderWebSettings() {
  const s = settings();
  const on = !!s.web;
  const provider = s.web_provider || 'ollama';
  const searx = provider === 'searxng';
  const ddg = provider === 'duckduckgo';
  $('#swWeb').setAttribute('aria-checked', String(on));
  $('#webOptions').hidden = !on;
  $$('[data-act="web-provider"]').forEach((b) => b.classList.toggle('active', b.dataset.provider === provider));
  $('#webOllama').hidden = searx || ddg;
  $('#webSearx').hidden = !searx;
  const url = $('#setWebUrl');
  if (document.activeElement !== url) url.value = s.web_url || '';
  $('#setWebKey').placeholder = s.web_key_set ? 'Clé enregistrée — écris-en une autre pour la remplacer' : 'Aucune clé';
  $('#webKeyClear').hidden = !s.web_key_set;
  setHTML('#webHint', ddg ? 'Recherche gratuite sans clé API via DuckDuckGo.'
    : searx ? 'Ton instance SearXNG.' : 'Les recherches partent vers ollama.com.');
  const ready = ddg ? true : searx ? !!s.web_url : !!s.web_key_set;
  setHTML('#webStatus', ready ? 'Bunny peut chercher et lire des pages.'
    : 'Bunny peut lire une page dont tu donnes l’adresse. Pour chercher, ' + (searx ? 'indique l’adresse de ton SearXNG.' : 'ajoute ta clé ou choisis DuckDuckGo.'));
  setHTML('#privacyHint', on ? 'Modèle local · accès web activé' : '100 % local · aucune donnée ne quitte ta machine');
}
async function setWeb(on) {
  if (await saveSettings({ web: on })) {
    sfx('toggle');
    toast('info', on ? 'Accès web activé.' : 'Accès web coupé.');
  }
}
async function setWebProvider(provider) {
  if (await saveSettings({ web_provider: provider })) sfx('toggle');
}
async function changeWebUrl(input) {
  const value = input.value.trim();
  if (value !== (settings().web_url || '')) await saveSettings({ web_url: value });
  input.value = settings().web_url || '';
}
/** Comme la clé du moteur : elle part au programme et n'est jamais gardée dans l'interface. */
async function saveWebKey(input) {
  const value = input.value.trim();
  input.value = '';
  if (!value) return;
  if (await act('settings', { web_key: value }) !== undefined) {
    await refreshState();
    savedFlash();
    toast('ok', 'Clé de recherche enregistrée sur cet ordinateur.');
  }
}
async function clearWebKey() {
  if (await act('settings', { web_key: '' }) !== undefined) {
    await refreshState();
    savedFlash();
    toast('info', 'Clé de recherche effacée.');
  }
}

/* ---------- Compétences et outils ---------- */
async function refreshExtensions() {
  const data = await act('extensions', {}, { quiet: true });
  if (!data) return;
  const row = (cls, icon, title, detail) => '<div class="p ' + cls + '">' + ic(icon, 16)
    + '<div><b>' + esc(title) + '</b><span class="d">' + esc(detail) + '</span></div></div>';
  const rows = [
    ...data.skills.map((s) => row('ok', 'sparkles', '/' + s.name, 'Compétence · ' + s.description)),
    ...data.tools.map((t) => row('ok', 'terminal', t.name, 'Outil' + (t.confirm ? '' : ' sans accord') + ' · ' + t.description + ' — ' + t.command)),
    ...data.errors.map((e) => row('fail', 'alert', e.file, e.error)),
  ];
  setHTML('#extList', rows.join('') || row('warn', 'info', 'Rien pour le moment', 'Clique sur « Ajouter les exemples » pour commencer.'));
}
async function addExtensionExamples() {
  const res = await act('extensionsExamples', {});
  if (res === undefined) return;
  await refreshExtensions();
  toast(res.added ? 'ok' : 'info', res.added ? 'Exemples ajoutés.' : 'Les exemples sont déjà là.');
}

/* ---------- Agenda & Tâches planifiées ---------- */
const DAY_NAMES = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const ACTION_LABELS = { reminder: 'Rappel', agent: 'Agent Bunny', media: 'Musique / Spotify' };

function renderAgenda(list) {
  const box = $('#agendaList');
  if (!box) return;
  const items = Array.isArray(list) ? list : (S.server && S.server.schedules) || [];
  if (!items.length) {
    setHTML(box, '<span class="empty">Aucune tâche planifiée.</span>');
    return;
  }
  setHTML(box, items.map((t) => {
    const when = t.cadence === 'startup' ? 'Au démarrage'
      : t.cadence === 'once' ? (t.date + ' à ' + t.time)
        : t.cadence === 'weekly' ? ((t.days || []).map((d) => DAY_NAMES[d]).join(', ') + ' à ' + t.time)
          : ('Tous les jours à ' + t.time);
    return '<div class="agenda-item">'
      + '<div><b>' + esc(t.title) + ' <span class="chip">' + esc(when) + '</span> <span class="chip lib">' + esc(ACTION_LABELS[t.action] || t.action) + '</span></b>'
      + '<span>' + esc(t.payload) + '</span></div>'
      + '<div class="btn-pair">'
      + '<button class="switch" data-act="sch-toggle" data-id="' + esc(t.id) + '" data-on="' + (t.enabled ? '0' : '1') + '" role="switch" aria-checked="' + (!!t.enabled) + '" aria-label="Activer/désactiver"></button>'
      + '<button class="btn icon sm ghost-red" data-act="sch-del" data-id="' + esc(t.id) + '" aria-label="Supprimer">' + ic('trash', 13) + '</button>'
      + '</div></div>';
  }).join(''));
}

function syncAgendaForm() {
  const cad = $('#schCadence') ? $('#schCadence').value : 'daily';
  if ($('#schTime')) $('#schTime').hidden = cad === 'startup';
  if ($('#schDate')) $('#schDate').hidden = cad !== 'once';
  if ($('#schDays')) $('#schDays').hidden = cad !== 'weekly';
}

async function addSchedule() {
  const title = $('#schTitle').value.trim();
  const cadence = $('#schCadence').value;
  const time = $('#schTime').value || '09:00';
  const date = $('#schDate').value || new Date().toISOString().slice(0, 10);
  const action = $('#schAction').value;
  const payload = $('#schPayload').value.trim() || title;
  const days = [...document.querySelectorAll('#schDays input:checked')].map((el) => Number(el.value));
  const res = await act('scheduleCreate', { title, cadence, time, date, days, action, payload });
  if (!res) return;
  $('#schTitle').value = '';
  $('#schPayload').value = '';
  sfx('done');
  toast('ok', 'Tâche planifiée ajoutée.');
  await refreshState();
  renderAgenda();
}

/* ---------- Mémoire persistante ---------- */
async function refreshMemory() {
  const res = await act('memoryGet', {}, { quiet: true });
  const box = $('#memoryInput');
  if (box && res && document.activeElement !== box) box.value = res.text || '';
}
async function saveMemoryText() {
  const box = $('#memoryInput');
  if (!box) return;
  const res = await act('memorySet', { text: box.value });
  if (!res) return;
  box.value = res.text || '';
  savedFlash();
  toast('ok', 'Mémoire enregistrée.');
}

/* ---------- Politique d'autorisation ---------- */
function onPolicyChange(select) {
  const value = select.value;
  if (value === 'all') {
    openConfirm('Tout autoriser ?',
      'Bunny pourra écrire des fichiers, exécuter des commandes et ouvrir des applications sans te demander. Une commande mal choisie peut effacer ou modifier des données de ta machine : les commandes ne sont limitées à aucun dossier. Ses outils de fichiers, eux, demandent toujours avant de lire hors des dossiers autorisés. Il te redemandera aussi ton accord autour du web : après une page lue, et avant d’envoyer quoi que ce soit s’il a lu tes fichiers.',
      'Tout autoriser',
      () => { saveSettings({ policy: 'all' }); sfx('toggle'); },
      () => { select.value = settings().policy; });
    return;
  }
  saveSettings({ policy: value });
  sfx('toggle');
}

/* ---------- Exports et zone sensible ---------- */
function conversationExport() {
  return {
    app: 'ELY Atelier',
    version: S.server ? S.server.version : '',
    date: new Date().toISOString(),
    modele: S.curModel || settings().model,
    messages: S.thread.filter((m) => !m.local).map((m) => {
      if (m.role === 'tool') return { role: 'outil', outil: m.tool.name, arguments: m.tool.args, statut: m.tool.status, resultat: m.tool.result };
      return { role: m.role, heure: new Date(m.ts).toISOString(), texte: m.text, statistiques: m.stats || undefined, interrompu: m.interrupted || undefined };
    }),
  };
}
async function exportWorkspaceFile() {
  const res = await act('exportWorkspace', {});
  if (res && res.saved) {
    sfx('done');
    toast('ok', 'Atelier exporté : <b>' + esc(res.saved) + '</b>');
  }
}
function wipeWorkspaceAsk() {
  if (!S.wsCount) {
    toast('info', 'L’atelier est déjà vide.');
    return;
  }
  openConfirm('Vider l’atelier ?',
    'Tous les fichiers du dossier de travail seront mis de côté. Tu pourras les récupérer avec « Annuler » dans la notification qui suit.',
    'Vider',
    async () => {
      const res = await act('workspaceWipe', {});
      if (res === undefined) return;
      await refreshWorkspace();
      if (!res.count) {
        toast('info', 'L’atelier est déjà vide.');
        return;
      }
      toast('warn', 'Atelier vidé', async () => {
        if (await act('workspaceRestore', { token: res.token }) !== undefined) {
          await refreshWorkspace();
          toast('ok', 'Atelier restauré.');
        }
      });
    });
}
function resetAppAsk() {
  openConfirm('Réinitialiser ELY ?',
    'Réglages, benchmark et notes des modèles seront effacés. Les modèles installés et les fichiers de l’atelier ne sont pas touchés.',
    'Réinitialiser',
    async () => {
      if (await act('resetAll', {}) === undefined) return;
      await refreshState();
      sfx('toggle');
      toast('warn', 'ELY a été réinitialisé', async () => {
        if (await act('undoReset', {}) !== undefined) {
          await refreshState();
          toast('ok', 'Réglages restaurés.');
        }
      });
    });
}
async function chooseWorkdir() {
  const res = await act('workspaceChoose', {});
  if (res && res.path) {
    await refreshState();
    await refreshWorkspace();
    savedFlash();
    toast('ok', 'Dossier de travail : <b>' + esc(res.path) + '</b>');
  }
}
async function changeWorkdir(input) {
  const value = input.value.trim();
  if (!value || value === settings().workspace) {
    input.value = settings().workspace;
    return;
  }
  if (await saveSettings({ workspace: value })) {
    await refreshWorkspace();
    toast('ok', 'Dossier de travail : <b>' + esc(settings().workspace) + '</b>');
  } else {
    input.value = settings().workspace;
  }
}
