'use strict';
/* ================= MOTEUR (état affiché dans la barre latérale et la page Machine) ================= */
const isExternal = () => !!(S.server && S.server.engine.kind === 'openai');
function engineView() {
  const e = S.server.engine;
  if (e.kind === 'openai') {
    let host = 'localhost';
    try { host = new URL(e.url).host; } catch { /* adresse inattendue */ }
    return e.running ? { cls: '', text: 'actif · ' + host, chip: 'Serveur actif' } : { cls: 'red', text: 'injoignable', chip: 'Serveur injoignable' };
  }
  if (S.engineBusy) return { cls: 'amber', text: S.engineBusy, chip: S.engineBusy[0].toUpperCase() + S.engineBusy.slice(1) };
  if (e.running) {
    let host = 'localhost';
    try { host = new URL(e.url).host; } catch { /* adresse inattendue */ }
    return { cls: '', text: 'actif · ' + host, chip: 'Moteur actif' };
  }
  if (e.installed) return { cls: 'red', text: 'arrêté', chip: 'Moteur arrêté' };
  return { cls: 'red', text: 'non installé', chip: 'Ollama absent' };
}
function renderEngine() {
  const srv = S.server;
  const v = engineView();
  for (const id of ['#engDotS', '#engDotM']) {
    const d = $(id);
    d.classList.toggle('amber', v.cls === 'amber');
    d.classList.toggle('red', v.cls === 'red');
  }
  const external = srv.engine.kind === 'openai';
  setHTML('#engNameS', external ? 'Serveur OpenAI' : 'Moteur Ollama' + (srv.engine.version ? ' ' + esc(srv.engine.version) : ''));
  setHTML('#engCardTitle', external ? 'Serveur OpenAI' : 'Moteur Ollama');
  setHTML('#engTextS', esc(v.text));
  setHTML('#engChipTxt', esc(v.chip));
  const btn = $('#restartBtn');
  let label = 'Redémarrer le moteur';
  let icon = 'refresh';
  let title = '';
  let disabled = !!S.engineBusy;
  if (external) {
    label = 'Réglages du serveur';
    icon = 'sliders';
    disabled = false;
  } else if (!srv.engine.installed) {
    label = 'Installer Ollama';
    icon = 'download';
  } else if (!srv.engine.running) {
    label = 'Lancer le moteur';
    icon = 'play';
  } else if (!srv.engine.owned) {
    disabled = true;
    title = 'Ce moteur n’a pas été lancé par ELY : redémarre-le depuis son propre programme.';
  } else if (srv.chat_busy || srv.eval_job.running) {
    disabled = true;
    title = 'Attends la fin de la tâche en cours.';
  }
  btn.disabled = disabled;
  btn.title = title;
  setHTML('#restartBtn', ic(icon, 15) + '<span id="restartTxt">' + esc(S.engineBusy ? 'En cours…' : label) + '</span>');
  setHTML('#engVersion', esc(srv.engine.version || '—'));
  let api = 'localhost';
  try { api = new URL(srv.engine.url).host; } catch { /* adresse inattendue */ }
  const chip = $('#apiChip');
  chip.innerHTML = '<span id="apiTxt">' + esc(api) + '</span> ' + ic('copy', 12);
  chip.dataset.copy = srv.engine.url || '';
}
async function engineAction() {
  const e = S.server.engine;
  if (S.engineBusy) return;
  if (e.kind === 'openai') {
    go('settings');
    return;
  }
  if (!e.installed) {
    const res = await act('engineInstall', {});
    if (res && res.message) toast('info', esc(res.message));
    return;
  }
  const restart = e.running;
  S.engineBusy = restart ? 'redémarrage…' : 'démarrage…';
  renderEngine();
  toast('info', restart ? 'Redémarrage du moteur Ollama…' : 'Lancement du moteur Ollama…');
  sfx('toggle');
  const ok = await act(restart ? 'engineRestart' : 'engineStart', {});
  S.engineBusy = '';
  await refreshState();
  if (ok !== undefined) {
    toast('ok', 'Moteur Ollama prêt.');
    sfx('done');
  }
}

/* ================= BANNIÈRES ================= */
function bannerHTML(kind, title, text, button, icon) {
  return '<div class="banner ' + kind + '">' + ic(icon || 'alert', 20) + '<div class="banner-txt"><b>' + esc(title) + '</b>' + esc(text) + '</div>' + (button || '') + '</div>';
}
function renderBanners() {
  const srv = S.server;
  const e = srv.engine;
  let agent = '';
  let models = '';
  if (e.kind === 'openai') {
    const settingsBtn = '<button class="btn acc" data-page="settings">' + ic('sliders', 14) + 'Réglages du serveur</button>';
    if (!e.running) {
      agent = bannerHTML('warn', 'Le serveur ne répond pas', e.error || 'Vérifie qu’il est lancé et que l’adresse est la bonne : ' + e.url + '.', settingsBtn);
      models = agent;
    } else if (!installedList().length) {
      agent = bannerHTML('warn', 'Aucun modèle trouvé', e.error || 'Le serveur est joint, mais il ne propose aucun modèle.', settingsBtn);
      models = agent;
    } else {
      if (e.error) agent = bannerHTML('warn', 'Le serveur répond mal', e.error, '');
      models = bannerHTML('', 'Serveur externe', 'Les modèles se gèrent depuis le programme de ton serveur. ELY les liste, les teste et les utilise.', '', 'box');
    }
  } else if (!e.installed) {
    const b = bannerHTML('warn', 'Ollama n’est pas installé',
      'ELY s’appuie sur Ollama pour faire tourner les modèles sur ta machine. L’installation est gratuite et se fait en quelques minutes.',
      '<button class="btn acc" data-act="engine-action">' + ic('download', 14) + 'Installer Ollama</button>');
    agent = b;
    models = b;
  } else if (!e.running) {
    const b = bannerHTML('warn', S.engineBusy ? 'Le moteur démarre…' : 'Le moteur Ollama est arrêté',
      e.error || 'Lance-le pour installer des modèles et discuter avec Bunny.',
      S.engineBusy ? '' : '<button class="btn acc" data-act="engine-action">' + ic('play', 14) + 'Lancer le moteur</button>');
    agent = b;
    models = b;
  } else if (!installedList().length) {
    agent = bannerHTML('', 'Aucun modèle installé', 'Choisis un modèle dans la bibliothèque : ELY te conseille ceux qui conviennent à ta machine.',
      '<button class="btn acc" data-page="models">' + ic('box', 14) + 'Voir les modèles</button>').replace('<div class="banner ">', '<div class="banner">');
  } else if (e.error) {
    agent = bannerHTML('warn', 'Le moteur répond mal', e.error, '');
  }
  setHTML('#bannerAgent', agent);
  setHTML('#bannerModels', models);
}

/* ================= PAGE MA MACHINE ================= */
const HN = 90;
const hist = { cpu: [], gpu: [], ram: [], vram: [], tps: [] };
let machRaf = null;
let lastPush = 0;
let tickBusy = false;
let procSig = '';

function pushHist(key, value) {
  hist[key].push(value);
  if (hist[key].length > HN) hist[key].shift();
}
function sizeCanvas(c) {
  const r = c.getBoundingClientRect();
  if (r.width < 4) return false;
  const d = Math.min(window.devicePixelRatio || 1, 2);
  c.width = Math.round(r.width * d);
  c.height = Math.round(r.height * d);
  c.getContext('2d').setTransform(d, 0, 0, d, 0, 0);
  return true;
}
function sizeAll() {
  ['sparkCpu', 'sparkGpu', 'sparkRam', 'sparkVram', 'bigChart'].forEach((id) => sizeCanvas(document.getElementById(id)));
}
function smoothPath(ctx, pts) {
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const xc = (pts[i].x + pts[i + 1].x) / 2;
    const yc = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, xc, yc);
  }
  ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
}
function drawSpark(id, data, hue, max) {
  const c = document.getElementById(id);
  const ctx = c.getContext('2d');
  const r = c.getBoundingClientRect();
  if (r.width < 4) return;
  const w = r.width;
  const h = r.height;
  ctx.clearRect(0, 0, w, h);
  const vals = data.slice(-40).map((v) => (v === null ? 0 : v));
  if (vals.length < 3 || data.every((v) => v === null)) return;
  const pts = vals.map((v, i) => ({ x: (i / (vals.length - 1)) * w, y: h - 3 - (clamp(v, 0, max) / max) * (h - 8) }));
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, hue + '44');
  grad.addColorStop(1, hue + '00');
  ctx.beginPath();
  smoothPath(ctx, pts);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.beginPath();
  smoothPath(ctx, pts);
  ctx.strokeStyle = hue;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  const last = pts[pts.length - 1];
  ctx.beginPath();
  ctx.arc(last.x - 1, last.y, 2.6, 0, 7);
  ctx.fillStyle = hue;
  ctx.shadowColor = hue;
  ctx.shadowBlur = 8;
  ctx.fill();
  ctx.shadowBlur = 0;
}
function drawBig(frac) {
  const c = document.getElementById('bigChart');
  const ctx = c.getContext('2d');
  const r = c.getBoundingClientRect();
  if (r.width < 4) return;
  const w = r.width;
  const h = r.height;
  const padL = 34;
  const padR = 34;
  const padT = 10;
  const padB = 8;
  const iw = w - padL - padR;
  const ih = h - padT - padB;
  ctx.clearRect(0, 0, w, h);
  ctx.font = '10px JetBrains Mono, monospace';
  for (let g = 0; g <= 4; g++) {
    const y = padT + ih * (g / 4);
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillStyle = C.tx3;
    ctx.textAlign = 'right';
    ctx.fillText(String(100 - g * 25), padL - 7, y + 3);
    ctx.fillStyle = '#8fb331';
    ctx.textAlign = 'left';
    ctx.fillText(String(40 - g * 10), w - padR + 7, y + 3);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT - 4, iw, ih + 8);
  ctx.clip();
  const step = iw / (HN - 2);
  const series = [[hist.tps, C.lime, 40]];
  if (hist.gpu.some((v) => v !== null)) series.push([hist.gpu, C.violet, 100]);
  series.push([hist.cpu, C.cyan, 100]);
  for (const [data, hue, max] of series) {
    if (data.length < 3) continue;
    // Les points sont alignés sur la droite du graphique.
    const offset = HN - data.length;
    const pts = data.map((v, i) => ({ x: padL + (i + offset - frac) * step, y: padT + ih - (clamp(v === null ? 0 : v, 0, max) / max) * ih }));
    const grad = ctx.createLinearGradient(0, padT, 0, padT + ih);
    grad.addColorStop(0, hue + '2e');
    grad.addColorStop(1, hue + '00');
    ctx.beginPath();
    smoothPath(ctx, pts);
    ctx.lineTo(pts[pts.length - 1].x, padT + ih);
    ctx.lineTo(pts[0].x, padT + ih);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    smoothPath(ctx, pts);
    ctx.strokeStyle = hue;
    ctx.lineWidth = 2;
    ctx.shadowColor = hue;
    ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }
  ctx.restore();
}
const bigVal = (v, unit, dec) => (v === null || v === undefined ? '—' : (dec ? fmtDec(v, dec) : fmtInt(v))) + (v === null || v === undefined ? '' : '<small>' + unit + '</small>');

function applyTick(t) {
  const s = t.sample;
  const g = s.gpu;
  S.hasGpu = !!g;
  pushHist('cpu', s.cpu);
  pushHist('gpu', g ? g.util : null);
  pushHist('ram', s.ram_used_gb);
  pushHist('vram', g ? g.vram_used_gb : null);
  pushHist('tps', S.streaming ? S.liveTps : 0);
  const hw = S.server.hardware;
  setHTML('#mCpu', bigVal(s.cpu, '%'));
  setHTML('#mCpuSub', hw ? hw.cpu.threads + ' threads · ' + hw.cpu.cores + ' cœurs' : '—');
  setHTML('#mGpu', bigVal(g ? g.util : null, '%'));
  const gpuName = hw && hw.gpus && hw.gpus[0] ? hw.gpus[0].name : '';
  setHTML('#mGpuSub', esc(g ? gpuName || 'Carte graphique' : hw && hw.unified ? 'Mémoire unifiée' : 'Mesure indisponible'));
  const hasTemp = !!(g && g.temp !== null && g.temp !== undefined);
  $('#mTempWrap').hidden = !hasTemp;
  if (hasTemp) $('#mTemp').textContent = Math.round(g.temp);
  setHTML('#mRam', bigVal(s.ram_used_gb, 'Go', 1));
  setHTML('#mRamSub', 'sur ' + fmtDec(s.ram_total_gb, 1) + ' Go');
  setHTML('#mVram', bigVal(g ? g.vram_used_gb : null, 'Go', 1));
  setHTML('#mVramSub', g && g.vram_total_gb ? 'sur ' + fmtDec(g.vram_total_gb, 1) + ' Go' : hw && hw.unified ? 'partagée avec la RAM' : '—');
  drawSpark('sparkCpu', hist.cpu, C.cyan, 100);
  drawSpark('sparkGpu', hist.gpu, C.violet, 100);
  drawSpark('sparkRam', hist.ram, C.lime, s.ram_total_gb || 16);
  drawSpark('sparkVram', hist.vram, C.carrot, (g && g.vram_total_gb) || 8);

  const procs = t.processes || [];
  const sig = JSON.stringify(procs.map((p) => [p.pid, Math.round(p.cpu * 10), Math.round(p.mem_mb)]));
  if (sig !== procSig) {
    procSig = sig;
    $('#procRows').innerHTML = procs.length
      ? procs.map((p) => '<tr><td>' + esc(p.name) + '</td><td>' + p.pid + '</td><td>' + fmtDec(p.cpu, 1) + ' %</td><td>' + (p.mem_mb >= 1024 ? fmtDec(p.mem_mb / 1024, 1) + ' Go' : fmtInt(p.mem_mb) + ' Mo') + '</td></tr>').join('')
      : '<tr><td colspan="4" style="color:var(--tx3)">' + (isExternal() ? 'Aucun processus du serveur repéré.' : 'Aucun processus Ollama en cours.') + '</td></tr>';
  }
  S.uptime = t.engine_uptime_s === null || t.engine_uptime_s === undefined ? null : { s: t.engine_uptime_s, at: Date.now() };
  const loaded = (t.loaded || [])[0];
  S.loadedModel = loaded ? loaded.name : '';
  if (isExternal()) setHTML('#loadedModel', 'Géré par le serveur');
  else setHTML('#loadedModel', loaded ? esc(loaded.name) + (loaded.vram_gb ? ' · ' + fmtDec(loaded.vram_gb, 1) + ' Go en VRAM' : '') : 'Aucun (déchargé)');
  updateUptime();
}
function updateUptime() {
  const el = $('#uptime');
  const text = S.uptime && S.server && S.server.engine.running ? clock(S.uptime.s + (Date.now() - S.uptime.at) / 1000) : '—';
  if (el.textContent !== text) el.textContent = text;
}
function renderConfig() {
  const hw = S.server.hardware;
  if (!hw) return;
  setHTML('#cfgOs', esc(hw.os_pretty || hw.os));
  setHTML('#cfgCpu', esc(hw.cpu.name));
  setHTML('#cfgGpu', hw.gpus && hw.gpus.length ? esc(hw.gpus.map((g) => g.name + (g.vram_gb ? ' (' + fmtDec(g.vram_gb, 0) + ' Go)' : '')).join(', ')) : 'Aucune carte dédiée détectée');
  setHTML('#cfgRam', fmtDec(hw.ram_gb, 1) + ' Go' + (hw.unified ? ' (unifiée)' : ''));
  const used = hw.disk_total_gb - hw.disk_free_gb;
  setHTML('#cfgDiskLbl', 'Disque des modèles');
  setHTML('#cfgDisk', fmtInt(hw.disk_free_gb) + ' Go libres');
  $('#cfgDiskBar').style.width = hw.disk_total_gb > 0 ? clamp((used / hw.disk_total_gb) * 100, 1, 100) + '%' : '0%';
}
async function pollTick() {
  if (tickBusy) return;
  tickBusy = true;
  try {
    const t = await api('tick', {});
    applyTick(t);
    lastPush = performance.now();
  } catch { /* mesure manquée : on réessaie au prochain passage */ } finally {
    tickBusy = false;
  }
}
function machLoop(ts) {
  if (S.page !== 'machine' || document.hidden) {
    machRaf = null;
    return;
  }
  if (!tickBusy && performance.now() - lastPush >= 1000) pollTick();
  drawBig(clamp((performance.now() - lastPush) / 1000, 0, 1));
  updateUptime();
  machRaf = requestAnimationFrame(machLoop);
}
function startMachine() {
  if (machRaf) return;
  sizeAll();
  lastPush = 0;
  machRaf = requestAnimationFrame(machLoop);
}
function stopMachine() {
  if (machRaf) {
    cancelAnimationFrame(machRaf);
    machRaf = null;
  }
}
