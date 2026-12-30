'use strict';
/* ================= ÉTAT DU PROGRAMME ================= */
let stateAgain = false;
let stateFailures = 0;

/** Vitesse de téléchargement lissée, calculée à partir de deux relevés successifs. */
function trackPulls() {
  const now = performance.now();
  const pulls = S.server.pulls || {};
  for (const [tag, p] of Object.entries(pulls)) {
    if (p.done) continue;
    const t = S.pullTrack[tag] || (S.pullTrack[tag] = { t: now, c: p.completed, speed: 0 });
    const dt = (now - t.t) / 1000;
    if (dt >= 0.9) {
      const instant = Math.max(0, (p.completed - t.c) / dt) / 1e6;
      t.speed = t.speed ? t.speed * 0.6 + instant * 0.4 : instant;
      t.t = now;
      t.c = p.completed;
    }
  }
  for (const tag of Object.keys(S.pullTrack)) if (!pulls[tag] || pulls[tag].done) delete S.pullTrack[tag];
}
const modelLabel = (tag) => {
  const r = S.server && S.server.advice ? S.server.advice.models.find((m) => m.tag === tag) : null;
  return r ? r.name : tag;
};
/** Annonce ce qui vient de se terminer (téléchargement, test, benchmark). */
function announce(prev, st) {
  if (!prev) return;
  for (const [tag, p] of Object.entries(st.pulls || {})) {
    if (!p.done) {
      delete S.pullNotified[tag];
      continue;
    }
    if (S.pullNotified[tag]) continue;
    const was = (prev.pulls || {})[tag];
    S.pullNotified[tag] = true;
    if (!(S.pullWatch[tag] || (was && !was.done))) continue;
    delete S.pullWatch[tag];
    if (p.error) {
      toast('err', '<b>' + esc(modelLabel(tag)) + '</b> : ' + esc(p.error));
    } else if (p.status !== 'Annulé') {
      toast('ok', '<b>' + esc(modelLabel(tag)) + '</b> installé et prêt.');
      sfx('done');
    }
  }
  const job = st.eval_job;
  if ((prev.eval_job.running || S.evalWatch) && !job.running) {
    const tag = S.evalWatch || prev.eval_job.model;
    S.evalWatch = '';
    if (job.error) {
      toast(job.error === 'Test annulé.' ? 'info' : 'err', esc(job.error));
    } else {
      const m = st.installed.find((x) => x.name === tag);
      if (m && m.result) {
        toast('ok', '<b>' + esc(modelLabel(tag)) + '</b> obtient <b>' + m.result.score + '/100</b> sur ta machine.');
        sfx('done');
      }
    }
  }
  const test = st.engine_test;
  if (prev.engine_test && prev.engine_test.running && test && !test.running) {
    if (test.error) {
      toast(test.error === 'Test annulé.' ? 'info' : 'err', esc(test.error));
    } else {
      const summary = probeSummary(test.steps);
      toast(summary.level, esc(summary.text));
      sfx('done');
    }
  }
  const bench = st.bench_job;
  if ((prev.bench_job.running || S.benchWatch) && !bench.running) {
    S.benchWatch = false;
    if (bench.error) {
      toast('err', 'Benchmark échoué : ' + esc(bench.error));
    } else {
      toast('ok', 'Benchmark terminé : les estimations utilisent maintenant tes mesures.');
      sfx('done');
    }
  }
  const imp = st.local_import;
  if (((prev.local_import && prev.local_import.running) || S.localImportWatch) && imp && !imp.running && imp.done) {
    S.localImportWatch = false;
    if (imp.error) toast(imp.error.includes('Annulé') ? 'info' : 'err', esc(imp.error));
    else {
      toast('ok', '<b>' + esc(imp.name) + '</b> importé dans Ollama.');
      sfx('done');
    }
  }
  for (const [id, j] of Object.entries(st.module_jobs || {})) {
    const pj = (prev.module_jobs || {})[id];
    if (pj && !pj.done && j.done) {
      if (j.error) toast('err', esc(j.error));
      else { toast('ok', 'Module installé et prêt.'); sfx('done'); }
      if (S.page === 'modules') refreshModules(true);
    }
  }
}
function reconcileChat(st) {
  if (st.chat_busy && !S.streaming) {
    setStreaming(true);
    syncPendingUI();
  } else if (!st.chat_busy && S.streaming && performance.now() - S.streamStart > 3000) {
    setStreaming(false);
    syncPendingUI();
  }
}
/** Si le modèle choisi n'existe plus (ou si aucun n'est choisi), on prend le premier installé. */
function ensureModelChoice() {
  const list = installedList();
  const sig = list.map((m) => m.name).join('|') + '#' + settings().model;
  if (sig === S.modelChoiceSig) return;
  S.modelChoiceSig = sig;
  if (list.length && !list.some((m) => m.name === settings().model)) saveSettings({ model: list[0].name }, { flash: false });
}

let statePromise = null;
/** Relit l'état du programme. Si une lecture est déjà en cours, on la rejoue une fois terminée et on attend le même résultat. */
function refreshState() {
  if (statePromise) {
    stateAgain = true;
    return statePromise;
  }
  statePromise = (async () => {
    do {
      stateAgain = false;
      let st;
      try {
        st = await api('state', {});
        stateFailures = 0;
      } catch (err) {
        stateFailures += 1;
        if (stateFailures === 3) toast('err', 'ELY ne répond plus : ' + esc(err.message));
        continue;
      }
      const prev = S.server;
      S.server = st;
      trackPulls();
      announce(prev, st);
      reconcileChat(st);
      renderAll();
    } while (stateAgain);
  })().finally(() => { statePromise = null; });
  return statePromise;
}
function renderAll() {
  const sig = JSON.stringify(S.server.settings);
  if (sig !== S.settingsSig) {
    S.settingsSig = sig;
    applySettings();
  }
  ensureModelChoice();
  renderEngine();
  renderBanners();
  updateModelSelect();
  renderConfig();
  renderEngineTest();
  setHTML('#setFoot', 'ELY ' + esc(S.server.version) + ' · mascotte Bunny — bunny.json v1 · propulsé par ' + (isExternal() ? 'ton serveur OpenAI' : 'Ollama'));
  if (S.page === 'models') {
    renderBench();
    renderModels(false);
  }
  if (S.page === 'modules') {
    const modJobsRunning = Object.values(S.server.module_jobs || {}).some((j) => !j.done);
    if (modJobsRunning || !S.modData) refreshModules();
  }
  if (S.page === 'settings') renderAgenda(S.server.schedules);
  updateStatus();
  updateWdHint();
  renderJobs(S.server.jobs);
}

/* ================= NAVIGATION ================= */
function go(page) {
  S.page = page;
  stopMachine();
  $$('.nav-btn').forEach((b) => {
    const on = b.dataset.page === page;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  $$('.page').forEach((p) => p.classList.toggle('active', p.id === 'page-' + page));
  closeSb();
  if (page !== 'models') closeDrawer();
  if (page === 'machine') startMachine();
  if (page === 'agent') autoScroll(true);
  if (page === 'models' && S.server) {
    renderBench();
    renderModels(true);
  }
  if (page === 'modules') refreshModules();
  if (page === 'settings') {
    paintRange($('#setTemp'));
    refreshExtensions();
    refreshCompanion();
    renderAgenda();
    syncAgendaForm();
    refreshMemory();
  }
  saveUi();
  refreshState();
}
const openSb = () => { $('#sidebar').classList.add('open'); $('#sbScrim').classList.add('show'); };
const closeSb = () => { $('#sidebar').classList.remove('open'); $('#sbScrim').classList.remove('show'); };

/* ================= ÉVÉNEMENTS ================= */
document.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-page]');
  if (nav && !e.target.closest('[data-act]')) {
    go(nav.dataset.page);
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) {
    const card = e.target.closest('.model-card');
    if (card) openDrawer(card.dataset.tag);
    return;
  }
  if (el.disabled) return;
  const action = el.dataset.act; // « act » est la fonction qui appelle ELY
  const id = el.dataset.id;
  const tag = el.dataset.tag;
  switch (action) {
    case 'burger': openSb(); break;
    case 'close-sb': closeSb(); break;
    case 'sound': saveSettings({ sounds: !settings().sounds }).then(() => {
      if (settings().sounds) { sfx('toggle'); toast('info', 'Sons activés.'); } else toast('info', 'Sons coupés.');
    }); break;
    case 'think':
    case 'set-think': {
      const on = !settings().think;
      saveSettings({ think: on }).then(() => { sfx('toggle'); if (action === 'think') toast('info', on ? 'Réflexion approfondie activée.' : 'Réflexion approfondie désactivée.'); });
      break;
    }
    case 'set-anim': saveSettings({ animations: !settings().animations }).then(() => sfx('toggle')); break;
    case 'set-universal-tools': saveSettings({ universal_tools: !(settings().universal_tools !== false) }).then(() => sfx('toggle')); break;
    case 'new-conv': newConversation(); break;
    case 'open-chats': openChatsModal(); break;
    case 'close-chats': closeChatsModal(); break;
    case 'chat-load': loadChatFromHistory(id); break;
    case 'chat-del': act('chatDelete', { id }).then(refreshChatsList); break;
    case 'memory-save': saveMemoryText(); break;
    case 'send': if (S.streaming) stopChat(); else sendText($('#input').value); break;
    case 'send-screen': if (!S.streaming) sendText($('#input').value, { captureScreen: true }); break;
    case 'sch-add': addSchedule(); break;
    case 'sch-toggle': act('scheduleToggle', { id, enabled: el.dataset.on === '1' }).then(() => refreshState().then(() => renderAgenda())); break;
    case 'sch-del': act('scheduleDelete', { id }).then(() => refreshState().then(() => renderAgenda())); break;
    case 'chip': sendText(el.dataset.cmd); break;
    case 'jump': autoScroll(true); break;
    case 'copy-dir': copyText(settings().workspace); break;
    case 'copy-api': copyText(el.dataset.copy || ''); break;
    case 'copy': copyText(decodeURIComponent(el.dataset.copy || '')); break;
    case 'copy-args': { const m = findTool(id); if (m) copyText(toolCopyText(m.tool)); break; }
    case 'approve': decideTool(id, true); break;
    case 'approve-trust': decideTool(id, true, { trustDesktop: true }); break;
    case 'refuse': decideTool(id, false); break;
    case 'undo-tool': undoTool(id); break;
    case 'mfilter': S.mFilter = el.dataset.f; saveUi(); renderModels(true); sfx('toggle'); break;
    case 'use-model': useModel(tag); break;
    case 'dl-model': S.pullWatch[tag] = true; installModel(tag); break;
    case 'cancel-dl': cancelInstall(tag); break;
    case 'del-model': removeModel(tag); break;
    case 'eval-model': S.evalWatch = tag; evalModel(tag); break;
    case 'cancel-eval': act('cancelEvaluate', {}).then(refreshState); break;
    case 'benchmark': S.benchWatch = true; runBenchmark(); break;
    case 'drawer-close': closeDrawer(); break;
    case 'modal-cancel': closeModal(true); break;
    case 'modal-ok': { const fn = modalFn; closeModal(false); if (fn) fn(); break; }
    case 'accent': saveSettings({ accent: el.dataset.accent }).then(() => sfx('toggle')); break;
    case 'density': saveSettings({ density: el.dataset.density }).then(() => sfx('toggle')); break;
    case 'restart':
    case 'engine-action': engineAction(); break;
    case 'set-web': setWeb(!settings().web); break;
    case 'web-provider': setWebProvider(el.dataset.provider); break;
    case 'web-key-clear': clearWebKey(); break;
    case 'engine-kind': setEngineKind(el.dataset.kind); break;
    case 'engine-preset': usePreset(el.dataset.url); break;
    case 'engine-key-clear': clearEngineKey(); break;
    case 'engine-test': runEngineTest(); break;
    case 'engine-test-cancel': act('cancelEngineTest', {}).then(refreshState); break;
    case 'export-conv': saveFile('ely-conversation.json', JSON.stringify(conversationExport(), null, 2)); break;
    case 'export-vfs': exportWorkspaceFile(); break;
    case 'export-bunny': saveFile('bunny-ely.svg', bunnyStandaloneSVG()); break;
    case 'clear-vfs': wipeWorkspaceAsk(); break;
    case 'reset-app': resetAppAsk(); break;
    case 'choose-dir': chooseWorkdir(); break;
    case 'ext-open': act('extensionsOpen', {}); break;
    case 'ext-examples': addExtensionExamples(); break;
    case 'ext-refresh': refreshExtensions(); break;
    case 'open-dir': act('workspaceOpen', {}); break;
    case 'folder-add': changeFolders('folderAdd', {}); break;
    case 'folder-remove': changeFolders('folderRemove', { path: el.dataset.path }); break;
    case 'shell': saveSettings({ shell: el.dataset.shell }).then(() => sfx('toggle')); break;
    case 'job-stop': act('jobStop', { id: +id }); break;
    case 'open-local-import': openLocalImportModal(); break;
    case 'close-local-import': closeLocalImportModal(); break;
    case 'pick-local-model': pickLocalModelFile(); break;
    case 'scan-local-models': scanLocalModelsOnDisk(); break;
    case 'select-scanned-model': selectScannedModel(+el.dataset.idx); break;
    case 'confirm-local-import': confirmLocalImport(); break;
    case 'cancel-local-import': act('localModelCancel', {}).then(refreshState); break;
    case 'import-local-ollama': importLocalEntryToOllama(id); break;
    case 'use-basalt-local': useBasaltLocalModel(id); break;
    case 'del-local-model': removeLocalModelEntry(id); break;
    case 'open-model-modules': S.modTarget = tag; go('modules'); break;
    case 'mod-tab': S.modTab = el.dataset.tab; saveUi(); renderModulesView(true); sfx('toggle'); break;
    case 'mod-refresh': refreshModules(true); break;
    case 'mod-install': installModule(id); break;
    case 'mod-cancel': act('moduleCancel', { id }).then(refreshModules); break;
    case 'mod-toggle': toggleModule(id, el.dataset.on === '1'); break;
    case 'mod-uninstall': uninstallModule(id); break;
    case 'lora-pick-gguf': pickLocalLora(false); break;
    case 'lora-pick-peft': pickLocalLora(true); break;
    case 'lora-del': removeLocalLoraItem(id); break;
    case 'lora-open-apply': openLoraApplyModal(id); break;
    case 'close-lora-apply': closeLoraApplyModal(); break;
    case 'confirm-lora-apply': confirmLoraApply(); break;
    default: break;
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if ($('#modalWrap').classList.contains('open')) closeModal(true);
    else if ($('#chatsModal').classList.contains('open')) closeChatsModal();
    else if ($('#localImportModal').classList.contains('open')) closeLocalImportModal();
    else if ($('#loraApplyModal').classList.contains('open')) closeLoraApplyModal();
    else if ($('#drawerWrap').classList.contains('open')) closeDrawer();
    else closeSb();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tagName = (e.target.tagName || '').toLowerCase();
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return;
  if (e.key === '1') go('machine');
  if (e.key === '2') go('models');
  if (e.key === '3') go('modules');
  if (e.key === '4') go('agent');
  if (e.key === '5') go('settings');
  if (e.key === 'Enter') {
    const card = e.target.closest && e.target.closest('.model-card');
    if (card) openDrawer(card.dataset.tag);
  }
});
function bindControls() {
  const inp = $('#input');
  const grow = () => {
    inp.style.height = 'auto';
    inp.style.height = Math.min(160, inp.scrollHeight) + 'px';
    renderSendBtn();
  };
  inp.addEventListener('input', grow);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!S.streaming) sendText(inp.value);
    }
  });
  chatEl().addEventListener('scroll', () => {
    S.stick = nearBottom();
    if (S.stick) $('#jumpBtn').classList.remove('show');
  });
  $('#modelSelect').addEventListener('change', (e) => {
    const tag = e.target.value;
    if (tag) useModel(tag);
  });
  $('#modTargetSelect').addEventListener('change', (e) => {
    S.modTarget = e.target.value;
    refreshModules();
  });
  if ($('#setCompanionModel')) {
    $('#setCompanionModel').addEventListener('change', (e) => saveSettings({ companion_model: e.target.value }));
  }
  if ($('#schCadence')) $('#schCadence').addEventListener('change', syncAgendaForm);
  $('#modelSearch').addEventListener('input', (e) => { S.mSearch = e.target.value; renderModels(true); });
  $('#modelSort').addEventListener('change', (e) => { S.mSort = e.target.value; saveUi(); renderModels(true); });
  $('#setPolicy').addEventListener('change', (e) => onPolicyChange(e.target));
  $('#setCtx').addEventListener('change', (e) => saveSettings({ num_ctx: +e.target.value }));
  let tempTimer = null;
  $('#setTemp').addEventListener('input', (e) => {
    paintRange(e.target);
    $('#setTempVal').textContent = fmtDec(+e.target.value, 2);
    clearTimeout(tempTimer);
    tempTimer = setTimeout(() => saveSettings({ temperature: +e.target.value }), 300);
  });
  $('#setWorkdir').addEventListener('change', (e) => changeWorkdir(e.target));
  $('#setSteps').addEventListener('change', (e) => saveSettings({ max_steps: +e.target.value }));
  $('#folderList').addEventListener('change', (e) => {
    if (e.target.matches('select[data-path]')) changeFolders('folderSet', { path: e.target.dataset.path, write: e.target.value === 'write' });
  });
  $('#setEngUrl').addEventListener('change', (e) => changeEngineField(e.target, 'engine_url'));
  $('#setEngModel').addEventListener('change', (e) => changeEngineField(e.target, 'engine_model'));
  $('#setEngKey').addEventListener('change', (e) => saveEngineKey(e.target));
  $('#setWebUrl').addEventListener('change', (e) => changeWebUrl(e.target));
  $('#setWebKey').addEventListener('change', (e) => saveWebKey(e.target));
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (S.page === 'machine') sizeAll();
      grow();
    }, 120);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopMachine();
    else {
      if (S.page === 'machine') startMachine();
      refreshState();
    }
  });
}

/* ================= DÉMARRAGE ================= */
(function init() {
  loadUi();
  $('#mascot').innerHTML = mascotSVG();
  $('#mascotPreview').innerHTML = bunnyMini(34, 'currentColor', BUNNY_EYE);
  $('#burgerBtn').innerHTML = ic('menu', 18);
  paintIcons();
  $('#modelSort').value = S.mSort;
  bindControls();
  syncSoundBtns();
  renderSendBtn();
  resetThread();
  S.streamStart = 0;
  // Les événements reçus avant la transcription y figurent déjà : on ne les traite pas deux fois.
  let chatReady = false;
  window.ely.on('chat', (ev) => { if (chatReady) onChat(ev); });
  api('transcript').then(loadTranscript).catch(() => {}).finally(() => { chatReady = true; });
  window.ely.on('navigate', ({ page }) => {
    go(page);
    // La carte de Bunny est la première des réglages : on repart du haut.
    if (page === 'settings') $('#page-settings').scrollTop = 0;
  });
  window.ely.on('companion', applyCompanion);
  initCompanionSettings();
  go(S.page);
  refreshState().then(() => {
    // Première ouverture sans aucun modèle : on commence par la bibliothèque plutôt que par une conversation vide.
    if (S.firstRun && S.server && !installedList().length && S.page === 'agent') go('models');
    refreshWorkspace();
    setInterval(() => { if (!document.hidden) refreshState(); }, 1200);
  });
})();
