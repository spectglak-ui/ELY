'use strict';
/* ================= PAGE MODULES (CAPACITÉS & ADAPTATEURS LORA) ================= */

let pendingLoraApplyId = null;

function allTargetModelOptions() {
  const srv = S.server;
  if (!srv) return [];
  const opts = [];
  const seen = new Set();
  for (const m of (srv.installed || [])) {
    seen.add(m.name);
    opts.push({ value: m.name, label: m.name + ' (installé)' });
  }
  for (const lm of (srv.local_models || [])) {
    if (lm.ollama_tag && seen.has(lm.ollama_tag)) continue;
    if (seen.has(lm.name)) continue;
    seen.add(lm.name);
    opts.push({ value: lm.name, label: lm.name + ' (' + lm.library + ' local)' });
  }
  return opts;
}

function syncTargetSelect() {
  const sel = $('#modTargetSelect');
  if (!sel) return;
  const opts = allTargetModelOptions();
  const current = S.modTarget && opts.some((o) => o.value === S.modTarget)
    ? S.modTarget
    : (settings().model && opts.some((o) => o.value === settings().model) ? settings().model : (opts[0] ? opts[0].value : ''));
  S.modTarget = current;
  setHTML(sel, opts.length
    ? opts.map((o) => '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>').join('')
    : '<option value="">Aucun modèle installé</option>');
  if (current) sel.value = current;
}

function compatChip(compat) {
  const cls = compat.fit === 'recommended' ? 'ok'
    : compat.fit === 'compatible' ? 'acc'
      : compat.fit === 'warn' ? 'warn' : 'err';
  return '<span class="chip ' + cls + '">' + esc(compat.label) + '</span>';
}

function moduleActionHTML(item, target) {
  const id = esc(item.id);
  if (item.job && !item.job.done) {
    return '<span class="eval-line"><span class="cdot"></span><span>' + esc(item.job.status || 'Installation…') + '</span></span>'
      + '<button class="btn icon sm" data-act="mod-cancel" data-id="' + id + '" aria-label="Annuler">' + ic('x', 13) + '</button>';
  }
  if (item.kind === 'lora') {
    let html = '';
    if (item.custom && item.supported_formats && item.supported_formats.includes('gguf')) {
      const canOllama = S.server && S.server.engine.kind === 'ollama' && S.server.engine.running
        && target && target.name && item.compat.fit !== 'incompatible';
      html += '<button class="btn acc sm" data-act="lora-open-apply" data-id="' + id + '"'
        + (canOllama ? '' : ' disabled title="Sélectionne un modèle Ollama compatible"') + '>' + ic('layers', 12) + 'Appliquer dans Ollama</button>';
    }
    if (item.custom) {
      html += '<button class="btn icon sm ghost-red" data-act="lora-del" data-id="' + id + '" aria-label="Retirer">' + ic('trash', 13) + '</button>';
    }
    return html || '<span class="chip">Guide de compatibilité</span>';
  }
  // Capacité pour Bunny
  if (item.installed) {
    let html = '';
    if (item.tool_name) {
      html += item.enabled
        ? '<button class="btn acc sm" data-act="mod-toggle" data-id="' + id + '" data-on="0">' + ic('check', 12) + 'Actif pour Bunny</button>'
        : '<button class="btn sm" data-act="mod-toggle" data-id="' + id + '" data-on="1">' + ic('play', 12) + 'Activer</button>';
    } else {
      html += '<span class="chip ok">' + ic('check', 11) + 'Installé</span>';
    }
    if (item.runtime === 'python') {
      html += '<button class="btn icon sm ghost-red" data-act="mod-uninstall" data-id="' + id + '" title="Désinstaller les paquets Python" aria-label="Désinstaller">' + ic('trash', 13) + '</button>';
    }
    return html;
  }
  const blocked = item.compat && item.compat.fit === 'incompatible';
  return '<button class="btn acc sm" data-act="mod-install" data-id="' + id + '"'
    + (blocked ? ' disabled title="' + esc(item.compat.reason) + '"' : '') + '>' + ic('download', 13) + 'Installer</button>';
}

function moduleCardHTML(item, target) {
  const isLora = item.kind === 'lora';
  const active = item.kind === 'capability' && item.enabled;
  const dim = item.compat && item.compat.fit === 'incompatible';
  const libs = (item.libraries || [item.library]).map((l) => '<span class="chip lib">' + esc(l) + '</span>').join('');
  const kindChip = isLora
    ? '<span class="chip kind-lora">Adaptateur LoRA</span>'
    : '<span class="chip kind-cap">Capacité Bunny</span>';
  const families = isLora && item.target_families && item.target_families.length
    ? '<span class="chip">Famille : ' + esc(item.target_families.join(', ')) + '</span>' : '';
  return '<article class="mod-card' + (active ? ' active-mod' : '') + (dim ? ' dim' : '') + '">'
    + '<span class="m-icon" style="color:' + (isLora ? 'var(--violet)' : 'var(--cyan)') + '">' + ic(isLora ? 'sparkles' : 'layers', 20) + '</span>'
    + '<div class="m-info">'
    + '<div class="m-name">' + esc(item.name) + ' ' + kindChip + ' ' + compatChip(item.compat) + '</div>'
    + '<div class="mod-badges" style="margin-top:6px">' + libs + families + (item.tool_name ? '<span class="chip">Outil : ' + esc(item.tool_name) + '</span>' : '') + '</div>'
    + '<div class="m-sub" style="margin-top:7px">' + esc(item.summary) + '</div>'
    + '<div class="mod-compat"><span>' + esc(item.compat.reason) + '</span>' + (item.details ? '<span>· ' + esc(item.details) + '</span>' : '') + '</div>'
    + (item.job && item.job.error ? '<div class="warn-note">' + esc(item.job.error) + '</div>' : '')
    + '</div>'
    + '<div class="mod-actions">' + moduleActionHTML(item, target) + '</div></article>';
}

function renderModulesView(force = false) {
  const data = S.modData;
  if (!data) return;
  const sig = JSON.stringify([S.modTab, data]);
  if (!force && sig === S.modSig) return;
  S.modSig = sig;
  const t = data.target || {};
  const py = data.python || {};
  const targetChips = t.name
    ? '<span class="chip acc">' + esc(t.name) + '</span>'
      + '<span class="chip">Famille : ' + esc(t.family) + '</span>'
      + '<span class="chip lib">Format : ' + esc(t.format) + '</span>'
      + '<span class="chip ' + (t.tools ? 'ok' : 'warn') + '">' + (t.tools ? 'Outils natifs' : 'Sans outils natifs') + '</span>'
      + '<span class="chip ' + (t.vision ? 'ok' : 'warn') + '">' + (t.vision ? 'Vision intégrée' : 'Sans vision') + '</span>'
    : '<span class="chip warn">Aucun modèle ciblé — installe ou importe un modèle</span>';
  const pyChip = py.venv_ready
    ? '<span class="chip ok">Env. Python ELY prêt</span>'
    : py.system_found
      ? '<span class="chip">' + esc(py.system_python) + ' détecté (venv créé à la demande)</span>'
      : '<span class="chip warn">Python 3 absent (modules Node.js disponibles)</span>';
  setHTML('#modTargetSummary', '<div><b style="font-size:13.5px">Compatibilité calculée pour ce modèle</b>'
    + '<div class="chips" style="margin-top:8px">' + targetChips + '</div></div>'
    + '<div class="chips">' + pyChip + '</div>');

  const isLora = S.modTab === 'lora';
  $$('[data-act="mod-tab"]').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.modTab));
  $('#modLoraActions').hidden = !isLora;
  setHTML('#modKindHint', isLora
    ? 'Les <b>Adaptateurs LoRA</b> (<code>PEFT</code>, <code>GGUF LoRA</code>, <code>Adapters</code>) modifient les poids d\u2019un modèle précis : ils doivent correspondre à sa famille et à son format.'
    : 'Les <b>Capacités pour Bunny</b> ajoutent de nouveaux outils locaux à ton agent (OCR, RAG, NLP, vision, génération d\u2019images, voix…) avec la librairie adaptée à ta machine.');

  const list = isLora ? (data.loras || []) : (data.capabilities || []);
  setHTML('#modList', list.length
    ? list.map((item) => moduleCardHTML(item, t)).join('')
    : '<div class="empty-state"><p>Aucun module dans cette catégorie.</p></div>');
}

let modRefreshPromise = null;
let modRefreshPendingForce = false;
async function refreshModules(force = false) {
  if (force) modRefreshPendingForce = true;
  if (modRefreshPromise) return modRefreshPromise;
  modRefreshPromise = (async () => {
    syncTargetSelect();
    const doForce = modRefreshPendingForce;
    modRefreshPendingForce = false;
    const data = await act('modulesView', { model: S.modTarget, refresh: doForce }, { quiet: true });
    if (data) {
      S.modData = data;
      renderModulesView(false);
    }
  })().finally(() => { modRefreshPromise = null; });
  return modRefreshPromise;
}

async function installModule(id) {
  const res = await act('moduleInstall', { id });
  if (res === undefined) return;
  if (res.immediate) {
    toast('ok', 'Module activé pour Bunny.');
    sfx('done');
  } else {
    toast('info', 'Installation des librairies en cours dans l\u2019environnement ELY…');
    sfx('toggle');
  }
  await refreshModules();
}

async function toggleModule(id, enabled) {
  if (await act('moduleToggle', { id, enabled }) !== undefined) {
    sfx('toggle');
    toast('ok', enabled ? 'Outil activé pour Bunny.' : 'Outil désactivé.');
    await refreshModules();
  }
}

function uninstallModule(id) {
  openConfirm('Désinstaller ce module Python ?', 'Les librairies de ce module seront retirées de l\u2019environnement isolé d\u2019ELY.', 'Désinstaller', async () => {
    if (await act('moduleUninstall', { id }) !== undefined) {
      toast('info', 'Module désinstallé.');
      await refreshModules();
    }
  });
}

async function pickLocalLora(folder) {
  const res = await act('loraPick', { folder });
  if (!res || res.cancelled) return;
  toast('ok', 'Adaptateur LoRA ajouté : <b>' + esc(res.entry.name) + '</b> (' + esc(res.entry.family) + ')');
  sfx('done');
  await refreshModules();
}

async function removeLocalLoraItem(id) {
  if (await act('loraRemove', { id }) !== undefined) {
    toast('info', 'Adaptateur retiré.');
    await refreshModules();
  }
}

function openLoraApplyModal(id) {
  const item = S.modData && (S.modData.loras || []).find((l) => l.id === id);
  const target = S.modData && S.modData.target;
  if (!item || !target || !target.name) return;
  pendingLoraApplyId = id;
  $('#loraApplyDesc').textContent = 'Créer une nouvelle variante Ollama basée sur « ' + target.name + ' » avec l\u2019adaptateur « ' + item.name + ' ».';
  $('#loraApplyTag').value = (target.name.replace(/:/g, '-') + '-' + item.name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 60);
  const w = $('#loraApplyModal');
  w.classList.add('open');
  w.setAttribute('aria-hidden', 'false');
}

function closeLoraApplyModal() {
  pendingLoraApplyId = null;
  const w = $('#loraApplyModal');
  w.classList.remove('open');
  w.setAttribute('aria-hidden', 'true');
}

async function confirmLoraApply() {
  if (!pendingLoraApplyId || !S.modData || !S.modData.target) return;
  const newTag = $('#loraApplyTag').value.trim();
  const res = await act('loraApplyOllama', { loraId: pendingLoraApplyId, baseModel: S.modData.target.name, newTag });
  if (res === undefined) return;
  closeLoraApplyModal();
  S.localImportWatch = true;
  toast('info', 'Création de la variante <b>' + esc(res.tag) + '</b> en cours…');
  await refreshState();
}
