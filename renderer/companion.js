'use strict';
/* Bunny sur le bureau : le personnage, ses bulles et le petit chat. Même conversation que dans ELY. */

const els = {
  chat: $('#chat'), msgs: $('#msgs'), input: $('#input'), form: $('#form'), buddy: $('#buddy'), bubble: $('#bubble'),
  dot: $('#dot'), status: $('#status'), name: $('#name'), mute: $('#muteBtn'), mic: $('#micBtn'), screen: $('#screenBtn'), send: $('#sendBtn'),
};

const SLEEP_AFTER = 150000;

const B = {
  look: null,
  layout: null,
  open: false,
  busy: false,
  items: [],          // ce qui est affiché : messages et actions
  previous: null,     // conversation mise de côté par « Nouvelle conversation »
  answer: null,       // réponse en cours d'écriture
  speakRaw: '',       // texte de la réponse, pour la voix
  spokenTo: 0,
  spokenLength: 0,
  myTurn: false,      // la demande en cours vient d'ici : on la dit à voix haute
  transient: null,    // « happy » ou « sad » pendant un instant
  transientTimer: null,
  lastActivity: Date.now(),
  talking: false,
  listening: false,
  transcribing: false,
  dragging: false,
  bubbleTimer: null,
};

/* ================= PERSONNAGE ================= */
const pendingApprovals = () => B.items.filter((m) => m.kind === 'tool' && m.status === 'pending');

function mood() {
  if (B.dragging) return 'drag';
  if (B.listening) return 'listen';
  if (pendingApprovals().length) return 'ask';
  if (B.talking) return 'talk';
  if (B.transient) return B.transient;
  if (B.busy || B.transcribing) return 'think';
  if (!B.open && Date.now() - B.lastActivity > SLEEP_AFTER) return 'sleep';
  return 'idle';
}
function refresh() {
  const state = mood();
  if (els.buddy.dataset.state !== state) els.buddy.dataset.state = state;
  const waiting = pendingApprovals().length;
  els.dot.className = 'dot' + (waiting ? ' wait' : B.busy ? ' busy' : '');
  els.status.textContent = B.listening ? 'Je t’écoute…' : B.transcribing ? 'Je transcris…'
    : waiting ? 'J’attends ton accord' : B.busy ? 'Je réfléchis…' : 'Prêt';
  els.send.innerHTML = ic(B.busy ? 'stop' : 'send', 15);
  els.send.title = B.busy ? 'Arrêter' : 'Envoyer (Entrée)';
  els.send.setAttribute('aria-label', els.send.title);
}
function flash(state, ms) {
  clearTimeout(B.transientTimer);
  B.transient = state;
  refresh();
  B.transientTimer = setTimeout(() => { B.transient = null; refresh(); }, ms || 2200);
}
function wake() {
  const slept = els.buddy.dataset.state === 'sleep';
  B.lastActivity = Date.now();
  if (slept) flash('happy', 1100);
}

/** Les yeux suivent le curseur ; la bouche suit la voix. */
function lookAt(point) {
  const l = B.layout;
  const gaze = els.buddy.querySelector('.bx-gaze');
  if (!l || !gaze) return;
  const dx = point.x - (l.bunny.x + l.bunny.size / 2);
  const dy = point.y - (l.bunny.y + l.bunny.size * 0.6);
  const distance = Math.hypot(dx, dy);
  const pull = Math.min(1, distance / 220);
  gaze.style.transform = distance ? 'translate(' + ((dx / distance) * 3.2 * pull).toFixed(2) + 'px,' + ((dy / distance) * 2.4 * pull).toFixed(2) + 'px)' : '';
  if (distance < l.bunny.size) wake();
}
function setMouth(level) {
  const mouth = els.buddy.querySelector('.bx-mouth');
  if (mouth) mouth.style.transform = 'scaleY(' + (0.15 + level * 0.95).toFixed(2) + ')';
}

function applyLook(look) {
  const redraw = !B.look || ['fur', 'eyes', 'accent', 'accessory'].some((key) => B.look[key] !== look[key]);
  B.look = look;
  Voice.configure(look);
  if (!look.voice_enabled) Voice.stop();
  const root = document.documentElement.style;
  root.setProperty('--acc', look.accent);
  root.setProperty('--ink', inkOn(look.accent));
  if (redraw) els.buddy.innerHTML = buddySVG(look, 'buddy');
  const still = look.animations === false;
  els.buddy.classList.toggle('still', still);
  document.body.classList.toggle('still', still);
  els.name.textContent = look.name;
  document.title = look.name;
  els.input.placeholder = 'Écris à ' + look.name + '…';
  els.buddy.setAttribute('aria-label', look.name + ' : ouvrir le petit chat');
  els.mute.innerHTML = ic(look.voice_enabled ? 'volume' : 'mute', 15);
  els.mute.classList.toggle('off', !look.voice_enabled);
  els.mute.title = look.voice_enabled ? 'Couper sa voix' : 'Activer sa voix';
  els.mute.setAttribute('aria-label', els.mute.title);
  els.mic.hidden = !look.mic_ready;
  els.mic.innerHTML = ic('mic', 15);
  els.mic.title = 'Parler à ' + look.name;
  els.mic.setAttribute('aria-label', els.mic.title);
  if (els.screen) {
    els.screen.innerHTML = ic('eye', 15);
    els.screen.title = 'Regarder mon écran';
  }
  refresh();
  reportSoon();
}

function applyLayout(layout) {
  if (!layout) return;
  B.layout = layout;
  B.dragging = B.dragging && layout.dragging;
  const place = (el, box) => {
    el.style.left = box.x + 'px';
    el.style.top = box.y + 'px';
    el.style.width = box.width + 'px';
    el.style.height = box.height + 'px';
  };
  place(els.buddy, { x: layout.bunny.x, y: layout.bunny.y, width: layout.bunny.size, height: layout.bunny.size });
  place(els.chat, layout.panel);
  els.chat.dataset.vert = layout.vert;
  placeBubble();
  scrollDown();
  refresh();
  reportSoon();
}

/* ================= BULLE (chat fermé) ================= */
function placeBubble() {
  const l = B.layout;
  if (!l) return;
  const s = els.bubble.style;
  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  s.left = s.right = s.top = s.bottom = 'auto';
  if (l.side === 'right') s.right = Math.max(8, width - (l.bunny.x + l.bunny.size)) + 'px';
  else s.left = Math.max(8, l.bunny.x) + 'px';
  if (l.vert === 'up') s.bottom = height - l.bunny.y + 4 + 'px';
  else s.top = l.bunny.y + l.bunny.size + 4 + 'px';
}
function hint(text, { ms = 8000, asking = false } = {}) {
  clearTimeout(B.bubbleTimer);
  if (B.open || !text) {
    els.bubble.hidden = true;
    return;
  }
  els.bubble.textContent = text.length > 160 ? '…' + text.slice(-159) : text;
  els.bubble.classList.toggle('ask-mode', asking);
  els.bubble.hidden = false;
  placeBubble();
  reportSoon();
  if (ms) B.bubbleTimer = setTimeout(() => { els.bubble.hidden = true; reportSoon(); }, ms);
}

/* ================= MESSAGES ================= */
function toolHTML(m) {
  const [title, icon] = toolMeta(m.name);
  const labels = { pending: 'Accord requis', running: 'En cours…', ok: 'Terminé', refused: 'Refusé', error: 'Erreur' };
  const args = '<pre>' + toolArgsHTML(m) + '</pre>';
  let body = '';
  if (m.status === 'pending') {
    const isDesktop = ['capture_screen', 'desktop_sequence', 'mouse_control', 'keyboard_type', 'play_media'].includes(m.name);
    // La commande ou le contenu exact reste visible au moment de décider.
    body = args + (m.reason ? '<div class="why">' + esc(m.reason) + '</div>' : '')
      + '<div class="btns">'
      + (isDesktop ? '<button type="button" data-act="approve-trust" data-id="' + esc(m.id) + '"' + (m.armed ? '' : ' disabled') + '>×10</button>' : '')
      + '<button type="button" class="yes" data-act="approve" data-id="' + esc(m.id) + '"' + (m.armed ? '' : ' disabled') + '>Autoriser</button>'
      + '<button type="button" class="no" data-act="refuse" data-id="' + esc(m.id) + '"' + (m.armed ? '' : ' disabled') + '>Refuser</button></div>';
  } else {
    body = '<details' + (m.open ? ' open' : '') + '><summary>Détails</summary>' + args
      + (m.result != null ? '<pre>' + esc(String(m.result).slice(0, 4000)) + '</pre>' : '') + '</details>';
    if (m.status === 'ok' && m.undoable) {
      body += m.undone ? '<div class="st">Modification annulée.</div>' : '<button type="button" class="undo" data-act="undo" data-id="' + esc(m.id) + '">Annuler la modification</button>';
    }
  }
  return '<div class="tool-head">' + ic(icon, 14) + '<b>' + esc(title) + '</b><span class="st">' + (labels[m.status] || '') + '</span></div>' + body;
}
function nodeFor(m) {
  const el = document.createElement('div');
  el.dataset.hit = '';
  if (m.kind === 'user') {
    el.className = 'm-user';
    el.textContent = m.text;
  } else if (m.kind === 'agent') {
    el.className = 'm-bunny';
    el.innerHTML = mdLite(m.text);
  } else if (m.kind === 'tool') {
    el.className = 'tool ' + m.status;
    el.innerHTML = toolHTML(m);
    const details = el.querySelector('details');
    if (details) details.addEventListener('toggle', () => { m.open = details.open; reportSoon(); });
  } else {
    el.className = 'm-note' + (m.kind === 'error' ? ' err' : '');
    el.textContent = m.text;
  }
  m.node = el;
  return el;
}
function add(m) {
  B.items.push(m);
  while (B.items.length > 60) {
    const old = B.items.shift();
    if (old.node) old.node.remove();
  }
  els.msgs.appendChild(nodeFor(m));
  scrollDown();
  return m;
}
function redraw(m) {
  if (!m.node) return;
  const old = m.node;
  old.replaceWith(nodeFor(m));
  m.node.style.animation = 'none';
  scrollDown();
}
function renderAll() {
  els.msgs.textContent = '';
  for (const m of B.items) els.msgs.appendChild(nodeFor(m));
  showTyping();
  scrollDown();
}
function showTyping() {
  const old = els.msgs.querySelector('.typing');
  const wanted = B.busy && !B.answer && !pendingApprovals().length;
  if (old && !wanted) old.remove();
  if (wanted) {
    const el = old || document.createElement('div');
    el.className = 'typing';
    el.dataset.hit = '';
    el.innerHTML = '<i></i><i></i><i></i>';
    els.msgs.appendChild(el);
    scrollDown();
  }
}
function scrollDown() {
  els.msgs.scrollTop = els.msgs.scrollHeight;
  els.msgs.classList.toggle('more', els.msgs.scrollHeight > els.msgs.clientHeight + 4);
  reportSoon();
}
const findTool = (id) => B.items.find((m) => m.kind === 'tool' && m.id === id);
/** Les boutons s'activent après un court délai : un clic déjà parti ne doit pas autoriser par accident. */
function arm(m) {
  setTimeout(() => { if (m.status === 'pending') { m.armed = true; redraw(m); } }, 700);
}

/* ================= CHAT OUVERT OU FERMÉ ================= */
function setOpen(open, focus = true) {
  B.open = open;
  els.chat.hidden = !open;
  if (open) {
    els.bubble.hidden = true;
    scrollDown();
    if (focus) els.input.focus();
  }
  wake();
  refresh();
  reportSoon();
}

/* ================= VOIX ================= */
function resetSpeech() {
  B.speakRaw = '';
  B.spokenTo = 0;
}
/** Dit les phrases déjà terminées de la réponse en cours. */
function speakMore(final) {
  if (!B.myTurn || !B.look.voice_enabled) return;
  let piece;
  while ((piece = nextSentence(B.speakRaw, B.spokenTo, final))) {
    B.spokenTo = piece.next;
    if (B.spokenLength > 900) continue;
    B.spokenLength += piece.text.length;
    Voice.say(piece.text);
    if (B.spokenLength > 900) Voice.say('La suite est dans le chat.');
  }
}
function finishAnswer() {
  if (B.answer) {
    speakMore(true);
    B.answer = null;
  }
  resetSpeech();
}

/* ================= ÉVÉNEMENTS DE L'AGENT ================= */
function onChat(ev) {
  switch (ev.type) {
    case 'user':
      // Envoyé depuis la fenêtre d'ELY : on l'affiche aussi ici, sans le lire à voix haute.
      if (ev.source !== 'companion') {
        B.myTurn = false;
        add({ kind: 'user', text: ev.text });
      }
      break;
    case 'start':
      B.busy = true;
      B.spokenLength = 0;
      resetSpeech();
      wake();
      showTyping();
      break;
    case 'thinking':
      break;
    case 'token': {
      if (!B.answer) {
        B.answer = add({ kind: 'agent', text: '' });
        resetSpeech();
        showTyping();
      }
      B.answer.text += ev.text;
      B.speakRaw += ev.text;
      B.answer.node.innerHTML = mdLite(B.answer.text);
      scrollDown();
      speakMore(false);
      if (B.myTurn) hint(B.answer.text.trim(), { ms: 0 });
      break;
    }
    case 'tool': {
      finishAnswer();
      const m = add({
        kind: 'tool', id: ev.id, name: ev.name, args: ev.args || {}, command: ev.command || '', target: ev.target || '', reason: ev.reason || '',
        status: ev.needs_approval ? 'pending' : 'running', result: null,
      });
      showTyping();
      if (ev.needs_approval) {
        arm(m);
        // Demande partie du bureau : le chat s'ouvre, sans prendre le clavier à un autre programme.
        // Demande partie d'ELY : une simple bulle suffit.
        if (B.myTurn) {
          sfx('ask');
          setOpen(true, false);
          Voice.say('J’ai besoin de ton accord.');
        }
      }
      break;
    }
    case 'decision': {
      const m = findTool(ev.id);
      if (m && m.status === 'pending') {
        m.status = 'running';
        redraw(m);
      }
      break;
    }
    case 'tool_result': {
      const m = findTool(ev.id);
      if (!m) break;
      Object.assign(m, { result: ev.result, status: ev.status || toolStatusOf(ev.result), undoable: !!ev.undoable });
      redraw(m);
      if (m.status === 'refused') flash('sad', 2400);
      showTyping();
      break;
    }
    case 'undone': {
      const m = findTool(ev.id);
      if (m) {
        m.undone = true;
        redraw(m);
      }
      break;
    }
    case 'done': {
      const said = B.answer ? B.answer.text.trim() : '';
      finishAnswer();
      if (B.myTurn) sfx('done');
      flash('happy', 2000);
      if (B.myTurn && said) hint(said, { ms: 9000 });
      break;
    }
    case 'stopped':
      B.answer = null;
      resetSpeech();
      Voice.stop();
      break;
    case 'notice':
      add({ kind: 'notice', text: ev.text });
      break;
    case 'error':
      B.answer = null;
      resetSpeech();
      add({ kind: 'error', text: ev.text });
      flash('sad', 2800);
      hint(ev.text);
      break;
    case 'end':
      finishAnswer();
      B.busy = false;
      for (const m of B.items) {
        if (m.kind === 'tool' && (m.status === 'pending' || m.status === 'running')) {
          m.status = 'refused';
          m.result = m.result || 'Annulé.';
          redraw(m);
        }
      }
      showTyping();
      break;
    case 'reset':
      if (ev.source !== 'companion') startOver();
      break;
    case 'restore':
      if (ev.source !== 'companion') bringBack();
      break;
    case 'load':
      if (ev.source !== 'companion') {
        api('transcript').then((past) => {
          B.items = [];
          for (const item of past.items.slice(-40)) add({ ...item, armed: item.status === 'pending' });
          renderAll();
        }).catch(() => {});
      }
      break;
    default:
      break;
  }
  refresh();
  if (pendingApprovals().length) hint('J’ai besoin de ton accord.', { ms: 0, asking: true });
}

function startOver() {
  Voice.stop();
  B.previous = B.items;
  B.items = [];
  B.answer = null;
  renderAll();
}
function bringBack() {
  if (!B.previous) return;
  B.items = B.previous;
  B.previous = null;
  renderAll();
}

/* ================= ACTIONS ================= */
function fail(message) {
  add({ kind: 'error', text: message });
  flash('sad', 2800);
  hint(message);
}
async function send(raw) {
  const text = String(raw || '').trim();
  if (!text || B.busy) return false;
  Voice.stop();
  wake();
  B.busy = true;
  B.myTurn = true;
  els.bubble.hidden = true;
  const mine = add({ kind: 'user', text });
  showTyping();
  refresh();
  sfx('send');
  try {
    await api('send', { text });
    return true;
  } catch (err) {
    B.busy = false;
    B.items.splice(B.items.indexOf(mine), 1);
    mine.node.remove();
    showTyping();
    fail(err.message);
    return false;
  }
}
async function submit() {
  if (B.busy) {
    Voice.stop();
    api('stop').catch(() => {});
    return;
  }
  const text = els.input.value;
  els.input.value = '';
  grow();
  if (!await send(text) && !els.input.value) {
    els.input.value = text;
    grow();
  }
}
async function newConversation() {
  if (B.busy) return fail('Arrête d’abord la réponse en cours.');
  try {
    await api('resetConversation');
  } catch (err) {
    return fail(err.message);
  }
  startOver();
  const note = add({ kind: 'notice', text: 'Nouvelle conversation.' });
  note.node.style.cursor = 'pointer';
  note.node.textContent = 'Nouvelle conversation · annuler';
  note.node.addEventListener('click', async () => {
    try {
      await api('restoreConversation');
      bringBack();
    } catch (err) {
      fail(err.message);
    }
  });
  flash('happy', 1500);
  return undefined;
}

async function toggleMic() {
  if (B.transcribing) return;
  if (!B.listening) {
    Voice.stop();
    try {
      await Mic.start(() => toggleMic(), { vad: !(B.look && B.look.vad_enabled === false) });
    } catch {
      return fail('Micro indisponible : vérifie qu’il est branché et autorisé par le système.');
    }
    B.listening = true;
    els.mic.classList.add('on');
    refresh();
    return undefined;
  }
  B.listening = false;
  els.mic.classList.remove('on');
  B.transcribing = true;
  refresh();
  try {
    const wav = await Mic.stop();
    const heard = wav ? (await api('transcribe', { audio: wav })).text : '';
    B.transcribing = false;
    if (heard) await send(heard);
    else fail('Je n’ai rien entendu.');
  } catch (err) {
    B.transcribing = false;
    fail(err.message);
  }
  refresh();
  return undefined;
}

/* ================= ZONES QUI CAPTENT LA SOURIS ================= */
let reportFrame = 0;
let lastRects = '';
function reportRects() {
  reportFrame = 0;
  const rects = [];
  const list = els.msgs.getBoundingClientRect();
  for (const el of document.querySelectorAll('[data-hit]')) {
    if (el.closest('[hidden]') || getComputedStyle(el).visibility === 'hidden') continue;
    let { left, top, right, bottom } = el.getBoundingClientRect();
    if (els.msgs.contains(el)) {
      top = Math.max(top, list.top);
      bottom = Math.min(bottom, list.bottom);
    }
    if (el === els.buddy) {
      const margin = (right - left) * 0.08;
      left += margin;
      right -= margin;
      top += margin;
      bottom -= margin / 2;
    }
    if (right > left && bottom > top) rects.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  const key = JSON.stringify(rects.map((r) => [r.x | 0, r.y | 0, r.width | 0, r.height | 0]));
  if (key !== lastRects) {
    lastRects = key;
    api('hitRects', { rects }).catch(() => {});
  }
}
function reportSoon() {
  if (!reportFrame) reportFrame = setTimeout(reportRects, 30);
}

/* ================= SOURIS ET CLAVIER ================= */
function bindBuddy() {
  let press = null;
  els.buddy.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    press = { x: e.screenX, y: e.screenY, moved: false };
    els.buddy.setPointerCapture(e.pointerId);
    wake();
  });
  els.buddy.addEventListener('pointermove', (e) => {
    if (!press || press.moved || Math.hypot(e.screenX - press.x, e.screenY - press.y) < 5) return;
    press.moved = true;
    B.dragging = true;
    document.body.classList.add('dragging');
    refresh();
    api('dragStart').catch(() => {});
  });
  const release = (click) => {
    if (!press) return;
    const { moved } = press;
    press = null;
    if (moved) {
      B.dragging = false;
      document.body.classList.remove('dragging');
      api('dragEnd').catch(() => {});
      flash('happy', 900);
      reportSoon();
    } else if (click) {
      setOpen(!B.open);
    }
  };
  els.buddy.addEventListener('pointerup', () => release(true));
  els.buddy.addEventListener('pointercancel', () => release(false));
  els.buddy.addEventListener('lostpointercapture', () => release(false));
  els.buddy.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setOpen(!B.open);
    }
  });
}
function grow() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(92, els.input.scrollHeight) + 'px';
  reportSoon();
}
function bind() {
  bindBuddy();
  els.form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  els.input.addEventListener('input', () => { wake(); grow(); });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!B.busy) submit();
    }
  });
  els.bubble.addEventListener('click', () => setOpen(true));
  $('#closeBtn').addEventListener('click', () => setOpen(false));
  $('#newBtn').addEventListener('click', newConversation);
  // Le petit chat se range : il ne doit pas cacher la fenêtre d'ELY.
  $('#openBtn').addEventListener('click', () => { setOpen(false); api('openMain', {}).catch(() => {}); });
  els.mute.addEventListener('click', () => api('mute', { muted: B.look.voice_enabled }).catch(() => {}));
  els.mic.addEventListener('click', toggleMic);
  if (els.screen) {
    els.screen.addEventListener('click', async () => {
      if (B.busy) return;
      const text = els.input.value.trim() || 'Regarde mon écran et dis-moi ce que tu vois.';
      els.input.value = '';
      grow();
      wake();
      B.myTurn = true;
      resetSpeech();
      B.busy = true;
      refresh();
      try {
        await api('send', { text, captureScreen: true });
      } catch (err) {
        B.busy = false;
        fail(err.message);
        refresh();
      }
    });
  }
  els.msgs.addEventListener('scroll', reportSoon);
  els.msgs.addEventListener('click', async (e) => {
    const button = e.target.closest('[data-act]');
    if (!button || button.disabled) return;
    const { act: action, id } = button.dataset;
    const m = findTool(id);
    if (!m) return;
    try {
      if (action === 'undo') {
        await api('undoTool', { id });
        m.undone = true;
      } else if (m.status === 'pending') {
        m.status = 'running';
        await api('approve', { id, allow: action === 'approve' || action === 'approve-trust', trustDesktop: action === 'approve-trust' });
      }
    } catch (err) {
      fail(err.message);
    }
    redraw(m);
    els.bubble.hidden = true;
    refresh();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setOpen(false);
    if (e.altKey && e.code === 'Space' && B.open && B.look && B.look.mic_ready) {
      e.preventDefault();
      toggleMic();
    }
  });
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest('textarea')) return;
    e.preventDefault();
    api('menu').catch(() => {});
  });
  new ResizeObserver(reportSoon).observe(els.chat);
  // Filet de sécurité : après une animation, les zones cliquables sont remesurées.
  setInterval(reportRects, 400);
  setInterval(refresh, 5000);
}

/* ================= DÉMARRAGE ================= */
(async function init() {
  paintIcons();
  $('#newBtn').innerHTML = ic('plus', 15);
  $('#openBtn').innerHTML = ic('expand', 14);
  $('#closeBtn').innerHTML = ic('x', 14);
  Voice.on('level', setMouth);
  Voice.on('state', (on) => { B.talking = on; if (!on) setMouth(0); refresh(); });
  // Un souci de voix n'interrompt rien : une simple note, la réponse reste écrite.
  Voice.on('error', (message) => {
    add({ kind: 'notice', text: message });
    hint(message);
  });
  bind();
  // Les événements reçus avant la transcription y figurent déjà : on ne les traite pas deux fois.
  let chatReady = false;
  window.ely.on('chat', (ev) => { if (chatReady) onChat(ev); });
  window.ely.on('schedule', ({ task }) => {
    if (!task) return;
    const msg = task.title + ' : ' + task.payload;
    hint(msg, { ms: 9000 });
    flash('happy', 2200);
    if (B.look && B.look.voice_enabled && task.action === 'reminder') Voice.say(msg);
  });
  window.ely.on('companion', applyLook);
  window.ely.on('companion-layout', applyLayout);
  window.ely.on('companion-cursor', lookAt);
  window.ely.on('companion-command', ({ name }) => {
    if (name === 'toggle') setOpen(!B.open);
    else if (name === 'new') {
      setOpen(true);
      newConversation();
    }
  });
  applyLook(await api('companion'));
  applyLayout(await api('layout'));
  const past = await api('transcript');
  chatReady = true;
  for (const item of past.items.slice(-40)) add({ ...item, armed: item.status === 'pending' });
  B.busy = past.busy;
  const last = B.items[B.items.length - 1];
  if (past.busy && last && last.kind === 'agent') B.answer = last;
  if (!B.items.length) add({ kind: 'agent', text: 'Salut ! Je suis là. Écris-moi, je peux faire la même chose que dans ELY.' });
  showTyping();
  flash('happy', 1800);
  if (pendingApprovals().length) setOpen(true, false);
  else hint('Salut ! Clique sur moi pour discuter.', { ms: 5000 });
})().catch((err) => { els.bubble.textContent = 'Erreur : ' + err.message; els.bubble.hidden = false; });
