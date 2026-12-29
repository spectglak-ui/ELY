'use strict';
/* ================= PAGE MODÈLES ================= */
const C = { lime: '#c6f24e', violet: '#a78bfa', cyan: '#53d4f0', carrot: '#ff8a3d', green: '#3ddc97', grid: 'rgba(160,175,210,.09)', tx3: '#6b7590' };
const FAMILIES = [
  ['qwen', 'Alibaba', '#ff8a3d'], ['gemma', 'Google', '#3ddc97'], ['gpt-oss', 'OpenAI', '#c6f24e'],
  ['lfm', 'Liquid AI', '#a78bfa'], ['devstral', 'Mistral AI', '#ffc14d'], ['mistral', 'Mistral AI', '#ffc14d'],
  ['llama', 'Meta', '#53d4f0'], ['phi', 'Microsoft', '#f471b5'], ['deepseek', 'DeepSeek', '#a78bfa'],
];
function familyOf(tag) {
  const t = String(tag).toLowerCase();
  const f = FAMILIES.find(([prefix]) => t.startsWith(prefix));
  return f ? { name: f[1], hue: f[2] } : { name: 'Autre', hue: C.cyan };
}
function paramsOf(tag) {
  const m = String(tag).split(':')[1] || '';
  const mm = m.match(/^(\d+(?:\.\d+)?)b/i);
  return mm ? mm[1].replace('.', ',') + 'B' : '';
}
const FIT = {
  gpu: ['Carte graphique', 'ok'],
  mixte: ['Mixte', 'warn'],
  cpu: ['Processeur', 'warn'],
  trop_grand: ['Trop grand', 'err'],
};
function ringSVG(score, size, r, estimated) {
  const circ = 2 * Math.PI * r;
  const has = score !== null && score !== undefined;
  const len = has ? (clamp(score, 0, 100) / 100) * circ : 0;
  const hue = !has ? 'var(--tx3)' : score >= 75 ? 'var(--lime)' : score >= 50 ? 'var(--cyan)' : 'var(--violet)';
  return '<span class="ring-wrap" style="width:' + size + 'px;height:' + size + 'px"><svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '">'
    + '<circle class="track" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke-width="4"/>'
    + '<circle class="val" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke="' + hue + '" stroke-width="4" style="stroke-dasharray:' + len + ' ' + circ + ';--len:' + len + '"/></svg>'
    + '<span class="ring-num' + (estimated ? ' est' : '') + '">' + (has ? Math.round(score) : '—') + '</span></span>';
}
const isPulling = (row) => !!(row.pull && !row.pull.done);

/** Fusionne la sélection d'ELY (avec ses estimations) et ce qui est installé. */
function modelRows() {
  const srv = S.server;
  if (!srv) return [];
  const inst = new Map(installedList().map((m) => [m.name, m]));
  if (srv.engine.kind === 'openai') {
    // Serveur externe : seuls les modèles qu'il sert existent pour ELY, il n'y a rien à installer.
    const rows = installedList().map((m) => ({
      tag: m.name, name: m.name, size: m.size_gb, adv: null, inst: m, pick: null, pull: null,
      summary: 'Modèle servi par ton serveur. Lance un test pour mesurer sa vitesse et sa fiabilité d’agent sur ta machine.',
    }));
    for (const r of rows) {
      r.fam = familyOf(r.tag);
      r.params = '';
      r.measured = r.inst.result ? r.inst.result.score : null;
      r.est = null;
      r.rank = r.measured !== null ? r.measured : -1;
    }
    return rows;
  }
  const picks = new Map(((srv.advice && srv.advice.picks) || []).map((p) => [p.tag, p.label]));
  const localByTag = new Map();
  const extraLocals = [];
  for (const lm of (srv.local_models || [])) {
    if (lm.ollama_tag && inst.has(lm.ollama_tag)) localByTag.set(lm.ollama_tag, lm);
    else extraLocals.push(lm);
  }
  const rows = [];
  const seen = new Set();
  for (const a of (srv.advice ? srv.advice.models : [])) {
    seen.add(a.tag);
    rows.push({ tag: a.tag, name: a.name, size: a.size, summary: a.summary, adv: a, inst: inst.get(a.tag) || null, pick: picks.get(a.tag) || null, local: localByTag.get(a.tag) || null });
  }
  for (const m of installedList()) {
    if (seen.has(m.name)) continue;
    const lm = localByTag.get(m.name) || null;
    rows.push({
      tag: m.name, name: m.name, size: m.size_gb,
      summary: lm ? 'Modèle local importé (' + lm.library + ') prêt dans Ollama.' : 'Modèle installé en dehors de la sélection d’ELY.',
      adv: null, inst: m, pick: null, local: lm,
    });
  }
  for (const lm of extraLocals) {
    rows.push({
      tag: 'local:' + lm.id, name: lm.name, size: lm.size_gb,
      summary: lm.format === 'basalt'
        ? 'Modèle local Basalt (.basalt) sur ta machine. Lance Basalt (Serveur OpenAI) pour discuter avec lui.'
        : 'Fichier .gguf présent sur ta machine. Importe-le dans Ollama ou utilise-le via llama.cpp / LM Studio.',
      adv: null, inst: null, pick: null, local: lm,
    });
  }
  const pulls = srv.pulls || {};
  for (const r of rows) {
    r.pull = pulls[r.tag] || null;
    r.fam = familyOf(r.local ? (r.local.family || r.name) : r.tag);
    r.params = paramsOf(r.tag);
    r.measured = r.inst && r.inst.result ? r.inst.result.score : null;
    r.est = r.adv && r.adv.mode !== 'trop_grand' ? Math.round(r.adv.score * 10) : null;
    r.rank = r.measured !== null ? r.measured : r.est !== null ? r.est : (r.local ? 1 : -1);
  }
  return rows;
}
const activeModelTag = () => {
  const list = installedList();
  const chosen = settings().model;
  return list.some((m) => m.name === chosen) ? chosen : (list[0] ? list[0].name : '');
};
const jobBusy = () => !!(S.server && (S.server.chat_busy || (S.server.eval_job && S.server.eval_job.running) || (S.server.engine_test && S.server.engine_test.running)));

function pullPercent(p) {
  return p.total > 0 ? clamp((p.completed / p.total) * 100, 0, 100) : 0;
}
function pullSpeedText(tag) {
  const t = S.pullTrack[tag];
  return t && t.speed > 0.05 ? fmtDec(t.speed, t.speed < 10 ? 1 : 0) + ' Mo/s' : '';
}
function pullLabel(p) {
  return p.total > 0 ? Math.floor(pullPercent(p)) + ' %' : '…';
}

function evalHere(row) {
  const job = S.server && S.server.eval_job;
  return !!(job && job.running && job.model === row.tag);
}
function rowActions(row, drawer) {
  const sz = drawer ? '' : ' sm';
  const tag = esc(row.tag);
  if (isPulling(row)) {
    return '<div class="dl-block"><div class="dl-top"><span class="dl-pct">' + pullLabel(row.pull) + '</span><span class="dl-speed">' + esc(pullSpeedText(row.tag) || row.pull.status) + '</span></div>'
      + '<div class="dl-bar"><div class="dl-fill" style="width:' + pullPercent(row.pull) + '%"></div></div></div>'
      + '<button class="btn icon sm" data-act="cancel-dl" data-tag="' + tag + '" aria-label="Annuler le téléchargement">' + ic('x', 13) + '</button>';
  }
  if (row.inst) {
    const active = row.tag === activeModelTag();
    const testing = evalHere(row);
    const busy = jobBusy();
    let html = '';
    if (testing) {
      html += '<span class="eval-line"><span class="cdot"></span><span data-eval-step>' + esc(S.server.eval_job.step) + '</span></span>'
        + '<button class="btn icon sm" data-act="cancel-eval" aria-label="Annuler le test">' + ic('x', 13) + '</button>';
      return html;
    }
    html += active
      ? '<span class="chip acc"><span class="cdot"></span>Actif</span>'
      : '<button class="btn acc' + sz + '" data-act="use-model" data-tag="' + tag + '">' + ic('play', 12) + 'Utiliser</button>';
    html += '<button class="btn' + sz + '" data-act="eval-model" data-tag="' + tag + '"' + (busy ? ' disabled' : '') + ' title="Mesure la vitesse et la fiabilité de ce modèle sur ta machine">' + ic('gauge', 13) + (row.inst.result ? 'Retester' : 'Tester') + '</button>';
    if (S.server.engine.managed !== false) {
      html += '<button class="btn icon sm ghost-red" data-act="del-model" data-tag="' + tag + '" aria-label="Supprimer ' + esc(row.name) + '"' + (busy ? ' disabled' : '') + '>' + ic('trash', 13) + '</button>';
    }
    return html;
  }
  if (row.local && !row.inst) {
    let html = '';
    if (row.local.format === 'basalt') {
      html += '<button class="btn acc' + sz + '" data-act="use-basalt-local" data-id="' + esc(row.local.id) + '">' + ic('play', 12) + 'Utiliser avec Basalt</button>';
    } else if (row.local.format === 'gguf') {
      const canOllama = S.server.engine.kind === 'ollama' && S.server.engine.running && !S.server.local_import.running;
      html += '<button class="btn acc' + sz + '" data-act="import-local-ollama" data-id="' + esc(row.local.id) + '"' + (canOllama ? '' : ' disabled title="Lance Ollama pour importer ce .gguf"') + '>' + ic('download', 12) + 'Importer dans Ollama</button>';
    }
    if (drawer) html += '<button class="btn" data-act="open-model-modules" data-tag="' + esc(row.name) + '">' + ic('layers', 13) + 'Modules compatibles</button>';
    html += '<button class="btn icon sm ghost-red" data-act="del-local-model" data-id="' + esc(row.local.id) + '" aria-label="Retirer de la liste" title="Retirer de la liste">' + ic('trash', 13) + '</button>';
    return html;
  }
  const blocked = row.adv && row.adv.mode === 'trop_grand' ? 'Ce modèle est trop grand pour ta machine.'
    : row.adv && !row.adv.disk_ok ? 'Il n’y a pas assez de place libre sur le disque.' : '';
  const engineOk = S.server.engine.running;
  const reason = blocked || (engineOk ? '' : 'Lance d’abord le moteur Ollama.');
  return '<button class="btn' + (drawer ? ' acc' : '') + sz + '" data-act="dl-model" data-tag="' + tag + '"' + (reason ? ' disabled title="' + esc(reason) + '"' : '') + '>'
    + ic('download', 13) + 'Installer' + (drawer ? ' (' + fmtGo(row.size) + ')' : '') + '</button>';
}
function rowChips(row) {
  let html = '<span class="chip">' + esc(row.fam.name) + '</span>';
  if (row.local) html += '<span class="chip lib">' + esc(row.local.library) + '</span>';
  if (row.pick) html += '<span class="chip pick">' + esc(row.pick) + '</span>';
  if (row.local && !row.local.exists) html += '<span class="chip err">Fichier déplacé</span>';
  if (row.adv) {
    if (row.adv.mode === 'trop_grand') html += '<span class="chip err">Trop grand</span>';
    else if (!row.inst && !row.adv.disk_ok) html += '<span class="chip err">Disque insuffisant</span>';
    else html += '<span class="chip ' + FIT[row.adv.mode][1] + '">' + FIT[row.adv.mode][0] + '</span>';
  }
  return html;
}
function rowMeta(row) {
  const parts = [];
  if (row.params) parts.push(row.params);
  if (row.size) parts.push(fmtGo(row.size));
  const tps = row.inst && row.inst.result ? row.inst.result.tokens_per_second : null;
  if (tps) parts.push(fmtDec(tps, 1) + ' tokens/s mesurés');
  else if (row.adv && row.adv.est_tokens) parts.push('≈ ' + fmtDec(row.adv.est_tokens, 0) + ' tokens/s estimés');
  if (row.inst && !row.inst.tools) parts.push('sans outils');
  if (row.inst && row.inst.vision) parts.push('lit les images');
  return parts.join(' · ');
}
function modelCardHTML(row) {
  const dim = row.adv && !row.inst && (row.adv.mode === 'trop_grand' || !row.adv.disk_ok);
  const measured = row.measured !== null;
  const score = measured ? row.measured : row.est;
  const cap = measured ? 'mesurée' : score !== null ? 'estimée' : '';
  const active = row.inst && row.tag === activeModelTag();
  return '<article class="model-card' + (dim ? ' dim' : '') + (active ? ' active-model' : '') + '" data-tag="' + esc(row.tag) + '" tabindex="0" role="button" aria-label="Détails de ' + esc(row.name) + '">'
    + '<span class="m-icon" style="background:linear-gradient(135deg,' + row.fam.hue + '22,' + row.fam.hue + '08);color:' + row.fam.hue + '">' + ic('box', 20) + '</span>'
    + '<div class="m-info"><div class="m-name">' + esc(row.name) + rowChips(row) + '</div><div class="m-meta">' + esc(rowMeta(row)) + '</div><div class="m-sub">' + esc(row.summary) + '</div></div>'
    + '<div class="m-ring">' + ringSVG(score, 46, 17, !measured) + (cap ? '<span class="ring-cap">' + cap + '</span>' : '') + '</div>'
    + '<div class="m-actions">' + rowActions(row, false) + '</div></article>';
}

function visibleRows() {
  let list = modelRows();
  const q = S.mSearch.trim().toLowerCase();
  if (q) list = list.filter((r) => r.name.toLowerCase().includes(q) || r.tag.toLowerCase().includes(q) || r.fam.name.toLowerCase().includes(q));
  const filter = isExternal() ? 'all' : S.mFilter;
  if (filter === 'installed') list = list.filter((r) => (r.inst || r.local) && !isPulling(r));
  if (filter === 'available') list = list.filter((r) => !r.inst && !r.local && !isPulling(r));
  if (filter === 'downloading') list = list.filter(isPulling);
  if (S.mSort === 'score') list.sort((a, b) => b.rank - a.rank || a.size - b.size);
  if (S.mSort === 'size-asc') list.sort((a, b) => a.size - b.size);
  if (S.mSort === 'size-desc') list.sort((a, b) => b.size - a.size);
  if (S.mSort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}
function modelsSignature(list) {
  const srv = S.server;
  return JSON.stringify([
    S.mFilter, S.mSort, S.mSearch, activeModelTag(), srv.engine.running, srv.engine.kind, srv.engine_test.running,
    srv.eval_job.running, srv.eval_job.model, srv.chat_busy, !!srv.advice,
    srv.local_import && srv.local_import.running,
    (srv.local_models || []).map((m) => [m.id, m.ollama_tag, m.exists]),
    list.map((r) => [r.tag, r.pick, !!r.inst, r.measured, r.est, r.pull ? [r.pull.done, r.pull.error, r.pull.total > 0] : 0, r.inst ? [r.inst.tools, r.inst.vision] : 0]),
  ]);
}
function renderModels(force) {
  if (!S.server) return;
  const list = visibleRows();
  const sig = modelsSignature(list);
  if (force || sig !== S.modelsSig) {
    S.modelsSig = sig;
    const box = $('#modelList');
    const keepFocus = document.activeElement && document.activeElement.closest && document.activeElement.closest('#modelList');
    const focusTag = keepFocus ? document.activeElement.dataset.tag : null;
    $('#fchips').hidden = isExternal();
    box.innerHTML = list.length
      ? list.map(modelCardHTML).join('')
      : '<div class="empty-state">' + bunnyMini(64, BUNNY_FUR, BUNNY_EYE) + '<p>' + (S.server.advice ? 'Aucun modèle ne correspond. Bunny a cherché partout.' : 'ELY détecte encore ta machine…') + '</p></div>';
    if (focusTag) {
      const again = box.querySelector('.model-card[data-tag="' + CSS.escape(focusTag) + '"]');
      if (again) again.focus({ preventScroll: true });
    }
    $$('#fchips .fchip').forEach((c) => c.classList.toggle('active', c.dataset.f === S.mFilter));
    const n = installedList().length;
    $('#modelsCount').textContent = list.length + ' modèle' + (list.length > 1 ? 's' : '') + ' affiché' + (list.length > 1 ? 's' : '') + ' · ' + n + ' installé' + (n > 1 ? 's' : '')
      + (S.server.advice && !isExternal() ? ' · sélection vérifiée le ' + fmtDate(S.server.catalog_date) : '');
  }
  renderStorage();
  renderLocalImportProgress();
  updatePullsInPlace();
  renderDrawerIfOpen();
}
function renderLocalImportProgress() {
  const job = S.server && S.server.local_import;
  const card = $('#localImportCard');
  if (!card) return;
  card.hidden = !(job && job.running);
  if (job && job.running) {
    $('#localImportTitle').textContent = 'Import dans Ollama : ' + job.name;
    $('#localImportStep').textContent = job.step || 'En cours…';
  }
}
function fmtDate(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[3] + '/' + m[2] + '/' + m[1] : '—';
}
function fmtStamp(stamp) {
  const m = String(stamp || '').match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/);
  return m ? m[3] + '/' + m[2] + '/' + m[1] + ' à ' + m[4] + ':' + m[5] : '—';
}
function renderStorage() {
  const hw = S.server.hardware;
  $('#storageBox').hidden = S.server.engine.kind === 'openai';
  const used = installedList().reduce((s, m) => s + (m.size_gb || 0), 0);
  const free = hw ? hw.disk_free_gb : 0;
  const total = used + free;
  $('#storageFill').style.width = total > 0 ? clamp((used / total) * 100, 1, 100) + '%' : '0%';
  $('#storageText').textContent = hw ? fmtGo(used) + ' de modèles · ' + fmtGo(free) + ' libres' : '—';
}
/** Met à jour les barres de téléchargement sans reconstruire la liste. */
function updatePullsInPlace() {
  const pulls = S.server.pulls || {};
  for (const [tag, p] of Object.entries(pulls)) {
    if (p.done) continue;
    const card = $('#modelList .model-card[data-tag="' + CSS.escape(tag) + '"]');
    if (card) {
      const f = card.querySelector('.dl-fill');
      if (f) {
        f.style.width = pullPercent(p) + '%';
        card.querySelector('.dl-pct').textContent = pullLabel(p);
        card.querySelector('.dl-speed').textContent = pullSpeedText(tag) || p.status;
      }
    }
    if (S.drawerTag === tag) {
      const dp = $('#drawerDlPct');
      if (dp) dp.textContent = pullLabel(p) + (pullSpeedText(tag) ? ' · ' + pullSpeedText(tag) : '');
      const df = $('#drawerDlFill');
      if (df) df.style.width = pullPercent(p) + '%';
    }
  }
  const job = S.server.eval_job;
  if (job.running) {
    $$('[data-eval-step]').forEach((el) => { if (el.textContent !== job.step) el.textContent = job.step; });
  }
}

/* ---------- Carte de benchmark ---------- */
function renderBench() {
  const srv = S.server;
  const job = srv.bench_job;
  const bench = srv.bench;
  const hw = srv.hardware;
  const summary = srv.advice ? srv.advice.summary : '';
  let title;
  let sub;
  let btn;
  let btnDisabled = false;
  if (job.running) {
    title = 'Benchmark en cours…';
    sub = 'Ne lance pas d’autre programme lourd pendant la mesure.';
    btn = 'En cours…';
    btnDisabled = true;
  } else if (bench) {
    title = 'Benchmark de ta machine';
    sub = 'Mesuré le ' + fmtStamp(bench.date) + '. ' + summary;
    btn = 'Relancer le benchmark';
  } else {
    title = 'Évalue ta machine';
    sub = 'Sans benchmark, les notes sont des estimations d’après ta configuration'
      + (hw ? ' (' + hw.cpu.threads + ' threads, ' + fmtInt(hw.ram_gb) + ' Go de mémoire)' : '') + '. ' + summary;
    btn = 'Lancer le benchmark';
  }
  if (job.error && !job.running) sub = 'Le benchmark a échoué : ' + job.error;
  setHTML('#benchTitle', esc(title));
  setHTML('#benchSub', esc(sub));
  setHTML('#benchBtnTxt', esc(btn));
  const b = $('#benchBtn');
  b.disabled = btnDisabled || !!(srv.chat_busy);
  $('#benchProg').hidden = !job.running;
  if (job.running) {
    $('#benchFill').style.width = clamp(job.percent, 0, 100) + '%';
    setHTML('#benchStep', esc(job.step) + ' · ' + Math.round(job.percent) + ' %');
  }
  const stats = bench && !job.running ? [
    ['Mémoire', fmtDec(bench.memory_gbps, 1) + ' Go/s'],
    ['Processeur (1 cœur)', fmtInt(bench.cpu_single_mbps) + ' Mo/s'],
    ['Processeur (tous les cœurs)', fmtInt(bench.cpu_multi_mbps) + ' Mo/s'],
    ['Disque (écriture)', fmtInt(bench.disk_write_mbps) + ' Mo/s'],
  ] : [];
  setHTML('#benchStats', stats.map(([k, v]) => '<span class="chip"><b style="font-weight:600;color:var(--tx)">' + esc(v) + '</b>&nbsp;' + esc(k) + '</span>').join(''));
}

/* ---------- Tiroir de détail ---------- */
function openDrawer(tag) {
  S.drawerTag = tag;
  S.drawerSig = '';
  renderDrawer();
  const w = $('#drawerWrap');
  w.classList.add('open');
  document.body.classList.add('drawer-open');
  w.setAttribute('aria-hidden', 'false');
}
function closeDrawer() {
  S.drawerTag = null;
  const w = $('#drawerWrap');
  document.body.classList.remove('drawer-open');
  w.classList.remove('open');
  w.setAttribute('aria-hidden', 'true');
}
function renderDrawerIfOpen() {
  if (S.drawerTag) renderDrawer();
}
function benchRow(label, value, pct, hue, text) {
  return '<div class="bench-row"><div class="bench-top"><span class="bk">' + esc(label) + '</span><span class="bv">' + esc(text) + '</span></div>'
    + '<div class="bench-bar"><div class="bench-fill" data-w="' + clamp(pct, 0, 100) + '" style="background:' + hue + '"></div></div></div>';
}
function renderDrawer() {
  const row = modelRows().find((r) => r.tag === S.drawerTag);
  if (!row) {
    closeDrawer();
    return;
  }
  const sig = JSON.stringify([row.tag, !!row.inst, row.measured, row.inst && row.inst.result && row.inst.result.date, row.pull ? [row.pull.done, row.pull.error] : 0,
    activeModelTag() === row.tag, jobBusy(), S.server.eval_job.running, S.server.engine.running]);
  if (sig === S.drawerSig) return;
  const firstOpen = !S.drawerSig;
  S.drawerSig = sig;
  const hue = row.fam.hue;
  const result = row.inst ? row.inst.result : null;
  const a = row.adv;
  $('#drawerHead').innerHTML = '<span class="m-icon" style="background:linear-gradient(135deg,' + hue + '22,' + hue + '08);color:' + hue + '">' + ic('box', 20) + '</span>'
    + '<div style="flex:1;min-width:0"><div class="m-name" style="font-size:16px">' + esc(row.name) + '</div><div class="m-meta">' + esc(row.fam.name + (row.params ? ' · ' + row.params : '')) + '</div></div>'
    + '<button class="btn icon" data-act="drawer-close" aria-label="Fermer">' + ic('x', 15) + '</button>';

  const measured = row.measured !== null;
  const score = measured ? row.measured : row.est;
  let body = '<div class="d-score">' + ringSVG(score, 64, 26, !measured) + '<div class="d-score-txt"><b>' + (score === null ? 'Pas de note' : 'Note ELY ' + Math.round(score) + '/100') + '</b>'
    + (measured ? 'Mesurée sur cette machine le ' + esc(fmtStamp(result.date)) + '.'
      : score !== null ? 'Estimée d’après ta configuration. Utilise « Tester » après l’installation pour la mesurer.'
        : a && a.mode === 'trop_grand' ? 'Ce modèle dépasse la mémoire de ta machine.' : 'Installe le modèle puis lance un test pour obtenir une note.') + '</div></div>';
  body += '<p class="d-desc">' + esc(row.summary) + '</p><div style="margin-top:18px">';
  if (result) {
    const tools = result.tool_total ? (result.tool_passed / result.tool_total) * 100 : 0;
    const logic = result.logic_total ? (result.logic_passed / result.logic_total) * 100 : 0;
    body += benchRow('Outils', 0, tools, 'var(--violet)', result.tool_passed + '/' + result.tool_total)
      + benchRow('Logique', 0, logic, 'var(--cyan)', result.logic_passed + '/' + result.logic_total)
      + benchRow('Vitesse', 0, (result.tokens_per_second / 25) * 100, 'var(--lime)', fmtDec(result.tokens_per_second, 1) + ' tokens/s');
  } else if (a) {
    body += benchRow('Qualité générale (estimée)', 0, a.general * 10, 'var(--violet)', fmtDec(a.general, 1) + '/10')
      + benchRow('Code (estimé)', 0, a.code * 10, 'var(--cyan)', fmtDec(a.code, 1) + '/10')
      + benchRow('Adéquation à ta machine', 0, a.factor * 100, 'var(--lime)', Math.round(a.factor * 100) + ' %');
  }
  body += '</div><div class="meta-grid">'
    + '<div class="meta-cell"><div class="mk">Paramètres</div><div class="mv">' + esc(row.params || '—') + '</div></div>'
    + '<div class="meta-cell"><div class="mk">Taille disque</div><div class="mv">' + (row.size ? fmtGo(row.size) : '—') + '</div></div>'
    + '<div class="meta-cell"><div class="mk">Mémoire conseillée</div><div class="mv">' + (a ? fmtGo(a.need_gb) : '—') + '</div></div>'
    + '<div class="meta-cell"><div class="mk">Exécution</div><div class="mv">' + (a ? (a.disk_ok || row.inst ? FIT[a.mode][0] : 'Disque insuffisant') : '—') + '</div></div>'
    + '<div class="meta-cell"><div class="mk">Outils</div><div class="mv">' + (row.inst ? (row.inst.tools ? 'Oui' : 'Non') : '—') + '</div></div>'
    + '<div class="meta-cell"><div class="mk">Réflexion</div><div class="mv">' + (row.inst ? (row.inst.thinking ? 'Oui' : 'Non') : '—') + '</div></div>'
    + '<div class="meta-cell"><div class="mk">Images</div><div class="mv">' + (row.inst ? (row.inst.vision ? 'Oui' : 'Non') : '—') + '</div></div></div>';
  if (result && result.details && result.details.length) {
    const groups = [['outils', 'Tests d’outils'], ['logique', 'Tests de logique']];
    body += '<div class="test-list">';
    for (const [g, label] of groups) {
      const items = result.details.filter((d) => d.group === g);
      if (!items.length) continue;
      body += '<h4>' + esc(label) + '</h4>' + items.map((d) => '<div class="t ' + (d.passed ? 'ok' : 'no') + '">' + ic(d.passed ? 'check' : 'x', 14) + esc(d.name) + '</div>').join('');
    }
    body += '</div>';
  }
  if (isPulling(row)) {
    body += '<p class="d-desc">Téléchargement en cours : <b id="drawerDlPct" style="color:var(--cyan)">' + esc(pullLabel(row.pull)) + '</b></p>'
      + '<div class="bench-bar"><div class="bench-fill" id="drawerDlFill" style="width:' + pullPercent(row.pull) + '%;background:var(--cyan)"></div></div>';
  }
  if (row.inst && !row.local) {
    body += '<div style="margin-top:14px"><button class="btn sm" data-act="open-model-modules" data-tag="' + esc(row.tag) + '">' + ic('layers', 13) + 'Modules & LoRA compatibles</button></div>';
  }
  $('#drawerBody').innerHTML = body;
  $('#drawerFoot').innerHTML = rowActions(row, true).replace(/ sm"/g, '"');
  const fills = $$('#drawerBody .bench-fill[data-w]');
  if (firstOpen) {
    requestAnimationFrame(() => requestAnimationFrame(() => fills.forEach((b) => { b.style.width = b.dataset.w + '%'; })));
  } else {
    fills.forEach((b) => { b.style.width = b.dataset.w + '%'; });
  }
}

/* ---------- Actions ---------- */
async function installModel(tag) {
  const res = await act('pull', { tag });
  if (res === undefined) return;
  const row = modelRows().find((r) => r.tag === tag);
  toast('info', 'Téléchargement de <b>' + esc(row ? row.name : tag) + '</b>…');
  sfx('toggle');
  await refreshState();
}
async function cancelInstall(tag) {
  if (await act('cancelPull', { tag }) !== undefined) {
    toast('info', 'Téléchargement annulé.');
    await refreshState();
  }
}
function removeModel(tag) {
  const row = modelRows().find((r) => r.tag === tag);
  if (!row || !row.inst) return;
  openConfirm('Supprimer ce modèle ?', row.name + ' (' + fmtGo(row.size) + ') sera retiré du disque. Tu pourras le retélécharger plus tard.', 'Supprimer', async () => {
    if (await act('deleteModel', { tag }) !== undefined) {
      toast('warn', '<b>' + esc(row.name) + '</b> supprimé du disque.');
      sfx('toggle');
      await refreshState();
    }
  });
}
async function useModel(tag) {
  const row = modelRows().find((r) => r.tag === tag);
  if (await saveSettings({ model: tag }, { flash: false })) {
    sfx('ok');
    toast('ok', 'Modèle actif : <b>' + esc(row ? row.name : tag) + '</b>');
    bunnyFor('happy', 2200, 'Je passe sur ' + (row ? row.name : tag) + ' !');
  }
}
async function evalModel(tag) {
  if (await act('evaluate', { tag }) !== undefined) {
    toast('info', 'Test lancé : quelques minutes selon ta machine. Tu peux rester sur cette page.');
    await refreshState();
  }
}
async function runBenchmark() {
  if (await act('benchmark', {}) !== undefined) {
    toast('info', 'Benchmark lancé…');
    await refreshState();
  }
}

/* ---------- Import de modèle local (.gguf / .basalt) ---------- */
let pickedLocalInfo = null;
let scannedLocalList = [];

function showLocalPreview(info) {
  pickedLocalInfo = info;
  $('#localModelPreview').hidden = !info;
  $('#locImportConfirm').disabled = !info;
  if (!info) return;
  $('#locPrevPath').textContent = info.path;
  $('#locPrevLib').textContent = info.library + (info.architecture ? ' (' + info.architecture + ')' : '');
  $('#locPrevFam').textContent = info.family;
  $('#locPrevSize').textContent = fmtGo(info.size_gb);
  $('#locImportName').value = info.format === 'gguf' ? info.suggested_tag : info.name;
  const isGguf = info.format === 'gguf';
  $('#locOllamaOpt').hidden = !isGguf;
  $('#locImportOllama').checked = isGguf && S.server && S.server.engine.kind === 'ollama';
  $('#locBasaltHint').hidden = isGguf;
}

function openLocalImportModal() {
  showLocalPreview(null);
  $('#localScanList').hidden = true;
  $('#localScanList').innerHTML = '';
  const w = $('#localImportModal');
  w.classList.add('open');
  w.setAttribute('aria-hidden', 'false');
}

function closeLocalImportModal() {
  const w = $('#localImportModal');
  w.classList.remove('open');
  w.setAttribute('aria-hidden', 'true');
}

async function pickLocalModelFile() {
  const res = await act('localModelPick', {});
  if (!res || res.cancelled) return;
  showLocalPreview(res.info);
}

async function scanLocalModelsOnDisk() {
  const res = await act('localModelScan', {});
  if (!res) return;
  scannedLocalList = res.found || [];
  const box = $('#localScanList');
  box.hidden = false;
  if (!scannedLocalList.length) {
    box.innerHTML = '<div style="padding:8px;font-size:12px;color:var(--tx3)">Aucun fichier .gguf ou .basalt trouvé dans Téléchargements, Documents, ~/.cache/huggingface ou ~/.lmstudio. Utilise « Parcourir sur ma machine… ».</div>';
    return;
  }
  box.innerHTML = scannedLocalList.map((m, idx) => '<div class="scan-item"><div><b>' + esc(m.name) + ' <span class="chip lib">' + esc(m.library) + '</span> <span class="chip">' + fmtGo(m.size_gb) + '</span></b>'
    + '<span>' + esc(m.path) + '</span></div>'
    + '<button class="btn sm acc" data-act="select-scanned-model" data-idx="' + idx + '">Choisir</button></div>').join('');
}

function selectScannedModel(idx) {
  const info = scannedLocalList[idx];
  if (info) showLocalPreview(info);
}

async function confirmLocalImport() {
  if (!pickedLocalInfo) return;
  const name = $('#locImportName').value.trim() || pickedLocalInfo.name;
  const importToOllama = pickedLocalInfo.format === 'gguf' && $('#locImportOllama').checked;
  const res = await act('localModelImport', { path: pickedLocalInfo.path, name, importToOllama });
  if (res === undefined) return;
  closeLocalImportModal();
  if (res.immediate) {
    toast('ok', '<b>' + esc(res.entry.name) + '</b> ajouté à ta bibliothèque.');
    sfx('done');
  } else {
    S.localImportWatch = true;
    toast('info', 'Import dans Ollama lancé pour <b>' + esc(res.tag) + '</b>…');
    sfx('toggle');
  }
  await refreshState();
}

async function importLocalEntryToOllama(id) {
  const entry = (S.server.local_models || []).find((m) => m.id === id);
  if (!entry) return;
  const res = await act('localModelImport', { path: entry.path, name: entry.name, importToOllama: true });
  if (res !== undefined && !res.immediate) {
    S.localImportWatch = true;
    toast('info', 'Import dans Ollama lancé pour <b>' + esc(res.tag) + '</b>…');
    await refreshState();
  }
}

async function useBasaltLocalModel(id) {
  const res = await act('localModelUseBasalt', { id });
  if (!res) return;
  sfx('ok');
  toast('ok', 'Basalt configuré pour <b>' + esc(res.entry.name) + '</b> (Serveur OpenAI).');
  await refreshState();
}

function removeLocalModelEntry(id) {
  const entry = (S.server.local_models || []).find((m) => m.id === id);
  if (!entry) return;
  openConfirm('Retirer ce modèle de la liste ?', entry.name + ' sera retiré de la liste ELY. Le fichier sur ton disque reste intact.', 'Retirer', async () => {
    if (await act('localModelRemove', { id }) !== undefined) {
      toast('info', 'Modèle retiré de la liste.');
      await refreshState();
    }
  });
}
