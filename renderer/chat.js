'use strict';
/* ================= MASCOTTE ET ÉTAT DE L'AGENT ================= */
let bunnyT = null;
const SPEECH = {
  idle: 'Prêt quand tu l’es.',
  think: 'Je réfléchis…',
  ask: 'J’ai besoin de ton accord.',
  happy: 'Mission accomplie !',
  refused: 'Compris, je n’insiste pas.',
  error: 'Hmm, ça n’a pas marché.',
};
function setBunny(state, speech) {
  const m = $('#mascot');
  m.dataset.state = state;
  const sp = $('#bunnySpeech');
  const txt = speech || SPEECH[state] || SPEECH.idle;
  if (sp.textContent !== txt) {
    sp.textContent = txt;
    sp.classList.remove('flash');
    void sp.offsetWidth;
    sp.classList.add('flash');
  }
}
function bunnyFor(state, ms, speech) {
  clearTimeout(bunnyT);
  setBunny(state, speech);
  bunnyT = setTimeout(syncPendingUI, ms || 2200);
}
function syncPendingUI() {
  const p = pendingTools().length;
  document.body.classList.toggle('has-pending', p > 0);
  const badge = $('#navBadge');
  badge.textContent = p;
  badge.classList.toggle('show', p > 0);
  document.title = p > 0 ? '● ELY — accord requis' : 'ELY — Agent IA local';
  clearTimeout(bunnyT);
  if (p > 0) setBunny('ask');
  else if (S.streaming) setBunny('think');
  else setBunny('idle');
  updateStatus();
  updateWdHint();
}
function updateStatus() {
  const el = $('#statusText');
  if (S.streaming) {
    if (pendingTools().length) el.textContent = 'En attente de ton accord';
    else if (S.liveTps > 0) el.textContent = 'Bunny écrit · ' + fmtInt(S.liveTps) + ' tokens/s';
    else el.textContent = 'Bunny réfléchit…';
  } else {
    const model = settings().model;
    el.textContent = 'Prêt · ' + (model || 'aucun modèle');
  }
}
function updateWdHint() {
  const policy = settings().policy;
  $('#wdHint').classList.toggle('warn', policy === 'all');
  $('#wdHintTxt').textContent = policy === 'ask' ? 'Accord requis pour les actions sensibles'
    : policy === 'auto' ? 'Écritures automatiques activées' : 'Mode autonome — sois prudent';
}
function updateWorkdir() {
  $('#wdPath').textContent = settings().workspace || '…';
  const n = S.wsCount || 0;
  $('#wdCount').textContent = fmtInt(n) + (S.wsTruncated ? '+' : '') + ' fichier' + (n > 1 ? 's' : '');
}
async function refreshWorkspace() {
  const info = await act('workspaceInfo', {}, { quiet: true });
  if (info) {
    S.wsCount = info.count;
    S.wsTruncated = !!info.truncated;
    updateWorkdir();
  }
}
function updateCtx() {
  const total = settings().num_ctx || S.numCtx || 8192;
  const used = S.ctxUsed || 0;
  const pct = clamp((used / total) * 100, 0, 100);
  $('#ctxText').textContent = fmtInt(used) + ' / ' + fmtInt(total);
  const f = $('#ctxFill');
  f.style.width = pct + '%';
  f.classList.toggle('hot', pct > 85);
}
function setStreaming(on) {
  S.streaming = on;
  if (on) S.streamStart = performance.now();
  document.body.classList.toggle('is-streaming', on);
  if (!on) {
    S.liveTps = 0;
    S.tokenTimes = [];
  }
  renderSendBtn();
  updateStatus();
}
function renderSendBtn() {
  const b = $('#sendBtn');
  if (S.streaming) {
    b.className = 'send-btn stop';
    b.innerHTML = ic('stop', 15) + 'Arrêter';
    b.setAttribute('aria-label', 'Arrêter la génération');
    b.title = 'Arrêter';
  } else {
    b.className = 'send-btn' + ($('#input').value.trim() ? '' : ' empty');
    b.innerHTML = ic('send', 18);
    b.setAttribute('aria-label', 'Envoyer (Entrée)');
    b.title = 'Envoyer (Entrée)';
  }
}

/* ================= RENDU DES MESSAGES ================= */
const thread = () => $('#thread');
const chatEl = () => $('#chat');

function statsHTML(m) {
  const parts = [];
  if (m.stats) {
    if (m.stats.tps) parts.push('<span>' + fmtDec(m.stats.tps, 1) + ' tokens/s</span>');
    if (m.stats.tokens) parts.push('<span>' + fmtInt(m.stats.tokens) + ' tokens</span>');
    if (m.stats.model) parts.push('<span>' + esc(m.stats.model) + '</span>');
  }
  const html = parts.join('<span>·</span>');
  return html + (m.interrupted ? '<span class="chip warn">interrompu</span>' : '');
}
function actionsHTML(actions) {
  return '<div class="msg-actions">' + actions.map((x) => '<button class="btn sm" data-page="' + esc(x.page) + '">' + esc(x.label) + ic('chevr', 13) + '</button>').join('') + '</div>';
}

function toolNodeHTML(m) {
  const t = m.tool;
  const [title, icon] = toolMeta(t.name);
  let res = '';
  if (t.result != null) {
    const shown = t.result.length > 20000 ? t.result.slice(0, 20000) + '\n… (affichage tronqué)' : t.result;
    const open = t.status === 'ok' && t.result.length <= 600;
    const imgHTML = t.image ? '<div class="tool-img-wrap"><img class="tool-img" src="data:image/png;base64,' + t.image + '" alt="Aperçu visuel"></div>' : '';
    res = imgHTML + '<details class="tool-res"' + (open ? ' open' : '') + '><summary>' + ic('chevr', 13).replace('class="ic"', 'class="ic chev"') + 'Résultat</summary><pre>' + esc(shown) + '</pre></details>';
  }
  let extra = '';
  if (t.status === 'pending') {
    const isDesktop = ['capture_screen', 'desktop_sequence', 'mouse_control', 'keyboard_type', 'play_media'].includes(t.name);
    extra = (t.reason ? '<div class="tool-why">' + ic('shield', 13) + '<span>' + esc(t.reason) + '</span></div>' : '')
      + '<div class="tool-approve"><span>Autoriser cette action ?</span><span class="btns">'
      + (isDesktop ? '<button class="btn sm" data-act="approve-trust" data-id="' + esc(t.id) + '" title="Autorise celle-ci et les 10 prochaines actions bureau sans redemander">' + ic('sparkles', 13) + 'Autoriser (×10)</button>' : '')
      + '<button class="btn acc sm" data-act="approve" data-id="' + esc(t.id) + '">' + ic('check', 13) + 'Autoriser</button>'
      + '<button class="btn ghost-red sm" data-act="refuse" data-id="' + esc(t.id) + '">' + ic('x', 13) + 'Refuser</button></span></div>';
  } else if (t.status === 'ok' && t.undoable) {
    extra = '<div class="tool-undo"><span>' + (t.undone ? 'Modification annulée.' : 'Tu peux revenir en arrière tant que tu ne quittes pas ELY.') + '</span>'
      + (t.undone ? '' : '<button class="btn sm" data-act="undo-tool" data-id="' + esc(t.id) + '">' + ic('undo', 13) + 'Annuler</button>') + '</div>';
  }
  return '<div class="tool ' + t.status + '" data-mid="' + esc(m.id) + '"><div class="tool-head">' + ic(icon, 16)
    + '<span class="tool-title">' + esc(title) + '</span>' + toolChip(t.status) + '</div>'
    + '<pre class="tool-args">' + toolArgsHTML(t) + '<button class="btn icon sm copy-mini" data-act="copy-args" data-id="' + esc(t.id) + '" aria-label="Copier">' + ic('copy', 12) + '</button></pre>'
    + res + extra + '</div>';
}
function msgNode(m) {
  const w = document.createElement('div');
  if (m.role === 'user') {
    w.innerHTML = '<div class="msg-user" data-mid="' + esc(m.id) + '">' + esc(m.text) + '</div>';
  } else if (m.role === 'agent') {
    w.innerHTML = '<div class="msg-agent" data-mid="' + esc(m.id) + '"><div class="avatar">' + bunnyMini(20) + '</div><div style="min-width:0"><div class="msg-head"><span class="msg-name">Bunny</span><span class="msg-time">' + fmtTime(m.ts)
      + '</span></div><div class="msg-body"><div class="msg-text">' + mdLite(m.text) + '</div>' + (m.actions ? actionsHTML(m.actions) : '') + '</div><div class="msg-stats">' + statsHTML(m) + '</div></div></div>';
  } else if (m.role === 'thinking') {
    w.innerHTML = '<details class="think-block" data-mid="' + esc(m.id) + '"' + (m.open ? ' open' : '') + '><summary>' + ic('sparkles', 14) + 'Réflexion approfondie<span class="dur">'
      + (m.duration ? fmtDec(m.duration, 1) + ' s' : '…') + '</span></summary><div class="think-body">' + esc(m.text) + '</div></details>';
  } else if (m.role === 'notice') {
    w.innerHTML = '<div class="msg-notice" data-mid="' + esc(m.id) + '">' + esc(m.text) + '</div>';
  } else {
    w.innerHTML = toolNodeHTML(m);
  }
  return w.firstElementChild;
}
function heroHTML() {
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Bonjour' : hour < 18 ? 'Bon après-midi' : 'Bonsoir';
  return '<div class="agent-hero" id="agentHero">'
    + '<div class="hero-orb">' + bunnyMini(44, '#ffffff', '#090d16') + '</div>'
    + '<div class="hero-kicker">' + greet + ' · Atelier local</div>'
    + '<h2 class="hero-title">Comment puis-je t\u2019aider aujourd\u2019hui ?</h2>'
    + '<p class="hero-sub">Bunny agit sur ta machine avec ton accord : fichiers, écran, musique, web et rappels planifiés.</p>'
    + '<div class="hero-bento">'
    + '<button class="bento-card" data-act="send-screen"><span class="bento-ic">' + ic('eye', 18) + '</span><b>Regarder mon écran</b><span>Analyse ce qui est affiché via Vision ou OCR</span></button>'
    + '<button class="bento-card" data-act="chip" data-cmd="Lance une playlist chill sur Spotify"><span class="bento-ic">' + ic('play', 18) + '</span><b>Musique &amp; Spotify</b><span>Ouvre une playlist ou pilote ta lecture</span></button>'
    + '<button class="bento-card" data-act="chip" data-cmd="Liste les fichiers de l\u2019atelier et propose un plan"><span class="bento-ic">' + ic('sparkles', 18) + '</span><b>Explorer l\u2019atelier</b><span>Analyse tes documents et planifie tes tâches</span></button>'
    + '</div></div>';
}

function renderChat() {
  const box = thread();
  box.innerHTML = '';
  const onlyWelcome = S.thread.length === 1 && S.thread[0].local;
  if (onlyWelcome) {
    box.insertAdjacentHTML('beforeend', heroHTML());
  } else {
    S.thread.forEach((m) => box.appendChild(msgNode(m)));
  }
  autoScroll(true);
}
function addMessage(m) {
  const hero = $('#agentHero');
  if (hero && !m.local) hero.remove();
  S.thread.push(m);
  const node = msgNode(m);
  thread().appendChild(node);
  autoScroll(m.role === 'user');
  return node;
}
function replaceMsgNode(m) {
  const old = thread().querySelector('[data-mid="' + CSS.escape(m.id) + '"]');
  if (old) old.replaceWith(msgNode(m));
}
const nearBottom = () => {
  const c = chatEl();
  return c.scrollHeight - c.scrollTop - c.clientHeight < 150;
};
/** `S.stick` mémorise si la lecture est restée en bas : on ne le recalcule pas après l'ajout d'un message,
 *  sinon un message haut ferait croire que la personne a remonté dans l'historique. */
function autoScroll(force) {
  if (S.page !== 'agent') return;
  const c = chatEl();
  if (force) S.stick = true;
  if (S.stick) {
    c.scrollTop = c.scrollHeight;
    $('#jumpBtn').classList.remove('show');
  } else {
    $('#jumpBtn').classList.add('show');
  }
}
const findTool = (id) => S.thread.find((m) => m.role === 'tool' && m.tool.id === id);

/** Message d'accueil de Bunny (affiché localement, pas envoyé au modèle). */
function welcomeMessage() {
  return {
    id: uid(), role: 'agent', local: true, ts: Date.now(),
    text: 'Salut ! Ton atelier est prêt. Demande-moi de trouver, lire ou écrire des fichiers, d’ouvrir une application ou de lancer une commande — je te demande ton accord avant toute action sensible.',
  };
}
function resetThread() {
  S.thread = [welcomeMessage()];
  live.agent = null;
  live.think = null;
  S.ctxUsed = 0;
  renderChat();
  updateCtx();
  syncPendingUI();
}

/* ================= RÉPONSE EN DIRECT ================= */
const live = { agent: null, think: null, raf: 0 };

function paintLive() {
  live.raf = 0;
  if (live.agent) live.agent.span.textContent = live.agent.m.text;
  if (live.think) live.think.body.textContent = live.think.m.text;
  autoScroll();
}
function schedulePaint() {
  if (!live.raf) live.raf = requestAnimationFrame(paintLive);
}
function ensureAgent() {
  if (live.agent) return live.agent;
  const m = { id: uid(), role: 'agent', ts: Date.now(), text: '', stats: null };
  S.thread.push(m);
  const node = msgNode(m);
  node.classList.add('streaming');
  const span = node.querySelector('.msg-text');
  span.style.whiteSpace = 'pre-wrap';
  thread().appendChild(node);
  live.agent = { m, node, span };
  return live.agent;
}
function ensureThink() {
  if (live.think) return live.think;
  const m = { id: uid(), role: 'thinking', ts: Date.now(), text: '', duration: 0, open: true };
  S.thread.push(m);
  const node = msgNode(m);
  node.classList.add('streaming');
  thread().appendChild(node);
  live.think = { m, node, body: node.querySelector('.think-body'), t0: performance.now() };
  return live.think;
}
function finishThink() {
  const t = live.think;
  if (!t) return;
  live.think = null;
  t.m.duration = (performance.now() - t.t0) / 1000;
  t.body.textContent = t.m.text;
  t.node.classList.remove('streaming');
  t.node.querySelector('.dur').textContent = fmtDec(t.m.duration, 1) + ' s';
  if (!t.m.text.trim()) {
    S.thread.splice(S.thread.indexOf(t.m), 1);
    t.node.remove();
    return;
  }
  t.m.open = false;
  t.node.open = false;
}
function finishAgent(stats, interrupted) {
  const a = live.agent;
  if (!a) return;
  live.agent = null;
  a.m.text = a.m.text.replace(/^\s+|\s+$/g, '');
  if (!a.m.text) {
    S.thread.splice(S.thread.indexOf(a.m), 1);
    a.node.remove();
    return;
  }
  a.m.stats = stats || null;
  a.m.interrupted = !!interrupted;
  a.span.style.whiteSpace = '';
  a.span.innerHTML = mdLite(a.m.text);
  a.node.classList.remove('streaming');
  a.node.querySelector('.msg-stats').innerHTML = statsHTML(a.m);
}
function noteToken() {
  const now = performance.now();
  S.tokenTimes.push(now);
  while (S.tokenTimes.length && now - S.tokenTimes[0] > 2500) S.tokenTimes.shift();
  if (S.tokenTimes.length >= 4) {
    const span = (now - S.tokenTimes[0]) / 1000;
    if (span > 0.2) S.liveTps = Math.round((S.tokenTimes.length - 1) / span);
  }
}
/** La conversation est la même dans ELY et avec Bunny sur le bureau. */
let remoteTurn = false;          // la demande en cours vient du bureau : c'est Bunny qui fait les sons
let stashedThread = null;
const cue = (name) => { if (!remoteTurn) sfx(name); };
function toThreadMessage(item) {
  if (item.kind === 'tool') {
    const { id, name, args, command, target, reason, status, result, undoable, undone, image } = item;
    return { id: uid(), role: 'tool', ts: item.ts, tool: { id, name, args: args || {}, command, target, reason, status, result, undoable, undone, image } };
  }
  return { id: uid(), role: item.kind, ts: item.ts, text: item.text };
}
/** Une fenêtre ouverte après coup reprend la conversation là où elle en est. */
function loadTranscript(past) {
  if (!past || !past.items.length) return;
  S.thread = [welcomeMessage(), ...past.items.map(toThreadMessage)];
  renderChat();
  if (past.busy) {
    setStreaming(true);
    // La réponse en cours d'écriture continue dans le même message.
    const last = S.thread[S.thread.length - 1];
    if (last.role === 'agent') {
      const node = thread().querySelector('[data-mid="' + CSS.escape(last.id) + '"]');
      node.classList.add('streaming');
      const span = node.querySelector('.msg-text');
      span.style.whiteSpace = 'pre-wrap';
      span.textContent = last.text;
      live.agent = { m: last, node, span };
    }
  }
  syncPendingUI();
}

/** Les commandes encore en route, avec un bouton pour les arrêter. */
function renderJobs(jobs) {
  const running = (jobs || []).filter((job) => job.running);
  const bar = $('#jobsBar');
  bar.hidden = !running.length;
  setHTML(bar, running.map((job) => '<div class="job"><span class="cdot"></span><span>En arrière-plan</span><code title="' + esc(job.command) + '">'
    + esc(job.command) + '</code><button class="btn ghost-red sm" data-act="job-stop" data-id="' + esc(job.id) + '">' + ic('stop', 12) + 'Arrêter</button></div>').join(''));
}

function onChat(ev) {
  switch (ev.type) {
    case 'jobs':
      if (S.server) S.server.jobs = ev.jobs;
      renderJobs(ev.jobs);
      break;
    case 'user':
      remoteTurn = ev.source !== 'main';
      if (remoteTurn) addMessage({ id: uid(), role: 'user', ts: Date.now(), text: ev.text });
      break;
    case 'decision': {
      const m = findTool(ev.id);
      if (m && m.tool.status === 'pending') {
        m.tool.status = 'running';
        replaceMsgNode(m);
        syncPendingUI();
      }
      break;
    }
    case 'undone': {
      const m = findTool(ev.id);
      if (m) {
        m.tool.undone = true;
        replaceMsgNode(m);
      }
      break;
    }
    case 'reset':
      if (ev.source !== 'main') {
        stashedThread = S.thread;
        resetThread();
      }
      break;
    case 'restore':
      if (ev.source !== 'main' && stashedThread) {
        S.thread = stashedThread;
        stashedThread = null;
        renderChat();
        syncPendingUI();
      }
      break;
    case 'load':
      api('transcript').then(loadTranscript).catch(() => {});
      break;
    case 'start':
      setStreaming(true);
      S.numCtx = ev.num_ctx || S.numCtx;
      S.curModel = ev.model;
      updateCtx();
      if (ev.has_tools === false && !settings().universal_tools) {
        addMessage({ id: uid(), role: 'notice', text: 'Ce modèle ne sait pas utiliser d’outils : il répondra, mais n’agira pas sur ton atelier.' });
      }
      syncPendingUI();
      break;
    case 'thinking': {
      finishAgent(null, false);
      const t = ensureThink();
      t.m.text += ev.text;
      schedulePaint();
      break;
    }
    case 'token': {
      finishThink();
      const a = ensureAgent();
      a.m.text += ev.text;
      noteToken();
      updateStatus();
      schedulePaint();
      break;
    }
    case 'tool': {
      finishThink();
      finishAgent(null, false);
      const m = {
        id: uid(), role: 'tool', ts: Date.now(),
        tool: {
          id: ev.id, name: ev.name, args: ev.args || {}, command: ev.command || '', target: ev.target || '', reason: ev.reason || '',
          status: ev.needs_approval ? 'pending' : 'running', result: null, undoable: false,
        },
      };
      addMessage(m);
      if (ev.needs_approval) {
        cue('ask');
        autoScroll(true);
      }
      syncPendingUI();
      break;
    }
    case 'tool_result': {
      const m = findTool(ev.id);
      if (!m) break;
      const t = m.tool;
      t.result = String(ev.result ?? '');
      t.status = ev.status || toolStatusOf(t.result);
      t.undoable = !!ev.undoable && t.status === 'ok';
      if (ev.image) t.image = ev.image;
      replaceMsgNode(m);
      if (t.status === 'refused') {
        cue('no');
        bunnyFor('refused', 2400);
      } else if (t.status === 'error') {
        cue('err');
      } else {
        cue(t.name === 'write_file' || t.name === 'edit_file' || t.name === 'run_command' || t.name === 'open_item' ? 'ok' : 'tick');
      }
      if (t.undoable) {
        const file = t.target || (t.args && t.args.path) || '';
        toast('ok', '<b>' + esc(file) + '</b> ' + (t.name === 'edit_file' ? 'modifié' : 'enregistré') + (t.target ? '' : ' dans l’atelier'), () => undoTool(t.id));
      }
      if (t.name === 'write_file' || t.name === 'edit_file' || t.name === 'run_command') refreshWorkspace();
      syncPendingUI();
      autoScroll();
      break;
    }
    case 'done':
      finishThink();
      finishAgent({ tps: ev.tokens_per_second, tokens: ev.tokens, model: S.curModel }, false);
      S.ctxUsed = ev.context_used || S.ctxUsed;
      S.numCtx = ev.num_ctx || S.numCtx;
      updateCtx();
      cue('done');
      if (!pendingTools().length) bunnyFor('happy', 2200);
      break;
    case 'stopped':
      finishThink();
      finishAgent(null, true);
      cue('stop');
      break;
    case 'notice':
      addMessage({ id: uid(), role: 'notice', text: ev.text });
      break;
    case 'error':
      finishThink();
      finishAgent(null, true);
      toast('err', esc(ev.text));
      bunnyFor('error', 2800);
      break;
    case 'end':
      finishThink();
      finishAgent(null, false);
      for (const m of S.thread) {
        if (m.role === 'tool' && (m.tool.status === 'pending' || m.tool.status === 'running')) {
          m.tool.status = 'refused';
          m.tool.result = m.tool.result || 'Annulé.';
          replaceMsgNode(m);
        }
      }
      setStreaming(false);
      syncPendingUI();
      refreshWorkspace();
      autoScroll();
      break;
    default:
      break;
  }
}

/* ================= ACTIONS UTILISATEUR ================= */
function chatBlocker() {
  const srv = S.server;
  if (!srv) return 'ELY démarre, patiente un instant.';
  if (srv.engine.kind === 'openai') {
    if (!srv.engine.running) return 'Le serveur ne répond pas : vérifie qu’il est lancé (Réglages → Moteur d’IA).';
    if (!installedList().length) return 'Aucun modèle trouvé sur le serveur : indique son nom dans Réglages → Moteur d’IA.';
  }
  if (!srv.engine.running) return srv.engine.installed ? 'Le moteur Ollama n’est pas lancé.' : 'Ollama n’est pas installé.';
  if (!installedList().length) return 'Aucun modèle installé : choisis-en un dans Modèles.';
  if ((srv.eval_job && srv.eval_job.running) || (srv.engine_test && srv.engine_test.running)) return 'Un test est en cours, patiente un instant.';
  return '';
}
async function sendText(raw, { captureScreen = false } = {}) {
  const text = String(raw || '').trim() || (captureScreen ? 'Regarde mon écran et aide-moi.' : '');
  if (!text || S.streaming) return;
  const blocked = chatBlocker();
  if (blocked) {
    toast('warn', esc(blocked));
    return;
  }
  const input = $('#input');
  remoteTurn = false;
  const userMsg = { id: uid(), role: 'user', ts: Date.now(), text: captureScreen ? text + ' (capture d’écran)' : text };
  // Une conversation qui ne contient que l'accueil local repart d'une page propre.
  addMessage(userMsg);
  input.value = '';
  input.style.height = 'auto';
  sfx('send');
  setStreaming(true);
  syncPendingUI();
  try {
    await api('send', { text, captureScreen });
  } catch (err) {
    setStreaming(false);
    const i = S.thread.indexOf(userMsg);
    if (i >= 0) S.thread.splice(i, 1);
    const node = thread().querySelector('[data-mid="' + CSS.escape(userMsg.id) + '"]');
    if (node) node.remove();
    input.value = text;
    input.dispatchEvent(new Event('input'));
    toast('err', esc(err.message));
    bunnyFor('error', 2800);
  }
}
async function stopChat() {
  await act('stop', {}, { quiet: true });
}
async function decideTool(id, allow, { trustDesktop = false } = {}) {
  const m = findTool(id);
  if (!m || m.tool.status !== 'pending') return;
  m.tool.status = 'running';
  replaceMsgNode(m);
  syncPendingUI();
  const ok = await act('approve', { id, allow, trustDesktop }, { quiet: true });
  if (ok === undefined) {
    // La demande n'est plus active : on laisse le résultat final remettre la carte à jour.
    toast('info', 'Cette demande n’est plus active.');
  }
}
async function undoTool(id) {
  const res = await act('undoTool', { id });
  if (res === undefined) return;
  const m = findTool(id);
  if (m) {
    m.tool.undone = true;
    replaceMsgNode(m);
  }
  toast('info', 'Modification annulée.');
  sfx('toggle');
  refreshWorkspace();
}
async function newConversation() {
  if (S.streaming) {
    toast('warn', 'Arrête d’abord la réponse en cours.');
    return;
  }
  const snapshot = S.thread;
  const snapCtx = S.ctxUsed;
  const res = await act('resetConversation', {});
  if (res === undefined) return;
  resetThread();
  bunnyFor('happy', 1800, 'On repart de zéro !');
  toast('warn', 'Conversation effacée', async () => {
    const back = await act('restoreConversation', {});
    if (back === undefined) return;
    S.thread = snapshot;
    S.ctxUsed = snapCtx;
    renderChat();
    updateCtx();
    syncPendingUI();
    toast('ok', 'Conversation restaurée.');
  });
}

/* ================= SÉLECTION DU MODÈLE ET RÉFLEXION ================= */
function modelNote(tag) {
  const m = installedList().find((x) => x.name === tag);
  return m && m.result ? m.result.score : null;
}
function updateModelSelect() {
  const sel = $('#modelSelect');
  const list = installedList();
  const chosen = settings().model;
  const cur = list.some((m) => m.name === chosen) ? chosen : (list[0] ? list[0].name : '');
  const html = list.length
    ? list.map((m) => '<option value="' + esc(m.name) + '"' + (m.name === cur ? ' selected' : '') + '>' + esc(m.name) + (m.result ? ' (note ' + m.result.score + ')' : '') + '</option>').join('')
    : '<option value="">' + (isExternal() ? 'Aucun modèle sur le serveur' : 'Aucun modèle installé') + '</option>';
  if (sel.dataset.sig !== html) {
    sel.innerHTML = html;
    sel.dataset.sig = html;
  }
  sel.disabled = !list.length;
  const active = list.find((m) => m.name === cur);
  const canThink = !!(active && active.thinking);
  const sw = $('#swThinkTop');
  sw.setAttribute('aria-checked', String(canThink && settings().think));
  sw.disabled = !canThink;
  sw.title = canThink ? '' : 'Ce modèle ne propose pas la réflexion approfondie';
  if (!isExternal()) $('#loadedModel').textContent = S.loadedModel || '—';
  return cur;
}

/* ---------- Historique multi-conversations ---------- */
async function openChatsModal() {
  const w = $('#chatsModal');
  w.classList.add('open');
  w.setAttribute('aria-hidden', 'false');
  await refreshChatsList();
}
function closeChatsModal() {
  const w = $('#chatsModal');
  w.classList.remove('open');
  w.setAttribute('aria-hidden', 'true');
}
async function refreshChatsList() {
  const list = await act('chatsList', {}, { quiet: true });
  const box = $('#chatsListBox');
  if (!box || !list) return;
  if (!list.length) {
    setHTML(box, '<span class="empty" style="padding:10px;display:block">Aucune conversation sauvegardée pour le moment.</span>');
    return;
  }
  setHTML(box, list.map((c) => '<div class="scan-item">'
    + '<div><b>' + esc(c.title) + '</b>'
    + '<span>' + esc(c.model || '—') + ' · ' + c.count + ' messages · ' + esc(String(c.updated_at || '').slice(0, 16).replace('T', ' ')) + '</span></div>'
    + '<div class="btn-pair">'
    + '<button class="btn sm acc" data-act="chat-load" data-id="' + esc(c.id) + '">Reprendre</button>'
    + '<button class="btn icon sm ghost-red" data-act="chat-del" data-id="' + esc(c.id) + '" aria-label="Supprimer">' + ic('trash', 13) + '</button>'
    + '</div></div>').join(''));
}
async function loadChatFromHistory(id) {
  const res = await act('chatLoad', { id });
  if (!res) return;
  loadTranscript(res);
  closeChatsModal();
  toast('ok', 'Conversation chargée.');
}
